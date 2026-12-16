import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { BarTrialEligibilityStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import {
  hashBarIdForTrialAudit,
  hashTrialEligibilityKey,
} from './stripe-commercial-policy.util';

/** Hold de Checkout: abandonado libera elegibilidad (TRIAL no consume). */
export const TRIAL_RESERVATION_TTL_MS = 2 * 60 * 60 * 1000;

export type TrialEligibilityMaterial = {
  barId: string;
  googlePlaceId?: string | null;
};

@Injectable()
export class BarTrialEligibilityService {
  private readonly logger = new Logger(BarTrialEligibilityService.name);

  constructor(private readonly prisma: PrismaService) {}

  resolveEligibilityKey(material: TrialEligibilityMaterial): string {
    const place = (material.googlePlaceId ?? '').trim();
    if (place) {
      return hashTrialEligibilityKey({ taxIdNormalized: `place:${place.toLowerCase()}` });
    }
    // Limitación documentada: sin googlePlaceId no hay identidad fiscal durable post hard-delete.
    return hashTrialEligibilityKey({ ownerUserId: `bar:${material.barId}` });
  }

  async assertEligibleOrThrow(
    material: TrialEligibilityMaterial,
    now: Date = new Date(),
  ): Promise<{
    eligible: true;
    eligibilityKey: string;
    exceptionId?: string;
  }> {
    const eligibilityKey = this.resolveEligibilityKey(material);
    await this.expireStaleReservations(eligibilityKey, now);

    const row = await this.prisma.barTrialEligibility.findUnique({
      where: { eligibilityKey },
    });
    if (!row) {
      const exception = await this.findUsableException(eligibilityKey, now);
      return { eligible: true, eligibilityKey, exceptionId: exception?.id };
    }
    if (row.status === BarTrialEligibilityStatus.CONSUMED) {
      const exception = await this.findUsableException(eligibilityKey, now);
      if (!exception) {
        throw new ConflictException(
          'Este negocio ya utilizó su periodo de prueba gratuito.',
        );
      }
      return { eligible: true, eligibilityKey, exceptionId: exception.id };
    }
    // RESERVED vigente → conflicto concurrente
    if (row.reservedUntil && row.reservedUntil > now) {
      throw new ConflictException(
        'Ya hay un inicio de prueba en curso. Completa o espera a que expire el checkout.',
      );
    }
    return { eligible: true, eligibilityKey, exceptionId: row.exceptionId ?? undefined };
  }

  /**
   * Reserva atómica. No marca CONSUMED (Checkout abandonado no consume).
   */
  async reserveForCheckout(
    material: TrialEligibilityMaterial,
    checkoutSessionId: string,
    now: Date = new Date(),
  ): Promise<{ reservationToken: string; eligibilityKey: string }> {
    const gate = await this.assertEligibleOrThrow(material, now);
    const reservationToken = randomUUID();
    const reservedUntil = new Date(now.getTime() + TRIAL_RESERVATION_TTL_MS);
    const barHash = hashBarIdForTrialAudit(material.barId);

    try {
      await this.prisma.$transaction(async (tx) => {
        await this.expireStaleReservationsTx(tx, gate.eligibilityKey, now);
        const existing = await tx.barTrialEligibility.findUnique({
          where: { eligibilityKey: gate.eligibilityKey },
        });
        if (existing?.status === BarTrialEligibilityStatus.CONSUMED) {
          if (!gate.exceptionId) {
            throw new ConflictException(
              'Este negocio ya utilizó su periodo de prueba gratuito.',
            );
          }
          // Excepción: crear nueva fila no aplica (unique key); actualizar tras consumir excepción.
          await this.consumeExceptionTx(tx, gate.exceptionId, now);
          await tx.barTrialEligibility.update({
            where: { eligibilityKey: gate.eligibilityKey },
            data: {
              status: BarTrialEligibilityStatus.RESERVED,
              trialConsumedAt: null,
              reservedUntil,
              reservationToken,
              stripeCheckoutSessionId: checkoutSessionId,
              exceptionId: gate.exceptionId,
              sourceBarIdHash: barHash,
            },
          });
          return;
        }
        if (
          existing?.status === BarTrialEligibilityStatus.RESERVED &&
          existing.reservedUntil &&
          existing.reservedUntil > now
        ) {
          throw new ConflictException(
            'Ya hay un inicio de prueba en curso. Completa o espera a que expire el checkout.',
          );
        }
        if (gate.exceptionId) {
          await this.consumeExceptionTx(tx, gate.exceptionId, now);
        }
        await tx.barTrialEligibility.upsert({
          where: { eligibilityKey: gate.eligibilityKey },
          create: {
            eligibilityKey: gate.eligibilityKey,
            status: BarTrialEligibilityStatus.RESERVED,
            reservedUntil,
            reservationToken,
            stripeCheckoutSessionId: checkoutSessionId,
            sourceBarIdHash: barHash,
            exceptionId: gate.exceptionId ?? null,
          },
          update: {
            status: BarTrialEligibilityStatus.RESERVED,
            trialConsumedAt: null,
            reservedUntil,
            reservationToken,
            stripeCheckoutSessionId: checkoutSessionId,
            sourceBarIdHash: barHash,
            exceptionId: gate.exceptionId ?? null,
          },
        });
      });
    } catch (err) {
      if (err instanceof ConflictException) throw err;
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException(
          'Ya hay un inicio de prueba en curso. Reintenta en unos segundos.',
        );
      }
      throw err;
    }

    return { reservationToken, eligibilityKey: gate.eligibilityKey };
  }

  /** Consumo definitivo al confirmar trial Stripe (webhook / sync). */
  async markConsumed(
    material: TrialEligibilityMaterial,
    now: Date = new Date(),
  ): Promise<void> {
    const eligibilityKey = this.resolveEligibilityKey(material);
    await this.prisma.barTrialEligibility.upsert({
      where: { eligibilityKey },
      create: {
        eligibilityKey,
        status: BarTrialEligibilityStatus.CONSUMED,
        trialConsumedAt: now,
        sourceBarIdHash: hashBarIdForTrialAudit(material.barId),
      },
      update: {
        status: BarTrialEligibilityStatus.CONSUMED,
        trialConsumedAt: now,
        reservedUntil: null,
        reservationToken: null,
      },
    });
  }

  async grantAdminException(input: {
    barId: string;
    googlePlaceId?: string | null;
    adminUserId: string;
    reason: string;
    validityDays?: number;
  }) {
    const reason = input.reason?.trim();
    if (!reason || reason.length < 8) {
      throw new ConflictException('Motivo de excepción demasiado corto (mín. 8 caracteres).');
    }
    const bar = await this.prisma.bar.findFirst({
      where: { id: input.barId, deletedAt: null },
      select: { id: true, googlePlaceId: true, ownerUserId: true },
    });
    if (!bar) throw new NotFoundException('Bar no encontrado');

    // Un BAR no puede auto-concedersela (defensa; el controller ya exige permiso admin).
    if (bar.ownerUserId && bar.ownerUserId === input.adminUserId) {
      throw new ForbiddenException('Un titular BAR no puede autorizar su propia excepción.');
    }

    const eligibilityKey = this.resolveEligibilityKey({
      barId: bar.id,
      googlePlaceId: input.googlePlaceId ?? bar.googlePlaceId,
    });
    const validityDays = Math.max(1, Math.min(input.validityDays ?? 30, 90));
    const expiresAt = new Date(Date.now() + validityDays * 24 * 60 * 60 * 1000);

    const open = await this.prisma.barTrialAdminException.findFirst({
      where: {
        eligibilityKey,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (open) {
      throw new ConflictException('Ya existe una excepción vigente no consumida para este negocio.');
    }

    const created = await this.prisma.barTrialAdminException.create({
      data: {
        eligibilityKey,
        beneficiaryBarIdHash: hashBarIdForTrialAudit(bar.id),
        authorizedByAdminId: input.adminUserId,
        reason: reason.slice(0, 500),
        expiresAt,
      },
    });

    this.logger.log(
      JSON.stringify({
        event: 'bar_trial_exception_granted',
        exceptionId: created.id,
        adminUserId: input.adminUserId,
        eligibilityKeyPrefix: eligibilityKey.slice(0, 24),
        expiresAt: expiresAt.toISOString(),
      }),
    );
    return {
      id: created.id,
      expiresAt: created.expiresAt,
      eligibilityKeyPrefix: eligibilityKey.slice(0, 24),
    };
  }

  private async findUsableException(eligibilityKey: string, now: Date) {
    return this.prisma.barTrialAdminException.findFirst({
      where: {
        eligibilityKey,
        consumedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  private async consumeExceptionTx(
    tx: Prisma.TransactionClient,
    exceptionId: string,
    now: Date,
  ) {
    const updated = await tx.barTrialAdminException.updateMany({
      where: { id: exceptionId, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    if (updated.count !== 1) {
      throw new ConflictException('La excepción administrativa ya fue consumida o expiró.');
    }
  }

  private async expireStaleReservations(eligibilityKey: string, now: Date) {
    await this.prisma.barTrialEligibility.deleteMany({
      where: {
        eligibilityKey,
        status: BarTrialEligibilityStatus.RESERVED,
        reservedUntil: { lt: now },
      },
    });
  }

  private async expireStaleReservationsTx(
    tx: Prisma.TransactionClient,
    eligibilityKey: string,
    now: Date,
  ) {
    await tx.barTrialEligibility.deleteMany({
      where: {
        eligibilityKey,
        status: BarTrialEligibilityStatus.RESERVED,
        reservedUntil: { lt: now },
      },
    });
  }
}
