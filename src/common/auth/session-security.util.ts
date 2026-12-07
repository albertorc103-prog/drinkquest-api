import { createHash } from 'node:crypto';

const CANONICAL_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SessionRevocationReason =
  | 'logout'
  | 'logout_all'
  | 'password_change'
  | 'password_reset'
  | 'admin_role_change'
  | 'account_deleted'
  | string;

export interface ForceDisconnectOptions {
  /**
   * Cuando está definido, solo se desconectan sesiones/sockets cuya
   * `securityVersion` sea estrictamente menor que `minSecurityVersion`.
   * Las sesiones nuevas legítimas (`securityVersion >= minSecurityVersion`)
   * permanecen conectadas.
   *
   * Cuando es `undefined`, se desconectan todas las sesiones del usuario
   * (p. ej. eliminación definitiva de cuenta), salvo que `familyId` acote
   * la revocación a una sola familia de sesión.
   */
  minSecurityVersion?: number;
  /**
   * Familia de sesión (`fid` del JWT / `RefreshToken.familyId`).
   * Cuando está definida, solo se desconectan sockets de esa familia.
   */
  familyId?: string;
  reason?: SessionRevocationReason;
  eventId?: string;
}

/**
 * Normaliza un `userId` preservando IDs sintéticos en pruebas unitarias y
 * convirtiendo UUIDs a minúsculas canónicas.
 */
export function canonicalSessionUserId(userId: string): string {
  const trimmed = String(userId ?? '').trim();
  if (!trimmed) return '';
  return CANONICAL_UUID_REGEX.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

/**
 * Huella irreversible para telemetría de seguridad sin exponer UUIDs ni PII.
 */
export function sessionAuditFingerprint(value: string): string {
  const canonical = canonicalSessionUserId(value);
  if (!canonical) return 'unknown';
  return createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 12);
}

/**
 * Clave determinista de 32 bits con signo para `pg_advisory_xact_lock`,
 * compartida exactamente con `AccountDeletionService`, `BarAccountDeletionService`
 * y `AdminService` (`account-delete:${canonicalUserId}`).
 *
 * Orden global acíclico (DAG de 2 niveles):
 * - Nivel 0: `ROLE_GOVERNANCE_ADVISORY_LOCK_KEY` (exclusivo de `AdminService`)
 * - Nivel 1: `userAccountAdvisoryLockKey(userId)` (`AuthService`, `AccountDeletionService`, `BarAccountDeletionService`, `AdminService`)
 */
export function userAccountAdvisoryLockKey(userId: string): number {
  const canonical = canonicalSessionUserId(userId);
  const hex = createHash('sha256')
    .update(`account-delete:${canonical}`, 'utf8')
    .digest('hex')
    .slice(0, 8);
  return Number.parseInt(hex, 16) | 0;
}

/**
 * Predicado puro y monótono para revocación de sockets por generación (`securityVersion`).
 *
 * Propiedad conmutativa ante mensajes repetidos, tardíos o fuera de orden:
 * `{ s | s.sv < V_old } ⊆ { s | s.sv < V_new }` para todo `V_old <= V_new`,
 * por lo que una notificación tardía con `V_old` nunca desconecta una sesión con `sv >= V_new`.
 */
export function shouldDisconnectSocketForVersion(
  socketSecurityVersion: number | undefined,
  minSecurityVersion?: number,
): boolean {
  if (minSecurityVersion === undefined) {
    return true;
  }
  if (
    typeof socketSecurityVersion !== 'number' ||
    !Number.isInteger(socketSecurityVersion) ||
    socketSecurityVersion < 0
  ) {
    return true;
  }
  return socketSecurityVersion < minSecurityVersion;
}

/**
 * Predicado para logout individual por familia de sesión.
 * Sin `targetFamilyId` → no filtra por familia.
 * Con `targetFamilyId` → solo coincide la misma familia; sockets legacy sin `familyId`
 * no se cortan en logout individual (sí en logout-all / eliminación).
 */
export function shouldDisconnectSocketForFamily(
  socketFamilyId: string | undefined,
  targetFamilyId?: string,
): boolean {
  if (targetFamilyId === undefined) {
    return true;
  }
  const target = String(targetFamilyId).trim().toLowerCase();
  if (!target) {
    return true;
  }
  const socketFid = typeof socketFamilyId === 'string' ? socketFamilyId.trim().toLowerCase() : '';
  if (!socketFid) {
    return false;
  }
  return socketFid === target;
}
