import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  AccountDeletionStatus,
  Prisma,
  SubscriptionCancellationJobStatus,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { SubscriptionProviderCancellationPort } from './subscription-provider-cancellation.port';

const POLL_INTERVAL_MS = 20_000;
const MAX_ATTEMPTS = 8;
const BATCH_SIZE = 20;
const STALE_PROCESSING_MS = 5 * 60_000;

const WORKER_DISABLE_ENV = 'DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER';

/**
 * Parsea el flag IT de deshabilitación del poller de cancelación.
 * unset/0/false → habilitado (default productivo).
 * 1/true → deshabilitado.
 * Otro valor → inválido (fail-closed en onModuleInit).
 */
export function parseSubscriptionCancellationWorkerDisableFlag(
  raw: string | undefined,
): 'enabled' | 'disabled' {
  if (raw == null) return 'enabled';
  const v = String(raw).trim().toLowerCase();
  if (v === '') return 'enabled';
  if (v === '0' || v === 'false' || v === 'no' || v === 'off') return 'enabled';
  if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return 'disabled';
  throw new Error(`${WORKER_DISABLE_ENV} invalid value`);
}

@Injectable()
export class SubscriptionCancellationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SubscriptionCancellationService.name);
  private timer: NodeJS.Timeout | null = null;
  private bootstrapTimer: NodeJS.Timeout | null = null;
  private running = false;
  private workerDisabled = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: SubscriptionProviderCancellationPort,
  ) {}

  isAutomaticWorkerEnabled(): boolean {
    return !this.workerDisabled && this.timer != null;
  }

  /**
   * DEF-06: la cancelación automática en Stripe es ejecutable solo si el worker está activo
   * y el puerto tiene STRIPE_CANCEL_ENABLED + STRIPE_SECRET_KEY configurados.
   * El worker habilitado no basta por sí solo para autorizar hard-delete.
   */
  canExecuteStripeCancellation(): boolean {
    return (
      this.isAutomaticWorkerEnabled() &&
      typeof this.provider?.isCancellationConfigured === 'function' &&
      this.provider.isCancellationConfigured()
    );
  }

  /**
   * E.9.18.7 — Verificación de SOLO LECTURA: ¿Stripe confirma que la suscripción vinculada ya está
   * cancelada (mismo customer, sin schedule)? Independiente del worker y de STRIPE_CANCEL_ENABLED;
   * nunca ejecuta una cancelación. Cualquier error, discrepancia o resultado no concluyente → false.
   */
  async verifyProviderSubscriptionAlreadyCanceled(input: {
    barId: string;
    stripeSubscriptionId: string | null;
    stripeCustomerId: string | null;
  }): Promise<boolean> {
    if (typeof this.provider?.verifySubscriptionAlreadyCanceled !== 'function') return false;
    try {
      const verification = await this.provider.verifySubscriptionAlreadyCanceled(input);
      const confirmed = verification.outcome === 'confirmed_canceled';
      this.logger.log(
        JSON.stringify({
          event: 'stripe_hard_delete_cancellation_verification',
          barId: input.barId,
          outcome: verification.outcome,
          reason: 'reason' in verification ? verification.reason : null,
        }),
      );
      return confirmed;
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_hard_delete_cancellation_verification_failed',
          barId: input.barId,
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
      return false;
    }
  }

  /**
   * Prepara el hard-delete BAR frente a Stripe.
   * Solo devuelve `canceled` cuando el proveedor confirma la cancelación:
   *  1) verificación de solo lectura (ya cancelada, mismo customer, sin schedule) — no depende del worker;
   *  2) si no es concluyente, cancelación ejecutable solo con worker + STRIPE_CANCEL_ENABLED + secret (DEF-06).
   * Cualquier bloqueo, resultado distinto o error deja el hard-delete cerrado.
   */
  async cancelStripeBeforeHardDelete(input: {
    barId: string;
    stripeSubscriptionId: string | null;
    stripeCustomerId: string | null;
  }): Promise<'canceled' | 'blocked'> {
    if (!input.stripeSubscriptionId?.trim()) return 'blocked';
    if (await this.verifyProviderSubscriptionAlreadyCanceled(input)) return 'canceled';
    if (!this.canExecuteStripeCancellation()) return 'blocked';
    try {
      const result = await this.provider.requestCancel({
        barId: input.barId,
        stripeSubscriptionId: input.stripeSubscriptionId,
        stripeCustomerId: input.stripeCustomerId,
      });
      return result === 'canceled' ? 'canceled' : 'blocked';
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_cancel_before_hard_delete_failed',
          barId: input.barId,
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
      return 'blocked';
    }
  }

  onModuleInit() {
    const mode = parseSubscriptionCancellationWorkerDisableFlag(
      process.env[WORKER_DISABLE_ENV],
    );
    if (mode === 'disabled') {
      this.workerDisabled = true;
      this.logger.warn(
        `${WORKER_DISABLE_ENV}=1 — poller de subscription cancellation deshabilitado`,
      );
      return;
    }

    this.workerDisabled = false;
    this.timer = setInterval(() => {
      void this.processPendingBatch();
    }, POLL_INTERVAL_MS);
    this.bootstrapTimer = setTimeout(() => void this.processPendingBatch(), 4_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.bootstrapTimer) clearTimeout(this.bootstrapTimer);
    this.bootstrapTimer = null;
  }

  /**
   * Encola cancelación externa idempotente (unique barId).
   * Sin stripeSubscriptionId → COMPLETED inmediato (solo local).
   */
  async enqueueForBar(
    tx: Prisma.TransactionClient,
    input: {
      barId: string;
      formerUserId: string;
      stripeSubscriptionId: string | null;
      stripeCustomerId: string | null;
      /**
       * E.9.18.7 — El proveedor ya confirmó la cancelación antes del hard-delete: no queda trabajo
       * externo pendiente, el job nace COMPLETED (conserva los ids de Stripe para auditoría).
       */
      providerConfirmedCanceled?: boolean;
    },
  ): Promise<'completed' | 'pending'> {
    if (!input.stripeSubscriptionId || input.providerConfirmedCanceled === true) {
      await tx.subscriptionCancellationJob.upsert({
        where: { barId: input.barId },
        create: {
          barId: input.barId,
          formerUserId: input.formerUserId,
          stripeSubscriptionId: input.stripeSubscriptionId ?? null,
          stripeCustomerId: input.stripeCustomerId,
          status: SubscriptionCancellationJobStatus.COMPLETED,
          completedAt: new Date(),
          attempts: 0,
        },
        update: {
          status: SubscriptionCancellationJobStatus.COMPLETED,
          completedAt: new Date(),
          lastError: null,
        },
      });
      return 'completed';
    }

    try {
      await tx.subscriptionCancellationJob.create({
        data: {
          barId: input.barId,
          formerUserId: input.formerUserId,
          stripeSubscriptionId: input.stripeSubscriptionId,
          stripeCustomerId: input.stripeCustomerId,
          status: SubscriptionCancellationJobStatus.PENDING,
          nextAttemptAt: new Date(),
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return 'pending';
      }
      throw err;
    }
    return 'pending';
  }

  async processPendingBatch(): Promise<{ processed: number; blocked: number; failed: number }> {
    if (this.running) return { processed: 0, blocked: 0, failed: 0 };
    this.running = true;
    let processed = 0;
    let blocked = 0;
    let failed = 0;
    try {
      await this.requeueStaleProcessing();
      const claimed = await this.claimJobs(BATCH_SIZE);
      for (const job of claimed) {
        const outcome = await this.processClaimed(job);
        if (outcome === 'completed') processed += 1;
        else if (outcome === 'blocked') blocked += 1;
        else failed += 1;
      }
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'subscription_cancellation_batch_failed',
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    } finally {
      this.running = false;
    }
    return { processed, blocked, failed };
  }

  private async claimJobs(limit: number) {
    const now = new Date();
    const candidates = await this.prisma.subscriptionCancellationJob.findMany({
      where: {
        status: {
          in: [
            SubscriptionCancellationJobStatus.PENDING,
            SubscriptionCancellationJobStatus.FAILED,
          ],
        },
        attempts: { lt: MAX_ATTEMPTS },
        nextAttemptAt: { lte: now },
      },
      orderBy: { createdAt: 'asc' },
      take: limit * 3,
      select: { id: true },
    });

    const claimed: Array<{
      id: string;
      barId: string;
      formerUserId: string | null;
      stripeSubscriptionId: string | null;
      stripeCustomerId: string | null;
      attempts: number;
    }> = [];

    for (const row of candidates) {
      if (claimed.length >= limit) break;
      const updated = await this.prisma.subscriptionCancellationJob.updateMany({
        where: {
          id: row.id,
          status: {
            in: [
              SubscriptionCancellationJobStatus.PENDING,
              SubscriptionCancellationJobStatus.FAILED,
            ],
          },
          nextAttemptAt: { lte: now },
        },
        data: { status: SubscriptionCancellationJobStatus.PROCESSING },
      });
      if (updated.count !== 1) continue;
      const job = await this.prisma.subscriptionCancellationJob.findUnique({
        where: { id: row.id },
        select: {
          id: true,
          barId: true,
          formerUserId: true,
          stripeSubscriptionId: true,
          stripeCustomerId: true,
          attempts: true,
        },
      });
      if (job) claimed.push(job);
    }
    return claimed;
  }

  private async requeueStaleProcessing() {
    const staleBefore = new Date(Date.now() - STALE_PROCESSING_MS);
    await this.prisma.subscriptionCancellationJob.updateMany({
      where: {
        status: SubscriptionCancellationJobStatus.PROCESSING,
        updatedAt: { lt: staleBefore },
      },
      data: {
        status: SubscriptionCancellationJobStatus.FAILED,
        lastError: 'stale_processing_requeued',
        nextAttemptAt: new Date(),
      },
    });
  }

  private backoffMs(attempts: number): number {
    return Math.min(15_000 * Math.pow(2, Math.max(0, attempts)), 15 * 60_000);
  }

  private async processClaimed(job: {
    id: string;
    barId: string;
    formerUserId: string | null;
    stripeSubscriptionId: string | null;
    stripeCustomerId: string | null;
    attempts: number;
  }): Promise<'completed' | 'blocked' | 'failed'> {
    const nextAttempts = job.attempts + 1;
    try {
      const result = await this.provider.requestCancel({
        barId: job.barId,
        stripeSubscriptionId: job.stripeSubscriptionId,
        stripeCustomerId: job.stripeCustomerId,
      });

      if (result === 'noop_local_only' || result === 'canceled') {
        await this.prisma.subscriptionCancellationJob.update({
          where: { id: job.id },
          data: {
            status: SubscriptionCancellationJobStatus.COMPLETED,
            completedAt: new Date(),
            attempts: nextAttempts,
            lastError: null,
          },
        });
        if (job.formerUserId) await this.maybeCompleteAudit(job.formerUserId);
        return 'completed';
      }

      // Política: no cancelar en Stripe en esta fase.
      await this.prisma.subscriptionCancellationJob.update({
        where: { id: job.id },
        data: {
          status: SubscriptionCancellationJobStatus.BLOCKED_AWAITING_POLICY,
          attempts: nextAttempts,
          lastError:
            'Cancelación real en proveedor no autorizada (Fase 2.2). Requiere autorización comercial.',
          completedAt: null,
        },
      });
      this.logger.warn(
        JSON.stringify({
          event: 'subscription_cancel_blocked_awaiting_policy',
          jobId: job.id,
          barId: job.barId,
          stripeSubscriptionId: job.stripeSubscriptionId,
        }),
      );
      return 'blocked';
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown';
      if (nextAttempts >= MAX_ATTEMPTS) {
        await this.prisma.subscriptionCancellationJob.update({
          where: { id: job.id },
          data: {
            status: SubscriptionCancellationJobStatus.ABANDONED,
            lastError: message.slice(0, 500),
            attempts: nextAttempts,
          },
        });
        return 'failed';
      }
      await this.prisma.subscriptionCancellationJob.update({
        where: { id: job.id },
        data: {
          status: SubscriptionCancellationJobStatus.FAILED,
          lastError: message.slice(0, 500),
          attempts: nextAttempts,
          nextAttemptAt: new Date(Date.now() + this.backoffMs(nextAttempts)),
        },
      });
      return 'failed';
    }
  }

  /**
   * Reintento admin: BLOCKED_AWAITING_POLICY / ABANDONED / FAILED → PENDING.
   * No ejecuta Stripe; solo reencola para que el puerto vuelva a evaluar política.
   */
  async requeueJob(
    jobId: string,
  ): Promise<{ id: string; status: SubscriptionCancellationJobStatus }> {
    const job = await this.prisma.subscriptionCancellationJob.findUnique({ where: { id: jobId } });
    if (!job) {
      throw new NotFoundException('Trabajo de cancelación de suscripción no encontrado');
    }
    const retriable: SubscriptionCancellationJobStatus[] = [
      SubscriptionCancellationJobStatus.BLOCKED_AWAITING_POLICY,
      SubscriptionCancellationJobStatus.ABANDONED,
      SubscriptionCancellationJobStatus.FAILED,
    ];
    if (!retriable.includes(job.status)) {
      throw new BadRequestException(
        'Solo se pueden reencolar trabajos FAILED, ABANDONED o BLOCKED_AWAITING_POLICY',
      );
    }
    const updated = await this.prisma.subscriptionCancellationJob.update({
      where: { id: jobId },
      data: {
        status: SubscriptionCancellationJobStatus.PENDING,
        nextAttemptAt: new Date(),
        lastError: null,
        attempts: Math.min(job.attempts, 7),
        completedAt: null,
      },
    });
    return { id: updated.id, status: updated.status };
  }

  private async maybeCompleteAudit(formerUserId: string) {
    const storagePending = await this.prisma.storageDeletionJob.count({
      where: {
        formerUserId,
        status: { in: ['PENDING', 'PROCESSING', 'FAILED'] },
      },
    });
    const subPending = await this.prisma.subscriptionCancellationJob.count({
      where: {
        formerUserId,
        status: {
          in: [
            SubscriptionCancellationJobStatus.PENDING,
            SubscriptionCancellationJobStatus.PROCESSING,
            SubscriptionCancellationJobStatus.FAILED,
            SubscriptionCancellationJobStatus.BLOCKED_AWAITING_POLICY,
          ],
        },
      },
    });
    if (storagePending > 0 || subPending > 0) return;
    await this.prisma.accountDeletionAudit.updateMany({
      where: {
        formerUserId,
        status: {
          in: [
            AccountDeletionStatus.DB_COMPLETED,
            AccountDeletionStatus.STORAGE_PENDING,
            AccountDeletionStatus.SUBSCRIPTION_PENDING,
          ],
        },
      },
      data: {
        status: AccountDeletionStatus.COMPLETED,
        completedAt: new Date(),
      },
    });
  }
}
