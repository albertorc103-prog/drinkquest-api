import { createHash } from 'crypto';
import { SubscriptionPlan, SubscriptionStatus } from '@prisma/client';
import { resolveAppNow } from '../../common/time/app-clock.util';
import { normalizeSubscriptionPlan } from '../subscriptions/subscription-plan.util';

export type PlanChangeKind = 'upgrade' | 'downgrade' | 'same';

export const DEFAULT_GRACE_DAYS = 7;

/** Ranking comercial para upgrade/downgrade (no precios). */
export function planRank(plan: SubscriptionPlan | string | null | undefined): number {
  switch (normalizeSubscriptionPlan(plan)) {
    case SubscriptionPlan.LEGEND:
      return 3;
    case SubscriptionPlan.INTERMEDIATE:
      return 2;
    case SubscriptionPlan.EXPLORER:
      return 1;
    default:
      return 0;
  }
}

export function comparePlans(
  from: SubscriptionPlan | string | null | undefined,
  to: SubscriptionPlan | string | null | undefined,
): PlanChangeKind {
  const a = planRank(from);
  const b = planRank(to);
  if (b > a) return 'upgrade';
  if (b < a) return 'downgrade';
  return 'same';
}

/**
 * Compat SDK / API dahlia: periodo puede vivir en subscription o en el item.
 * No calcula prorrateo; solo lee timestamps Stripe.
 * Tipado laxo: SDK actual puede no declarar current_period_end en items.
 */
export function resolveSubscriptionPeriodEnd(stripeSub: unknown): Date | null {
  const sub = stripeSub as {
    current_period_end?: number | null;
    items?: { data?: Array<Record<string, unknown>> };
  };
  const top = sub.current_period_end;
  if (typeof top === 'number' && Number.isFinite(top) && top > 0) {
    return new Date(top * 1000);
  }
  const itemEnd = sub.items?.data?.[0]?.current_period_end;
  if (typeof itemEnd === 'number' && Number.isFinite(itemEnd) && itemEnd > 0) {
    return new Date(itemEnd * 1000);
  }
  return null;
}

export function computeGraceEndsAt(
  graceStartedAt: Date,
  graceDays: number = DEFAULT_GRACE_DAYS,
): Date {
  const days = Math.max(1, Math.floor(graceDays));
  return new Date(graceStartedAt.getTime() + days * 24 * 60 * 60 * 1000);
}

/**
 * DEC-06: gracia solo para renovación de suscripción previamente pagada (ACTIVE).
 * Primer cobro post-trial / subscription_create → false (tratamiento pendiente).
 */
export function shouldStartGrace(opts: {
  previousLocalStatus: SubscriptionStatus;
  billingReason?: string | null;
  /**
   * Evidencia de que ya hubo un periodo realmente pagado (el estado local pasó a ACTIVE por Stripe).
   * Una factura de trial con importe cero NO cuenta: el trial mantiene el estado local en TRIAL.
   * `null`/`undefined` = desconocido (no se asume).
   */
  hasPriorPaidPeriod?: boolean | null;
}): boolean {
  const reason = (opts.billingReason ?? '').toLowerCase();
  if (
    reason === 'subscription_create' ||
    reason === 'subscription_update' ||
    reason === 'manual'
  ) {
    return false;
  }
  // subscription_cycle u omitido tras ACTIVE
  if (opts.previousLocalStatus === SubscriptionStatus.ACTIVE) return true;
  // E.9.19.1 (R1): `customer.subscription.updated(past_due)` puede aplicarse ANTES que
  // `invoice.payment_failed` y dejar el local en PAST_DUE sin gracia. La renovación fallida de un periodo
  // previamente pagado debe iniciar la gracia con independencia del orden de llegada. Un primer cobro
  // post-trial (sin periodo pagado previo) sigue sin gracia.
  if (opts.previousLocalStatus === SubscriptionStatus.PAST_DUE) {
    return opts.hasPriorPaidPeriod === true;
  }
  return false;
}

/** Sticky: no reinicia por webhooks duplicados ni reintentos. */
export function stickyGraceWindow(
  existingGraceStartedAt: Date | null | undefined,
  existingGraceEndsAt: Date | null | undefined,
  failureAt: Date,
  graceDays: number = DEFAULT_GRACE_DAYS,
): { startedAt: Date; endsAt: Date } {
  if (existingGraceStartedAt && existingGraceEndsAt) {
    return { startedAt: existingGraceStartedAt, endsAt: existingGraceEndsAt };
  }
  const startedAt = failureAt;
  return { startedAt, endsAt: computeGraceEndsAt(startedAt, graceDays) };
}

export function isGraceActive(
  graceEndsAt: Date | null | undefined,
  now: Date = resolveAppNow(),
): boolean {
  return Boolean(graceEndsAt && graceEndsAt.getTime() >= now.getTime());
}

/** Beneficios comerciales durante gracia; al vencer → suspensión efectiva en evaluación. */
export function commercialBenefitsDuringGrace(
  graceEndsAt: Date | null | undefined,
  now: Date = resolveAppNow(),
): { qrEnabled: boolean; promoEnabled: boolean; withinGrace: boolean } {
  const withinGrace = isGraceActive(graceEndsAt, now);
  return {
    withinGrace,
    qrEnabled: withinGrace,
    promoEnabled: withinGrace,
  };
}

/**
 * DEC-02: no aplicar plan superior localmente mientras haya pending_update
 * o la suscripción quede incomplete (pago/SCA pendiente).
 */
export function shouldApplyPlanFromStripe(opts: {
  pendingUpdate: unknown;
  stripeStatus?: string | null;
  localPendingPlanKind?: string | null;
}): boolean {
  if (opts.pendingUpdate != null) return false;
  const status = (opts.stripeStatus ?? '').toLowerCase();
  if (status === 'incomplete' || status === 'incomplete_expired') return false;
  if (opts.localPendingPlanKind === 'UPGRADE' && status === 'past_due') {
    // Upgrade fallido: conservar plan anterior hasta invoice.paid / pending_update_applied
    return false;
  }
  return true;
}

/** Trial Stripe Checkout: off por defecto hasta aprobación de parámetros DEC-01. */
export function isStripeCheckoutTrialEnabled(
  envValue: string | undefined = process.env.BAR_TRIAL_ENABLED,
): boolean {
  return String(envValue ?? '').trim().toLowerCase() === 'true';
}

/** TRIAL-01: default comercial aprobado = 30 días naturales. */
export const APPROVED_TRIAL_DAYS = 30;

export function resolveTrialDays(
  envValue: string | undefined = process.env.BAR_TRIAL_DAYS,
  fallback = APPROVED_TRIAL_DAYS,
): number {
  const n = parseInt(envValue ?? String(fallback), 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

export function resolveGraceDays(
  envValue: string | undefined = process.env.BAR_GRACE_DAYS,
  fallback = DEFAULT_GRACE_DAYS,
): number {
  const n = parseInt(envValue ?? String(fallback), 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

/**
 * Clave durable de elegibilidad trial sin PII en claro.
 * Preferir taxId normalizado; si no, ownerUserId.
 */
export function hashTrialEligibilityKey(parts: {
  ownerUserId?: string | null;
  taxIdNormalized?: string | null;
}): string {
  const tax = (parts.taxIdNormalized ?? '').trim().toLowerCase();
  const owner = (parts.ownerUserId ?? '').trim().toLowerCase();
  const material = tax || owner;
  if (!material) {
    throw new Error('trial_eligibility_key_material_missing');
  }
  const digest = createHash('sha256').update(`dq_trial_v1:${material}`, 'utf8').digest('hex');
  return `dq_trial_v1:${digest}`;
}

export function hashBarIdForTrialAudit(barId: string): string {
  return createHash('sha256').update(`dq_bar:${barId}`, 'utf8').digest('hex').slice(0, 32);
}
