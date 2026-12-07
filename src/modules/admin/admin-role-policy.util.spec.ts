import { HttpStatus } from '@nestjs/common';
import { Role, SubscriptionStatus } from '@prisma/client';
import { createHash } from 'crypto';
import * as authContextUtil from '../auth/permissions/auth-context.util';
import {
  AdminRolePolicyError,
  ROLE_GOVERNANCE_ADVISORY_LOCK_KEY,
  VALID_ROLES,
  assertRoleHierarchyPolicy,
  assertRoleTransitionInvariants,
  auditEntityFingerprint,
  toAdminUserRoleResponse,
  userAccountAdvisoryLockKey,
} from './admin-role-policy.util';

describe('admin-role-policy.util (Matriz jerárquica e invariantes SEC-7A-02)', () => {
  const ACTOR_ID = '00000000-0000-4000-8000-000000000001';
  const TARGET_ID = '00000000-0000-4000-8000-000000000002';
  const OTHER_SA_ID = '00000000-0000-4000-8000-000000000003';

  describe('Actor no administrativo (USER y BAR)', () => {
    it.each([Role.USER, Role.BAR])(
      'rechaza actor %s para cualquier combinación de roles',
      (actorRole) => {
        for (const targetRole of VALID_ROLES) {
          for (const newRole of VALID_ROLES) {
            expect(() =>
              assertRoleHierarchyPolicy({
                actorId: ACTOR_ID,
                actorRole,
                targetId: TARGET_ID,
                targetRole,
                newRole,
              }),
            ).toThrow(
              expect.objectContaining<Partial<AdminRolePolicyError>>({
                reason: 'invalid_actor',
                httpStatus: HttpStatus.FORBIDDEN,
              }),
            );
          }
        }
      },
    );
  });

  describe('Prohibición de autoescalamiento y cambios propios', () => {
    it.each([Role.ADMIN, Role.SUPER_ADMIN])(
      'impide a %s modificar su propio rol hacia cualquier destino (incluido idempotente)',
      (actorRole) => {
        for (const newRole of VALID_ROLES) {
          expect(() =>
            assertRoleHierarchyPolicy({
              actorId: ACTOR_ID,
              actorRole,
              targetId: ACTOR_ID,
              targetRole: actorRole,
              newRole,
            }),
          ).toThrow(
            expect.objectContaining<Partial<AdminRolePolicyError>>({
              reason: 'self_role_change_forbidden',
              httpStatus: HttpStatus.FORBIDDEN,
            }),
          );
        }
      },
    );
  });

  describe('Matriz para actor ADMIN (sobre terceros)', () => {
    it.each([Role.ADMIN, Role.SUPER_ADMIN])(
      'ADMIN no puede modificar cuentas de privilegio igual o superior (%s)',
      (targetRole) => {
        for (const newRole of VALID_ROLES) {
          expect(() =>
            assertRoleHierarchyPolicy({
              actorId: ACTOR_ID,
              actorRole: Role.ADMIN,
              targetId: TARGET_ID,
              targetRole,
              newRole,
            }),
          ).toThrow(
            expect.objectContaining<Partial<AdminRolePolicyError>>({
              reason: 'insufficient_actor_privilege_for_target',
              httpStatus: HttpStatus.FORBIDDEN,
            }),
          );
        }
      },
    );

    it.each([Role.USER, Role.BAR])(
      'ADMIN no puede asignar SUPER_ADMIN ni ADMIN a una cuenta %s',
      (targetRole) => {
        for (const newRole of [Role.ADMIN, Role.SUPER_ADMIN]) {
          expect(() =>
            assertRoleHierarchyPolicy({
              actorId: ACTOR_ID,
              actorRole: Role.ADMIN,
              targetId: TARGET_ID,
              targetRole,
              newRole,
            }),
          ).toThrow(
            expect.objectContaining<Partial<AdminRolePolicyError>>({
              reason: 'insufficient_actor_privilege_for_role',
              httpStatus: HttpStatus.FORBIDDEN,
            }),
          );
        }
      },
    );

    it.each([
      [Role.USER, Role.USER],
      [Role.USER, Role.BAR],
      [Role.BAR, Role.USER],
      [Role.BAR, Role.BAR],
    ])('ADMIN pasa jerarquía para transición no administrativa %s -> %s', (targetRole, newRole) => {
      expect(() =>
        assertRoleHierarchyPolicy({
          actorId: ACTOR_ID,
          actorRole: Role.ADMIN,
          targetId: TARGET_ID,
          targetRole,
          newRole,
        }),
      ).not.toThrow();
    });
  });

  describe('Matriz para actor SUPER_ADMIN (sobre terceros)', () => {
    it('SUPER_ADMIN pasa control jerárquico para las 16 combinaciones sobre terceros', () => {
      for (const targetRole of VALID_ROLES) {
        for (const newRole of VALID_ROLES) {
          expect(() =>
            assertRoleHierarchyPolicy({
              actorId: ACTOR_ID,
              actorRole: Role.SUPER_ADMIN,
              targetId: TARGET_ID,
              targetRole,
              newRole,
            }),
          ).not.toThrow();
        }
      }
    });
  });

  describe('Invariantes de transición (último SUPER_ADMIN y relaciones comerciales BAR)', () => {
    it('protege al último SUPER_ADMIN activo frente a degradación', () => {
      expect(() =>
        assertRoleTransitionInvariants({
          actorRole: Role.SUPER_ADMIN,
          targetId: TARGET_ID,
          targetRole: Role.SUPER_ADMIN,
          newRole: Role.ADMIN,
          activeSuperAdminIds: [TARGET_ID],
          activeBarForTarget: null,
          hasAnyLinkedBar: false,
          hasOpenDeletionAssistance: false,
        }),
      ).toThrow(
        expect.objectContaining<Partial<AdminRolePolicyError>>({
          reason: 'last_super_admin_protected',
          httpStatus: HttpStatus.CONFLICT,
        }),
      );
    });

    it('permite degradar SUPER_ADMIN cuando permanece al menos otro SUPER_ADMIN activo', () => {
      expect(() =>
        assertRoleTransitionInvariants({
          actorRole: Role.SUPER_ADMIN,
          targetId: TARGET_ID,
          targetRole: Role.SUPER_ADMIN,
          newRole: Role.ADMIN,
          activeSuperAdminIds: [TARGET_ID, OTHER_SA_ID],
          activeBarForTarget: null,
          hasAnyLinkedBar: false,
          hasOpenDeletionAssistance: false,
        }),
      ).not.toThrow();
    });

    it('rechaza convertir USER -> BAR sin establecimiento activo o con suscripción CANCELED', () => {
      expect(() =>
        assertRoleTransitionInvariants({
          actorRole: Role.SUPER_ADMIN,
          targetId: TARGET_ID,
          targetRole: Role.USER,
          newRole: Role.BAR,
          activeSuperAdminIds: [],
          activeBarForTarget: null,
          hasAnyLinkedBar: false,
          hasOpenDeletionAssistance: false,
        }),
      ).toThrow(
        expect.objectContaining<Partial<AdminRolePolicyError>>({
          reason: 'bar_role_requires_active_establishment',
          httpStatus: HttpStatus.CONFLICT,
        }),
      );

      expect(() =>
        assertRoleTransitionInvariants({
          actorRole: Role.SUPER_ADMIN,
          targetId: TARGET_ID,
          targetRole: Role.USER,
          newRole: Role.BAR,
          activeSuperAdminIds: [],
          activeBarForTarget: { id: 'bar-1', subscriptionStatus: SubscriptionStatus.CANCELED },
          hasAnyLinkedBar: true,
          hasOpenDeletionAssistance: false,
        }),
      ).toThrow(
        expect.objectContaining<Partial<AdminRolePolicyError>>({
          reason: 'bar_role_requires_active_establishment',
          httpStatus: HttpStatus.CONFLICT,
        }),
      );
    });

    it('permite convertir USER -> BAR solo cuando posee local activo y suscripción vigente', () => {
      expect(() =>
        assertRoleTransitionInvariants({
          actorRole: Role.SUPER_ADMIN,
          targetId: TARGET_ID,
          targetRole: Role.USER,
          newRole: Role.BAR,
          activeSuperAdminIds: [],
          activeBarForTarget: { id: 'bar-1', subscriptionStatus: SubscriptionStatus.ACTIVE },
          hasAnyLinkedBar: true,
          hasOpenDeletionAssistance: false,
        }),
      ).not.toThrow();
    });

    it('rechaza convertir BAR -> USER/ADMIN/SUPER_ADMIN si tiene Bar vinculado o baja asistida abierta', () => {
      for (const newRole of [Role.USER, Role.ADMIN, Role.SUPER_ADMIN]) {
        expect(() =>
          assertRoleTransitionInvariants({
            actorRole: Role.SUPER_ADMIN,
            targetId: TARGET_ID,
            targetRole: Role.BAR,
            newRole,
            activeSuperAdminIds: [],
            activeBarForTarget: null,
            hasAnyLinkedBar: true,
            hasOpenDeletionAssistance: false,
          }),
        ).toThrow(
          expect.objectContaining<Partial<AdminRolePolicyError>>({
            reason: 'bar_commercial_relationship_active',
            httpStatus: HttpStatus.CONFLICT,
          }),
        );

        expect(() =>
          assertRoleTransitionInvariants({
            actorRole: Role.SUPER_ADMIN,
            targetId: TARGET_ID,
            targetRole: Role.BAR,
            newRole,
            activeSuperAdminIds: [],
            activeBarForTarget: null,
            hasAnyLinkedBar: false,
            hasOpenDeletionAssistance: true,
          }),
        ).toThrow(
          expect.objectContaining<Partial<AdminRolePolicyError>>({
            reason: 'bar_commercial_relationship_active',
            httpStatus: HttpStatus.CONFLICT,
          }),
        );
      }
    });
  });

  describe('Huellas de auditoría y locks deterministas', () => {
    it('auditEntityFingerprint produce hash de 12 hex sin revelar el UUID original', () => {
      const fp = auditEntityFingerprint(ACTOR_ID);
      expect(fp).toMatch(/^[0-9a-f]{12}$/);
      expect(fp).not.toContain('00000000');
      expect(auditEntityFingerprint('')).toBe('invalid');
    });

    it('genera claves int32 válidas para pg_advisory_xact_lock idénticas a AccountDeletionService', () => {
      expect(Number.isInteger(ROLE_GOVERNANCE_ADVISORY_LOCK_KEY)).toBe(true);
      const userLock = userAccountAdvisoryLockKey(TARGET_ID);
      expect(Number.isInteger(userLock)).toBe(true);
      expect(userLock).toBe(userAccountAdvisoryLockKey(TARGET_ID));
      const expectedAccountDeleteLock =
        Number.parseInt(
          createHash('sha256').update(`account-delete:${TARGET_ID}`).digest('hex').slice(0, 8),
          16,
        ) | 0;
      expect(userLock).toBe(expectedAccountDeleteLock);
    });

    it('exige explícitamente permiso efectivo MANAGE_USERS además del rol administrativo', () => {
      const spy = jest.spyOn(authContextUtil, 'hasPermission').mockReturnValueOnce(false);
      expect(() =>
        assertRoleHierarchyPolicy({
          actorId: ACTOR_ID,
          actorRole: Role.ADMIN,
          targetId: TARGET_ID,
          targetRole: Role.USER,
          newRole: Role.USER,
        }),
      ).toThrow(
        expect.objectContaining<Partial<AdminRolePolicyError>>({
          reason: 'invalid_actor',
          httpStatus: HttpStatus.FORBIDDEN,
        }),
      );
      spy.mockRestore();
    });

    it('toAdminUserRoleResponse elimina passwordHash y cualquier propiedad ajena al contrato seguro', () => {
      const now = new Date('2026-12-07T10:00:00.000Z');
      const dirtyRow = {
        id: TARGET_ID,
        email: 'safe@drinkquest.test',
        displayName: 'Safe User',
        role: Role.ADMIN,
        securityVersion: 3,
        createdAt: now,
        updatedAt: now,
        passwordHash: '$2b$10$must_never_be_returned',
        coins: 500,
        questProgress: { q1: 1 },
      };

      const safe = toAdminUserRoleResponse(dirtyRow);
      expect(safe).toEqual({
        id: TARGET_ID,
        email: 'safe@drinkquest.test',
        displayName: 'Safe User',
        role: Role.ADMIN,
        securityVersion: 3,
        createdAt: now,
        updatedAt: now,
      });
      expect(safe).not.toHaveProperty('passwordHash');
      expect(safe).not.toHaveProperty('coins');
      expect(safe).not.toHaveProperty('questProgress');
    });
  });
});
