import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

export type WebhookClaimResult = 'claimed' | 'already_processed' | 'in_flight';

/**
 * Deduplicación persistente por Stripe event.id.
 * Claim inserta fila sin processedAt; solo tras éxito se marca processed.
 * Fallo → failedAt + lastError (Stripe puede reentregar; claim existente in_flight
 * con processedAt null y claimed reciente se trata como in_flight).
 */
@Injectable()
export class StripeWebhookDedupService {
  private readonly logger = new Logger(StripeWebhookDedupService.name);

  constructor(private readonly prisma: PrismaService) {}

  async claim(eventId: string, type: string, createdAtStripe: number): Promise<WebhookClaimResult> {
    const existing = await this.prisma.stripeWebhookEvent.findUnique({ where: { id: eventId } });
    if (existing?.processedAt) return 'already_processed';
    if (existing && !existing.processedAt) {
      // Reentrega mientras procesamos o tras fallo: permitir reintento si failedAt set.
      if (existing.failedAt) {
        await this.prisma.stripeWebhookEvent.update({
          where: { id: eventId },
          data: { failedAt: null, lastError: null, claimedAt: new Date() },
        });
        return 'claimed';
      }
      return 'in_flight';
    }

    try {
      await this.prisma.stripeWebhookEvent.create({
        data: {
          id: eventId,
          type,
          createdAtStripe,
        },
      });
      return 'claimed';
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const again = await this.prisma.stripeWebhookEvent.findUnique({ where: { id: eventId } });
        if (again?.processedAt) return 'already_processed';
        return 'in_flight';
      }
      throw err;
    }
  }

  async markProcessed(eventId: string): Promise<void> {
    await this.prisma.stripeWebhookEvent.update({
      where: { id: eventId },
      data: { processedAt: new Date(), failedAt: null, lastError: null },
    });
  }

  async markFailed(eventId: string, error: unknown): Promise<void> {
    const message =
      error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
    try {
      await this.prisma.stripeWebhookEvent.update({
        where: { id: eventId },
        data: { failedAt: new Date(), lastError: message },
      });
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_webhook_dedup_mark_failed_error',
          eventId,
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
  }
}
