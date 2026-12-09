import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { AccountDeletionStatus, Prisma, StorageDeletionJobStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { StorageService } from './storage.service';
import { StorageObjectLifecycleService } from './storage-object-lifecycle.service';
import {
  isAccountDeletionObjectKey,
  isObjectKeyScopedToFormerUser,
} from './utils/storage-key.util';

const POLL_INTERVAL_MS = 15_000;
const MAX_ATTEMPTS = 8;
const BATCH_SIZE = 25;
/** Jobs PROCESSING huérfanos (crash mid-flight) se reencolan tras este margen. */
const STALE_PROCESSING_MS = 5 * 60_000;

const WORKER_DISABLE_ENV = 'DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER';

/**
 * Parsea el flag IT de deshabilitación del poller.
 * unset/0/false → worker habilitado (default productivo).
 * 1/true → worker deshabilitado.
 * Cualquier otro valor → inválido (fail-closed en onModuleInit).
 */
export function parseStorageDeletionWorkerDisableFlag(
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
export class StorageDeletionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StorageDeletionService.name);
  private timer: NodeJS.Timeout | null = null;
  private bootstrapTimer: NodeJS.Timeout | null = null;
  private running = false;
  /** true cuando el poller automático está apagado (Cloud IT). */
  private workerDisabled = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly lifecycle: StorageObjectLifecycleService,
  ) {}

  /** Expuesto para pruebas: ¿poller automático activo? */
  isAutomaticWorkerEnabled(): boolean {
    return !this.workerDisabled && this.timer != null;
  }

  onModuleInit() {
    const mode = parseStorageDeletionWorkerDisableFlag(
      process.env[WORKER_DISABLE_ENV],
    );
    if (mode === 'disabled') {
      this.workerDisabled = true;
      this.logger.warn(
        `${WORKER_DISABLE_ENV}=1 — poller de storage deletion deshabilitado (PRESERVE jobs PENDING)`,
      );
      return;
    }

    this.workerDisabled = false;
    this.timer = setInterval(() => {
      void this.processPendingBatch();
    }, POLL_INTERVAL_MS);
    this.bootstrapTimer = setTimeout(() => void this.processPendingBatch(), 3_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.bootstrapTimer) clearTimeout(this.bootstrapTimer);
    this.bootstrapTimer = null;
  }

  /**
   * Encola objectKeys de forma idempotente (unique object_key+reason).
   * Solo acepta prefijos de carpetas de upload; no borra físicos aquí (post-COMMIT).
   */
  async enqueueKeys(
    tx: Prisma.TransactionClient,
    keys: string[],
    formerUserId: string,
    reason = 'user_account_deletion',
  ): Promise<number> {
    const unique = [
      ...new Set(
        keys
          .map((k) => k.replace(/^\//, '').trim())
          .filter((k) => isAccountDeletionObjectKey(k)),
      ),
    ];
    let created = 0;
    for (const objectKey of unique) {
      let jobId: string | null = null;
      try {
        const job = await tx.storageDeletionJob.create({
          data: {
            objectKey,
            reason,
            formerUserId,
            status: StorageDeletionJobStatus.PENDING,
            nextAttemptAt: new Date(),
          },
        });
        jobId = job.id;
        created += 1;
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          const existing = await tx.storageDeletionJob.findUnique({
            where: { objectKey_reason: { objectKey, reason } },
            select: { id: true },
          });
          jobId = existing?.id ?? null;
        } else {
          throw err;
        }
      }
      // Tombstone PENDING_DELETE en la misma TX (fail-closed para writers).
      await this.lifecycle.markPendingDelete(tx, objectKey, jobId);
    }
    return created;
  }

  async processPendingBatch(): Promise<{ processed: number; failed: number; abandoned: number }> {
    if (this.running) return { processed: 0, failed: 0, abandoned: 0 };
    this.running = true;
    let processed = 0;
    let failed = 0;
    let abandoned = 0;
    try {
      await this.requeueStaleProcessing();
      const claimed = await this.claimJobs(BATCH_SIZE);
      for (const job of claimed) {
        const outcome = await this.processClaimed(job.id, job.objectKey, job.formerUserId, job.attempts);
        if (outcome === 'completed') processed += 1;
        else if (outcome === 'abandoned') abandoned += 1;
        else failed += 1;
      }
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'storage_deletion_batch_failed',
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    } finally {
      this.running = false;
    }
    return { processed, failed, abandoned };
  }

  /** Evita doble procesamiento entre instancias: claim atómico PENDING/FAILED → PROCESSING. */
  private async claimJobs(limit: number): Promise<
    Array<{ id: string; objectKey: string; formerUserId: string | null; attempts: number }>
  > {
    const now = new Date();
    const candidates = await this.prisma.storageDeletionJob.findMany({
      where: {
        status: {
          in: [
            StorageDeletionJobStatus.PENDING,
            StorageDeletionJobStatus.FAILED,
            StorageDeletionJobStatus.DEFERRED,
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
      objectKey: string;
      formerUserId: string | null;
      attempts: number;
    }> = [];

    for (const row of candidates) {
      if (claimed.length >= limit) break;
      const updated = await this.prisma.storageDeletionJob.updateMany({
        where: {
          id: row.id,
          status: {
            in: [
              StorageDeletionJobStatus.PENDING,
              StorageDeletionJobStatus.FAILED,
              StorageDeletionJobStatus.DEFERRED,
            ],
          },
          nextAttemptAt: { lte: now },
        },
        data: { status: StorageDeletionJobStatus.PROCESSING },
      });
      if (updated.count !== 1) continue;
      const job = await this.prisma.storageDeletionJob.findUnique({
        where: { id: row.id },
        select: { id: true, objectKey: true, formerUserId: true, attempts: true },
      });
      if (job) claimed.push(job);
    }
    return claimed;
  }

  private async requeueStaleProcessing(): Promise<void> {
    const staleBefore = new Date(Date.now() - STALE_PROCESSING_MS);
    await this.prisma.storageDeletionJob.updateMany({
      where: {
        status: StorageDeletionJobStatus.PROCESSING,
        updatedAt: { lt: staleBefore },
      },
      data: {
        status: StorageDeletionJobStatus.FAILED,
        lastError: 'stale_processing_requeued',
        nextAttemptAt: new Date(),
      },
    });
  }

  private backoffMs(attempts: number): number {
    // 15s, 30s, 60s, ... cap 15m
    const base = 15_000 * Math.pow(2, Math.max(0, attempts));
    return Math.min(base, 15 * 60_000);
  }

  /**
   * Referencias vivas en PostgreSQL al objectKey (ledger + URLs supervivientes).
   * Reduce (no elimina) la ventana TOCTOU antes de DeleteObject frente a R2.
   */
  private async findLiveObjectKeyReference(objectKey: string): Promise<string | null> {
    const key = objectKey.replace(/^\//, '').trim();
    if (!key) return 'empty_key';

    const upload = await this.prisma.uploadAsset.findFirst({
      where: { objectKey: key },
      select: { id: true },
    });
    if (upload) return 'upload_asset';

    const drink = await this.prisma.drink.findFirst({
      where: {
        OR: [{ imageKey: key }, { imageUrl: key }, { imageUrl: { contains: key } }],
      },
      select: { id: true },
    });
    if (drink) return 'drink_catalog';

    const userAvatar = await this.prisma.user.findFirst({
      where: { avatarUrl: { contains: key } },
      select: { id: true },
    });
    if (userAvatar) return 'user_avatar';

    const bar = await this.prisma.bar.findFirst({
      where: {
        OR: [{ logoUrl: { contains: key } }, { bannerUrl: { contains: key } }],
      },
      select: { id: true },
    });
    if (bar) return 'bar_branding';

    const promo = await this.prisma.barPromotion.findFirst({
      where: { imageUrl: { contains: key } },
      select: { id: true },
    });
    if (promo) return 'bar_promotion';

    const special = await this.prisma.barSpecialDrink.findFirst({
      where: { imageUrl: { contains: key } },
      select: { id: true },
    });
    if (special) return 'bar_special_drink';

    const venue = await this.prisma.barVenueEvent.findFirst({
      where: { imageUrl: { contains: key } },
      select: { id: true },
    });
    if (venue) return 'bar_venue_event';

    const rooftop = await this.prisma.barRooftopPackage.findFirst({
      where: { imageUrl: { contains: key } },
      select: { id: true },
    });
    if (rooftop) return 'bar_rooftop_package';

    const globalEvent = await this.prisma.globalEvent.findFirst({
      where: { imageUrl: { contains: key } },
      select: { id: true },
    });
    if (globalEvent) return 'global_event';

    const feed = await this.prisma.feedPost.findFirst({
      where: {
        OR: [{ imageKey: key }, { imageUrl: key }, { imageUrl: { contains: key } }],
      },
      select: { id: true },
    });
    if (feed) return 'feed_post';

    const chat = await this.prisma.chatMessage.findFirst({
      where: {
        OR: [
          { imageKey: key },
          { imageUrl: key },
          { imageUrl: { contains: key } },
          { audioUrl: { contains: key } },
        ],
      },
      select: { id: true },
    });
    if (chat) return 'chat_message';

    const chatRoom = await this.prisma.chatRoom.findFirst({
      where: {
        OR: [{ avatarUrl: { contains: key } }, { coverUrl: { contains: key } }],
      },
      select: { id: true },
    });
    if (chatRoom) return 'chat_room';

    const magazine = await this.prisma.magazineEditorial.findFirst({
      where: { imageUrl: { contains: key } },
      select: { id: true },
    });
    if (magazine) return 'magazine_editorial';

    const medalVersion = await this.prisma.barMissionMedalVersion.findFirst({
      where: {
        OR: [{ artworkUrl: { contains: key } }, { artworkUrl: key }],
      },
      select: { id: true },
    });
    if (medalVersion) return 'medal_version_artwork';

    const medalProposal = await this.prisma.barMedalDesignProposal.findFirst({
      where: {
        OR: [{ imageUrl: { contains: key } }, { imageUrl: key }],
      },
      select: { id: true },
    });
    if (medalProposal) return 'medal_design_proposal';

    // artworkAssetId → UploadAsset.objectKey (si la fila asset sigue viva ya cubierto arriba)
    const proposalByAsset = await this.prisma.barMedalDesignProposal.findFirst({
      where: { artworkAsset: { objectKey: key } },
      select: { id: true },
    });
    if (proposalByAsset) return 'medal_design_proposal_asset';

    return null;
  }

  private async processClaimed(
    jobId: string,
    objectKey: string,
    formerUserId: string | null,
    attemptsBefore: number,
  ): Promise<'completed' | 'failed' | 'abandoned'> {
    const nextAttempts = attemptsBefore + 1;
    try {
      if (!isAccountDeletionObjectKey(objectKey)) {
        await this.prisma.storageDeletionJob.update({
          where: { id: jobId },
          data: {
            status: StorageDeletionJobStatus.ABANDONED,
            lastError: 'invalid_or_external_object_key',
            attempts: nextAttempts,
          },
        });
        if (formerUserId) await this.maybeCompleteAudit(formerUserId);
        return 'abandoned';
      }

      if (!isObjectKeyScopedToFormerUser(objectKey, formerUserId)) {
        await this.prisma.storageDeletionJob.update({
          where: { id: jobId },
          data: {
            status: StorageDeletionJobStatus.ABANDONED,
            lastError: 'object_key_owner_scope_mismatch',
            attempts: nextAttempts,
          },
        });
        if (formerUserId) await this.maybeCompleteAudit(formerUserId);
        return 'abandoned';
      }

      // TX corta: advisory lock + re-scan refs + PENDING_DELETE → DELETING.
      // Nunca R2 dentro de TX. STORAGE_LIFECYCLE_ENFORCE no salta este protocolo.
      const transition = await this.prisma.$transaction(async (tx) =>
        this.lifecycle.transitionToDeletingIfUnreferenced(
          tx,
          objectKey,
          jobId,
          (key) => this.findLiveObjectKeyReference(key),
        ),
      );

      if (transition.outcome === 'still_referenced') {
        await this.lifecycle.markPendingDelete(this.prisma, objectKey, jobId);
        await this.prisma.storageDeletionJob.update({
          where: { id: jobId },
          data: {
            status: StorageDeletionJobStatus.DEFERRED,
            lastError: `still_referenced:${transition.reason}`,
            attempts: nextAttempts,
            nextAttemptAt: new Date(Date.now() + this.backoffMs(nextAttempts)),
            completedAt: null,
          },
        });
        if (formerUserId) await this.maybeCompleteAudit(formerUserId);
        return 'failed';
      }
      if (transition.outcome === 'already_deleted') {
        await this.prisma.storageDeletionJob.update({
          where: { id: jobId },
          data: {
            status: StorageDeletionJobStatus.COMPLETED,
            completedAt: new Date(),
            lastError: null,
            attempts: nextAttempts,
          },
        });
        if (formerUserId) await this.maybeCompleteAudit(formerUserId);
        return 'completed';
      }
      if (transition.outcome === 'not_pending') {
        // Carrera: re-marcar pending y diferir
        await this.lifecycle.markPendingDelete(this.prisma, objectKey, jobId);
        await this.prisma.storageDeletionJob.update({
          where: { id: jobId },
          data: {
            status: StorageDeletionJobStatus.DEFERRED,
            lastError: 'lifecycle_not_pending_delete',
            attempts: nextAttempts,
            nextAttemptAt: new Date(Date.now() + this.backoffMs(nextAttempts)),
          },
        });
        return 'failed';
      }

      // Fuera de TX — timeout ambiguo deja lifecycle en DELETING (no ACTIVE).
      await this.storage.deleteObject(objectKey);

      await this.prisma.$transaction(async (tx) => {
        await this.lifecycle.markDeleted(tx, objectKey, jobId);
        await tx.storageDeletionJob.update({
          where: { id: jobId },
          data: {
            status: StorageDeletionJobStatus.COMPLETED,
            completedAt: new Date(),
            lastError: null,
            attempts: nextAttempts,
          },
        });
      });
      if (formerUserId) {
        await this.maybeCompleteAudit(formerUserId);
      }
      return 'completed';
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown';
      if (nextAttempts >= MAX_ATTEMPTS) {
        await this.prisma.storageDeletionJob.update({
          where: { id: jobId },
          data: {
            status: StorageDeletionJobStatus.ABANDONED,
            lastError: message.slice(0, 500),
            attempts: nextAttempts,
          },
        });
        this.logger.error(
          JSON.stringify({
            event: 'storage_deletion_abandoned',
            jobId,
            objectKey,
            attempts: nextAttempts,
          }),
        );
        // Cierra auditoría aunque queden objetos no purgados (requiere alerta operativa).
        if (formerUserId) {
          await this.maybeCompleteAudit(formerUserId);
        }
        return 'abandoned';
      }
      await this.prisma.storageDeletionJob.update({
        where: { id: jobId },
        data: {
          status: StorageDeletionJobStatus.FAILED,
          lastError: message.slice(0, 500),
          attempts: nextAttempts,
          nextAttemptAt: new Date(Date.now() + this.backoffMs(nextAttempts)),
        },
      });
      return 'failed';
    }
  }

  private async maybeCompleteAudit(formerUserId: string): Promise<void> {
    const pending = await this.prisma.storageDeletionJob.count({
      where: {
        formerUserId,
        status: {
          in: [
            StorageDeletionJobStatus.PENDING,
            StorageDeletionJobStatus.PROCESSING,
            StorageDeletionJobStatus.FAILED,
            StorageDeletionJobStatus.DEFERRED,
          ],
        },
      },
    });
    if (pending > 0) return;

    // ABANDONED = purga incompleta; no fingir COMPLETED (ops debe reintentar).
    const abandoned = await this.prisma.storageDeletionJob.count({
      where: {
        formerUserId,
        status: StorageDeletionJobStatus.ABANDONED,
      },
    });
    if (abandoned > 0) {
      this.logger.warn(
        JSON.stringify({
          event: 'account_deletion_audit_held_storage_abandoned',
          formerUserId,
          abandoned,
        }),
      );
      return;
    }

    // No marcar COMPLETED si queda outbox de suscripción (BAR).
    const subPending = await this.prisma.subscriptionCancellationJob.count({
      where: {
        formerUserId,
        status: {
          in: ['PENDING', 'PROCESSING', 'FAILED', 'BLOCKED_AWAITING_POLICY', 'ABANDONED'],
        },
      },
    });
    if (subPending > 0) return;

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

  /** Reintento admin controlado: ABANDONED/FAILED/DEFERRED → PENDING. */
  async requeueJob(jobId: string): Promise<{ id: string; status: StorageDeletionJobStatus }> {
    const job = await this.prisma.storageDeletionJob.findUnique({ where: { id: jobId } });
    if (!job) {
      throw new NotFoundException('Trabajo de storage no encontrado');
    }
    if (
      job.status !== StorageDeletionJobStatus.ABANDONED &&
      job.status !== StorageDeletionJobStatus.FAILED &&
      job.status !== StorageDeletionJobStatus.DEFERRED
    ) {
      throw new BadRequestException(
        'Solo se pueden reintentar trabajos FAILED, DEFERRED o ABANDONED',
      );
    }
    const updated = await this.prisma.storageDeletionJob.update({
      where: { id: jobId },
      data: {
        status: StorageDeletionJobStatus.PENDING,
        nextAttemptAt: new Date(),
        lastError: null,
        attempts: Math.min(job.attempts, 7),
      },
    });
    return { id: updated.id, status: updated.status };
  }
}
