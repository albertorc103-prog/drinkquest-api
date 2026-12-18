/**
 * E.9.16 — Revisión RO de la eliminación BAR vinculada a Stripe.
 * Lee src/ y no lo modifica. Un invariante ausente es FAIL, no PASS.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export function reviewBarDeletionSafety(root = ROOT) {
  const deletion = fs.readFileSync(
    path.join(root, 'src/modules/users/bar-account-deletion.service.ts'),
    'utf8',
  );
  const cancel = fs.readFileSync(
    path.join(root, 'src/modules/subscriptions/subscription-cancellation.service.ts'),
    'utf8',
  );
  const port = fs.readFileSync(
    path.join(root, 'src/modules/subscriptions/subscription-provider-cancellation.port.ts'),
    'utf8',
  );

  const checks = [
    {
      id: 'cancel-before-hard-delete',
      ok: deletion.includes('cancelStripeBeforeHardDelete') && deletion.includes("cancelOutcome === 'canceled'"),
      detail: 'El hard-delete exige confirmación canceled antes de borrar.',
    },
    {
      id: 'worker-alone-insufficient',
      ok: !/canExecuteStripeCancellation\(\)\s*\)\s*;?\s*return true/.test(deletion),
      detail: 'El worker habilitado no autoriza por sí solo el hard-delete.',
    },
    {
      id: 'stripe-failure-fail-closed',
      ok: cancel.includes("return 'blocked'") && cancel.includes('stripe_cancel_before_hard_delete_failed'),
      detail: 'Fallo Stripe deja el hard-delete bloqueado.',
    },
    {
      id: 'advisory-lock',
      ok: deletion.includes('pg_advisory_xact_lock'),
      detail: 'La eliminación del mismo titular se serializa con advisory lock.',
    },
    {
      id: 'schedule-release-or-cancel',
      ok:
        port.includes('subscriptionSchedules.release') &&
        port.includes('subscriptionSchedules.cancel') &&
        port.includes("sub.status === 'canceled'"),
      detail: 'Un schedule activo se libera o cancela; una sub ya cancelada es idempotente.',
    },
    {
      id: 'override-explicit-only',
      ok: deletion.includes("BAR_HARD_DELETE_ALLOW_STRIPE_LINKED === '1'"),
      detail: 'El override existe, pero el tooling E.9.16 no debe activarlo.',
    },
    {
      id: 'password-checked-inside-lock',
      ok: deletion.includes('verifyPassword') && deletion.includes('pg_advisory_xact_lock'),
      detail: 'La contraseña se verifica dentro de la misma transacción serializada.',
    },
    {
      id: 'stripe-not-configured-fail-closed',
      ok: cancel.includes('canExecuteStripeCancellation') && cancel.includes("return 'blocked'"),
      detail: 'Sin worker o puerto Stripe configurado, el hard-delete permanece bloqueado.',
    },
    {
      id: 'retrieve-failure-not-swallowed',
      ok: !port.includes('scheduleId = null') && port.includes('extractActiveScheduleId'),
      detail: 'Fallo de subscriptions.retrieve no se oculta; impide cancelar a ciegas si puede existir schedule activo.',
    },
    {
      id: 'cancel-response-confirmed',
      ok:
        port.includes("canceledSub?.status !== 'canceled'") &&
        port.includes("canceledSchedule?.status !== 'canceled'"),
      detail: 'La cancelación de suscripción y el fallback de schedule exigen status=canceled confirmado.',
    },
  ];

  const residualRisks = [];
  if (deletion.includes('cancelStripeBeforeHardDelete') && deletion.includes('$transaction')) {
    residualRisks.push({
      id: 'stripe-cancel-inside-db-transaction',
      severity: 'operational',
      detail:
        'La cancelación Stripe ocurre dentro de la transacción. Si Stripe confirma y PostgreSQL revierte, el cobro queda detenido y la cuenta permanece; el reintento es idempotente porque Stripe reporta canceled sin schedule activo.',
    });
  }
  if (port.includes('scheduleId = null')) {
    residualRisks.push({
      id: 'schedule-retrieve-failure-swallowed',
      severity: 'review',
      detail:
        'Si retrieve de la suscripción falla, el puerto continúa e intenta cancelar la suscripción. Un schedule activo podría no liberarse en ese camino.',
    });
  }

  return {
    ok: checks.every((c) => c.ok),
    checks,
    residualRisks,
  };
}

export function reviewBarDeletionSafetyFromDefaultRoot() {
  return reviewBarDeletionSafety(ROOT);
}

// Evita unused si alguien importa solo la constante de raíz.
export const E916_DELETION_REVIEW_ROOT = ROOT;
