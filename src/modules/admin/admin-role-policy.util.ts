import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { Role, SubscriptionStatus } from '@prisma/client';
import { createHash } from 'crypto';
import { sha256 } from '../../common/utils/crypto.util';
import { AuthPermission } from '../auth/permissions/auth-permission.enum';
import { hasPermission } from '../auth/permissions/auth-context.util';

export const UUID_ANY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const VALID_ROLES: readonly Role[] = [
  Role.USER,
  Role.BAR,
  Role.ADMIN,
  Role.SUPER_ADMIN,
] as const;

/**
 * Jerarquía explícita de privilegios de plataforma.
 * USER y BAR comparten nivel no administrativo (separados por invariantes comerciales).
 * ADMIN administra operación diaria pero no gobierna cuentas administrativas.
 * SUPER_ADMIN es la raíz de confianza de gobierno de roles.
 */
export const ROLE_PRIVILEGE_RANK: Readonly<Record<Role, number>> = {
  [Role.USER]: 10,
  [Role.BAR]: 10,
  [Role.ADMIN]: 50,
  [Role.SUPER_ADMIN]: 100,
};

function signedInt32FromKey(seed: string): number {
  const hex = createHash('sha256').update(seed).digest('hex').slice(0, 8);
  return Number.parseInt(hex, 16) | 0;
}

/**
 * Lock transaccional global para serializar cambios de rol administrativos
 * (protege conteo de último SUPER_ADMIN y rol vivo del actor frente a carreras).
 */
export const ROLE_GOVERNANCE_ADVISORY_LOCK_KEY: number = signedInt32FromKey(
  'admin:role-governance:v1',
);

/**
 * Misma derivación que AccountDeletionService / BarAccountDeletionService
 * (`account-delete:${userId}`) para serializar contra bajas concurrentes del objetivo.
 */
export function userAccountAdvisoryLockKey(userId: string): number {
  return signedInt32FromKey(`account-delete:${userId}`);
}

export type AdminRoleRejectionReason =
  | 'invalid_actor'
  | 'invalid_target_id'
  | 'invalid_role'
  | 'self_role_change_forbidden'
  | 'insufficient_actor_privilege_for_target'
  | 'insufficient_actor_privilege_for_role'
  | 'target_not_found'
  | 'last_super_admin_protected'
  | 'bar_role_requires_active_establishment'
  | 'bar_commercial_relationship_active'
  | 'concurrent_modification_conflict';

export class AdminRolePolicyError extends Error {
  constructor(
    public readonly reason: AdminRoleRejectionReason,
    public readonly httpStatus: HttpStatus,
    public readonly userMessage: string,
    public readonly context: {
      actorRole?: Role | null;
      targetRole?: Role | null;
    } = {},
  ) {
    super(`Admin role policy rejected: ${reason}`);
    this.name = 'AdminRolePolicyError';
  }

  toHttpException(): HttpException {
    switch (this.httpStatus) {
      case HttpStatus.BAD_REQUEST:
        return new BadRequestException(this.userMessage);
      case HttpStatus.NOT_FOUND:
        return new NotFoundException(this.userMessage);
      case HttpStatus.CONFLICT:
        return new ConflictException(this.userMessage);
      case HttpStatus.FORBIDDEN:
      default:
        return new ForbiddenException(this.userMessage);
    }
  }
}

export function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && UUID_ANY_PATTERN.test(value.trim());
}

export function isValidRoleValue(value: unknown): value is Role {
  return typeof value === 'string' && (VALID_ROLES as readonly string[]).includes(value);
}

export function isAdministrativeRole(role: Role): boolean {
  return role === Role.ADMIN || role === Role.SUPER_ADMIN;
}

/** Huella irreversible (12 hex de SHA-256) sin exponer UUID ni PII en logs. */
export function auditEntityFingerprint(id: unknown): string {
  if (typeof id !== 'string' || !id.trim()) return 'invalid';
  return sha256(id.trim().toLowerCase()).slice(0, 12);
}

export interface RoleHierarchyCheckInput {
  actorId: string;
  actorRole: Role;
  targetId: string;
  targetRole: Role;
  newRole: Role;
}

export interface AdminUserRoleSafeView {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  securityVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Proyección defensiva explícita: garantiza que ninguna respuesta de `setUserRole`
 * incluya `passwordHash` ni columnas internas aunque un llamador o mock ignore `select`.
 */
export function toAdminUserRoleResponse(row: AdminUserRoleSafeView): AdminUserRoleSafeView {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    role: row.role,
    securityVersion: row.securityVersion,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Valida la política jerárquica pura (sin efectos secundarios):
 * 1. Solo ADMIN o SUPER_ADMIN con permiso efectivo MANAGE_USERS pueden invocar cambios de rol.
 * 2. Prohibición absoluta de cambios sobre la propia cuenta (autoescalamiento / autodegradación).
 * 3. ADMIN no puede modificar cuentas de privilegio igual o superior (ADMIN / SUPER_ADMIN).
 * 4. ADMIN no puede otorgar roles administrativos (ADMIN / SUPER_ADMIN).
 */
export function assertRoleHierarchyPolicy(input: RoleHierarchyCheckInput): void {
  const { actorId, actorRole, targetId, targetRole, newRole } = input;

  if (
    !isAdministrativeRole(actorRole) ||
    !hasPermission({ role: actorRole }, AuthPermission.MANAGE_USERS)
  ) {
    throw new AdminRolePolicyError(
      'invalid_actor',
      HttpStatus.FORBIDDEN,
      'No tienes permisos administrativos para modificar roles.',
      { actorRole, targetRole },
    );
  }

  if (actorId.toLowerCase() === targetId.toLowerCase()) {
    throw new AdminRolePolicyError(
      'self_role_change_forbidden',
      HttpStatus.FORBIDDEN,
      'No se permite modificar el propio rol mediante esta ruta.',
      { actorRole, targetRole },
    );
  }

  if (actorRole === Role.ADMIN) {
    if (ROLE_PRIVILEGE_RANK[targetRole] >= ROLE_PRIVILEGE_RANK[Role.ADMIN]) {
      throw new AdminRolePolicyError(
        'insufficient_actor_privilege_for_target',
        HttpStatus.FORBIDDEN,
        'Un administrador no puede modificar cuentas de privilegio igual o superior.',
        { actorRole, targetRole },
      );
    }

    if (newRole === Role.SUPER_ADMIN) {
      throw new AdminRolePolicyError(
        'insufficient_actor_privilege_for_role',
        HttpStatus.FORBIDDEN,
        'Un administrador no puede asignar el rol SUPER_ADMIN.',
        { actorRole, targetRole },
      );
    }

    if (ROLE_PRIVILEGE_RANK[newRole] >= ROLE_PRIVILEGE_RANK[Role.ADMIN]) {
      throw new AdminRolePolicyError(
        'insufficient_actor_privilege_for_role',
        HttpStatus.FORBIDDEN,
        'Solo un SUPER_ADMIN puede asignar roles administrativos.',
        { actorRole, targetRole },
      );
    }
  }
}

export interface RoleTransitionInvariantsInput {
  actorRole: Role;
  targetId: string;
  targetRole: Role;
  newRole: Role;
  activeSuperAdminIds: readonly string[];
  activeBarForTarget: {
    id: string;
    subscriptionStatus: SubscriptionStatus | null;
  } | null;
  hasAnyLinkedBar: boolean;
  hasOpenDeletionAssistance: boolean;
}

/**
 * Valida invariantes de estado del dominio cuando existe un cambio efectivo de rol (`targetRole !== newRole`):
 * - Protección del último SUPER_ADMIN activo.
 * - `-> BAR` requiere establecimiento activo y no eliminado con suscripción vinculada no cancelada.
 * - `-> no-BAR` requiere ausencia total de establecimiento comercial vinculado (`ownerUserId`)
 *   y ausencia de solicitudes abiertas de cierre asistido BAR.
 */
export function assertRoleTransitionInvariants(input: RoleTransitionInvariantsInput): void {
  const {
    actorRole,
    targetId,
    targetRole,
    newRole,
    activeSuperAdminIds,
    activeBarForTarget,
    hasAnyLinkedBar,
    hasOpenDeletionAssistance,
  } = input;

  if (targetRole === newRole) {
    return;
  }

  if (targetRole === Role.SUPER_ADMIN && newRole !== Role.SUPER_ADMIN) {
    const remainingOthers = activeSuperAdminIds.filter((id) => id !== targetId);
    if (activeSuperAdminIds.length <= 1 || remainingOthers.length < 1) {
      throw new AdminRolePolicyError(
        'last_super_admin_protected',
        HttpStatus.CONFLICT,
        'No se puede cambiar el rol del último SUPER_ADMIN activo.',
        { actorRole, targetRole },
      );
    }
  }

  if (newRole === Role.BAR) {
    const hasValidCommercialBar =
      activeBarForTarget != null &&
      activeBarForTarget.subscriptionStatus != null &&
      activeBarForTarget.subscriptionStatus !== SubscriptionStatus.CANCELED;

    if (!hasValidCommercialBar) {
      throw new AdminRolePolicyError(
        'bar_role_requires_active_establishment',
        HttpStatus.CONFLICT,
        'No se puede asignar el rol BAR a una cuenta sin establecimiento comercial activo y suscripción vigente vinculada.',
        { actorRole, targetRole },
      );
    }
    return;
  }

  if (hasAnyLinkedBar || hasOpenDeletionAssistance) {
    throw new AdminRolePolicyError(
      'bar_commercial_relationship_active',
      HttpStatus.CONFLICT,
      'No se puede cambiar el rol de una cuenta con establecimiento comercial vinculado o solicitud de baja comercial activa.',
      { actorRole, targetRole },
    );
  }
}
