/**
 * FASE WEB (pendiente): solicitud pública de eliminación de cuenta.
 *
 * Flujo previsto (NO expuesto aún — no crear endpoint público inseguro):
 * 1. POST /account-deletion/request { email } → envía email con token de un solo uso.
 * 2. POST /account-deletion/confirm { token } → verifica identidad.
 * 3. AccountDeletionService.deleteOwnAccount / flujos autenticados — MISMO servicio que Android.
 *
 * Contrato web documentado: docs/ACCOUNT_DELETION_WEB_CONTRACT.md
 * Persistencia futura: tabla AccountDeletionRequest (tokenHash, expiresAt, usedAt).
 */
export const ACCOUNT_DELETION_WEB_PHASE_NOTES = {
  status: 'prepared_not_implemented',
  sharedService: 'AccountDeletionService.deleteOwnAccount',
  androidEntry: 'POST /users/me/delete + password',
  webContract: 'docs/ACCOUNT_DELETION_WEB_CONTRACT.md',
} as const;
