/**
 * SEC-7A-22: cierre comercial **definitivo** (hard-delete BAR / titular eliminado).
 *
 * NO usar `isActive === false` solo: eso puede ser suspensión temporal admin y
 * Stripe debe poder sincronizar recuperación autorizada (invoice.paid → ACTIVE).
 *
 * Cierre definitivo = `deletedAt` set **o** `ownerUserId` ausente (titular hard-deleted).
 */
export type BarCommercialGate = {
  deletedAt: Date | string | null;
  isActive?: boolean;
  ownerUserId: string | null;
};

export function isBarCommerciallyClosed(
  bar: BarCommercialGate | null | undefined,
): boolean {
  if (!bar) return true;
  if (bar.deletedAt != null) return true;
  if (bar.ownerUserId == null || String(bar.ownerUserId).trim() === '') return true;
  return false;
}
