import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  BarDeletionAssistanceStatus,
  ReportStatus,
  Role,
  SubscriptionPlan,
  SubscriptionStatus,
} from '@prisma/client';
import { AccessRevocationService } from '../../common/auth/access-revocation.service';
import { RealtimeHub } from '../../common/realtime/realtime-hub.service';
import { PrismaService } from '../../database/prisma.service';
import { UsersService } from '../users/users.service';
import {
  AdminRolePolicyError,
  ROLE_GOVERNANCE_ADVISORY_LOCK_KEY,
  assertRoleHierarchyPolicy,
  assertRoleTransitionInvariants,
  auditEntityFingerprint,
  isAdministrativeRole,
  isUuidString,
  isValidRoleValue,
  toAdminUserRoleResponse,
  userAccountAdvisoryLockKey,
} from './admin-role-policy.util';
import { mapAdminBarRow } from './mappers/admin-bar.mapper';

export const ADMIN_USER_ROLE_SELECT = {
  id: true,
  email: true,
  displayName: true,
  role: true,
  securityVersion: true,
  createdAt: true,
  updatedAt: true,
} as const;

const barAdminInclude = {
  owner: { select: { email: true, displayName: true } },
  subscription: {
    select: {
      status: true,
      plan: true,
      trialEndsAt: true,
      currentPeriodEnd: true,
      qrEnabled: true,
      promoEnabled: true,
    },
  },
} as const;

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    @Optional() private readonly realtime?: RealtimeHub,
    @Optional() private readonly accessRevocation?: AccessRevocationService,
  ) {}

  async analytics() {
    const [users, bars, unlocks, reports, activeSubscriptions, subscriptionDistribution] =
      await Promise.all([
        this.prisma.user.count({ where: { deletedAt: null } }),
        this.prisma.bar.count({ where: { deletedAt: null } }),
        this.prisma.userDrinkUnlock.count(),
        this.prisma.report.count({ where: { status: ReportStatus.OPEN } }),
        this.prisma.barSubscription.count({
          where: {
            status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIAL] },
            bar: { deletedAt: null, isActive: true },
          },
        }),
        this.subscriptionDistribution(),
      ]);
    return {
      users,
      bars,
      unlocks,
      openReports: reports,
      activeSubscriptions,
      subscriptionDistribution,
    };
  }

  async growthAnalytics(range: string) {
    const normalized = (range ?? '6m').toLowerCase();
    switch (normalized) {
      case '7d':
        return this.growthDaily(7);
      case '30d':
        return this.growthDaily(30);
      case '12m':
        return this.growthMonthly(12);
      case '6m':
      default:
        return this.growthMonthly(6);
    }
  }

  private activeSubscriptionWhere() {
    return {
      status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIAL] },
      bar: { deletedAt: null, isActive: true },
    };
  }

  private async subscriptionDistribution() {
    const rows = await this.prisma.barSubscription.findMany({
      where: this.activeSubscriptionWhere(),
      select: { plan: true },
    });
    const counts = { explorer: 0, mixologist: 0, legend: 0 };
    for (const row of rows) {
      const bucket = this.normalizePlanBucket(row.plan ?? SubscriptionPlan.EXPLORER);
      counts[bucket] += 1;
    }
    return counts;
  }

  private normalizePlanBucket(plan: SubscriptionPlan): 'explorer' | 'mixologist' | 'legend' {
    switch (plan) {
      case SubscriptionPlan.EXPLORER:
      case SubscriptionPlan.BASIC:
        return 'explorer';
      case SubscriptionPlan.INTERMEDIATE:
      case SubscriptionPlan.PRO:
        return 'mixologist';
      case SubscriptionPlan.LEGEND:
        return 'legend';
      default:
        return 'explorer';
    }
  }

  private async growthMonthly(monthCount: number) {
    const monthLabels = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    const now = new Date();
    const points: { label: string; users: number; bars: number }[] = [];
    for (let i = monthCount - 1; i >= 0; i--) {
      const monthStart = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthEnd = new Date(
        monthStart.getFullYear(),
        monthStart.getMonth() + 1,
        0,
        23,
        59,
        59,
        999,
      );
      const [userCount, barCount] = await Promise.all([
        this.prisma.user.count({
          where: { deletedAt: null, createdAt: { lte: monthEnd } },
        }),
        this.prisma.bar.count({
          where: { deletedAt: null, createdAt: { lte: monthEnd } },
        }),
      ]);
      points.push({
        label: monthLabels[monthStart.getMonth()],
        users: userCount,
        bars: barCount,
      });
    }
    return { range: monthCount === 12 ? '12m' : '6m', points };
  }

  private async growthDaily(dayCount: number) {
    const dayLabels = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const now = new Date();
    const points: { label: string; users: number; bars: number }[] = [];
    for (let i = dayCount - 1; i >= 0; i--) {
      const end = new Date(now);
      end.setDate(end.getDate() - i);
      end.setHours(23, 59, 59, 999);
      const label =
        dayCount <= 7
          ? dayLabels[end.getDay()]
          : `${end.getDate()}/${end.getMonth() + 1}`;
      const [userCount, barCount] = await Promise.all([
        this.prisma.user.count({
          where: { deletedAt: null, createdAt: { lte: end } },
        }),
        this.prisma.bar.count({
          where: { deletedAt: null, createdAt: { lte: end } },
        }),
      ]);
      points.push({ label, users: userCount, bars: barCount });
    }
    return { range: dayCount === 7 ? '7d' : '30d', points };
  }

  async listUsers(page = 1, limit = 50) {
    return this.prisma.user.findMany({
      where: { deletedAt: null },
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: 'desc' },
      select: { id: true, email: true, displayName: true, role: true, createdAt: true },
    });
  }

  async listBars() {
    const bars = await this.prisma.bar.findMany({
      where: { deletedAt: null },
      include: barAdminInclude,
      orderBy: { createdAt: 'desc' },
    });
    return bars.map((bar) => mapAdminBarRow(bar));
  }

  async getBar(id: string) {
    const bar = await this.prisma.bar.findFirst({
      where: { id, deletedAt: null },
      include: barAdminInclude,
    });
    if (!bar) {
      throw new NotFoundException('Local no encontrado');
    }
    return mapAdminBarRow(bar);
  }

  async listReports(status?: ReportStatus) {
    return this.prisma.report.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async resolveReport(
    id: string,
    status: ReportStatus,
    adminNotes?: string,
    adminId?: string,
  ) {
    const updated = await this.prisma.report.update({
      where: { id },
      data: { status, adminNotes },
    });
    this.logger.log(
      JSON.stringify({
        event: 'moderation_resolve_report',
        reportId: id,
        targetType: updated.targetType,
        targetId:
          updated.targetUserId ??
          updated.targetPostId ??
          updated.targetReviewId ??
          updated.targetMessageId ??
          null,
        adminIdHash: adminId ? adminId.slice(0, 8) : undefined,
        action: status,
        timestamp: new Date().toISOString(),
      }),
    );
    return updated;
  }

  async setUserRole(actorUserId: string, userId: string, role: Role) {
    const normalizedActorId = typeof actorUserId === 'string' ? actorUserId.trim() : '';
    const normalizedTargetId = typeof userId === 'string' ? userId.trim() : '';

    try {
      if (!isUuidString(normalizedActorId)) {
        throw new AdminRolePolicyError(
          'invalid_actor',
          HttpStatus.FORBIDDEN,
          'No tienes permisos administrativos para modificar roles.',
        );
      }

      if (!isUuidString(normalizedTargetId)) {
        throw new AdminRolePolicyError(
          'invalid_target_id',
          HttpStatus.BAD_REQUEST,
          'Identificador de usuario inválido.',
        );
      }

      if (!isValidRoleValue(role)) {
        throw new AdminRolePolicyError(
          'invalid_role',
          HttpStatus.BAD_REQUEST,
          'role debe ser uno de: USER, BAR, ADMIN, SUPER_ADMIN',
        );
      }

      const canonicalActorId = normalizedActorId.toLowerCase();
      const canonicalTargetId = normalizedTargetId.toLowerCase();

      if (canonicalActorId === canonicalTargetId) {
        throw new AdminRolePolicyError(
          'self_role_change_forbidden',
          HttpStatus.FORBIDDEN,
          'No se permite modificar el propio rol mediante esta ruta.',
        );
      }

      const outcome = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ROLE_GOVERNANCE_ADVISORY_LOCK_KEY})`;
        const targetLockKey = userAccountAdvisoryLockKey(canonicalTargetId);
        if (targetLockKey !== ROLE_GOVERNANCE_ADVISORY_LOCK_KEY) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${targetLockKey})`;
        }

        const actor = await tx.user.findFirst({
          where: { id: canonicalActorId, deletedAt: null },
          select: { id: true, role: true },
        });
        if (!actor) {
          throw new AdminRolePolicyError(
            'invalid_actor',
            HttpStatus.FORBIDDEN,
            'No tienes permisos administrativos para modificar roles.',
          );
        }

        const target = await tx.user.findFirst({
          where: { id: canonicalTargetId, deletedAt: null },
          select: ADMIN_USER_ROLE_SELECT,
        });
        if (!target) {
          throw new AdminRolePolicyError(
            'target_not_found',
            HttpStatus.NOT_FOUND,
            'Usuario no encontrado',
            { actorRole: actor.role },
          );
        }

        assertRoleHierarchyPolicy({
          actorId: actor.id,
          actorRole: actor.role,
          targetId: target.id,
          targetRole: target.role,
          newRole: role,
        });

        if (target.role === role) {
          return {
            user: target,
            changed: false as const,
            actorRole: actor.role,
            previousRole: target.role,
            revokedRefreshTokens: 0,
          };
        }

        const [activeSuperAdmins, activeBar, linkedBar, openAssistance] = await Promise.all([
          target.role === Role.SUPER_ADMIN
            ? tx.user.findMany({
                where: { role: Role.SUPER_ADMIN, deletedAt: null },
                select: { id: true },
              })
            : Promise.resolve([]),
          role === Role.BAR
            ? tx.bar.findFirst({
                where: { ownerUserId: target.id, deletedAt: null, isActive: true },
                select: {
                  id: true,
                  subscription: { select: { status: true } },
                },
              })
            : Promise.resolve(null),
          role !== Role.BAR
            ? tx.bar.findFirst({
                where: { ownerUserId: target.id },
                select: { id: true },
              })
            : Promise.resolve(null),
          role !== Role.BAR
            ? tx.barDeletionAssistanceRequest.findFirst({
                where: {
                  userId: target.id,
                  status: {
                    in: [
                      BarDeletionAssistanceStatus.OPEN,
                      BarDeletionAssistanceStatus.IN_REVIEW,
                    ],
                  },
                },
                select: { id: true },
              })
            : Promise.resolve(null),
        ]);

        assertRoleTransitionInvariants({
          actorRole: actor.role,
          targetId: target.id,
          targetRole: target.role,
          newRole: role,
          activeSuperAdminIds: activeSuperAdmins.map((u) => u.id),
          activeBarForTarget: activeBar
            ? {
                id: activeBar.id,
                subscriptionStatus: activeBar.subscription?.status ?? null,
              }
            : null,
          hasAnyLinkedBar: linkedBar != null,
          hasOpenDeletionAssistance: openAssistance != null,
        });

        const now = new Date();
        const updatedCount = await tx.user.updateMany({
          where: {
            id: target.id,
            deletedAt: null,
            role: target.role,
            securityVersion: target.securityVersion,
          },
          data: {
            role,
            securityVersion: { increment: 1 },
          },
        });
        if (updatedCount.count !== 1) {
          throw new AdminRolePolicyError(
            'concurrent_modification_conflict',
            HttpStatus.CONFLICT,
            'El estado del usuario cambió concurrentemente. Reintenta la operación.',
            { actorRole: actor.role, targetRole: target.role },
          );
        }

        const revoked = await tx.refreshToken.updateMany({
          where: { userId: target.id, revokedAt: null },
          data: { revokedAt: now },
        });
        // SEC-7A-09 (FCM): cambio de rol revoca sesiones → purgar pushes de la identidad anterior.
        await tx.deviceToken.deleteMany({ where: { userId: target.id } });

        const updatedUser = await tx.user.findFirst({
          where: { id: target.id, deletedAt: null },
          select: ADMIN_USER_ROLE_SELECT,
        });
        if (!updatedUser) {
          throw new AdminRolePolicyError(
            'concurrent_modification_conflict',
            HttpStatus.CONFLICT,
            'El usuario dejó de estar activo durante la actualización.',
            { actorRole: actor.role, targetRole: target.role },
          );
        }

        if (target.role === Role.SUPER_ADMIN) {
          const remainingSuperAdmins = await tx.user.count({
            where: { role: Role.SUPER_ADMIN, deletedAt: null },
          });
          if (remainingSuperAdmins < 1) {
            throw new AdminRolePolicyError(
              'last_super_admin_protected',
              HttpStatus.CONFLICT,
              'No se puede cambiar el rol del último SUPER_ADMIN activo.',
              { actorRole: actor.role, targetRole: target.role },
            );
          }
        }

        return {
          user: updatedUser,
          changed: true as const,
          actorRole: actor.role,
          previousRole: target.role,
          revokedRefreshTokens: revoked.count,
        };
      });

      if (!outcome.changed) {
        this.logger.log(
          JSON.stringify({
            event: 'admin_user_role_unchanged',
            actorIdHash: auditEntityFingerprint(canonicalActorId),
            actorRole: outcome.actorRole,
            targetIdHash: auditEntityFingerprint(outcome.user.id),
            role: outcome.user.role,
            timestamp: new Date().toISOString(),
          }),
        );
        return toAdminUserRoleResponse(outcome.user);
      }

      const revocationOptions = {
        minSecurityVersion: outcome.user.securityVersion,
        reason: 'admin_role_change' as const,
      };

      try {
        this.realtime?.disconnectUser(outcome.user.id, revocationOptions);
      } catch (disconnectErr) {
        this.logger.warn(
          JSON.stringify({
            event: 'admin_role_change_local_disconnect_failed',
            targetIdHash: auditEntityFingerprint(outcome.user.id),
            error: disconnectErr instanceof Error ? disconnectErr.message : 'unknown',
          }),
        );
      }

      if (this.accessRevocation) {
        try {
          await this.accessRevocation.forceDisconnect(outcome.user.id, revocationOptions);
        } catch (distributedErr) {
          this.logger.warn(
            JSON.stringify({
              event: 'admin_role_change_distributed_disconnect_failed',
              targetIdHash: auditEntityFingerprint(outcome.user.id),
              error: distributedErr instanceof Error ? distributedErr.message : 'unknown',
            }),
          );
        }
      }

      this.logger.log(
        JSON.stringify({
          event: 'security_version_increment',
          userIdHash: auditEntityFingerprint(outcome.user.id),
          reason: 'admin_role_change',
          securityVersion: outcome.user.securityVersion,
        }),
      );

      this.logger.log(
        JSON.stringify({
          event: 'admin_user_role_changed',
          actorIdHash: auditEntityFingerprint(canonicalActorId),
          actorRole: outcome.actorRole,
          targetIdHash: auditEntityFingerprint(outcome.user.id),
          previousRole: outcome.previousRole,
          newRole: outcome.user.role,
          securityVersion: outcome.user.securityVersion,
          revokedRefreshTokens: outcome.revokedRefreshTokens,
          timestamp: new Date().toISOString(),
        }),
      );

      return toAdminUserRoleResponse(outcome.user);
    } catch (err) {
      if (err instanceof AdminRolePolicyError) {
        this.logger.warn(
          JSON.stringify({
            event: 'admin_user_role_rejected',
            reason: err.reason,
            actorIdHash: auditEntityFingerprint(normalizedActorId),
            actorRole: err.context.actorRole ?? null,
            targetIdHash: auditEntityFingerprint(normalizedTargetId),
            targetRole: err.context.targetRole ?? null,
            requestedRole: typeof role === 'string' ? role.slice(0, 32) : 'invalid',
            timestamp: new Date().toISOString(),
          }),
        );
        throw err.toHttpException();
      }
      throw err;
    }
  }

  /**
   * Desactivación administrativa (no expuesta por HTTP actualmente).
   * Impide eliminar/desactivar cuentas ADMIN o SUPER_ADMIN (protegiendo siempre al último SUPER_ADMIN)
   * o cuentas con establecimiento comercial vinculado sin pasar por el flujo de gobierno respectivo.
   */
  async softDeleteUser(userId: string, actorUserId?: string) {
    const normalizedTargetId = typeof userId === 'string' ? userId.trim().toLowerCase() : '';
    if (!isUuidString(normalizedTargetId)) {
      throw new BadRequestException('Identificador de usuario inválido.');
    }

    if (actorUserId !== undefined) {
      const normalizedActorId = actorUserId.trim().toLowerCase();
      if (!isUuidString(normalizedActorId) || normalizedActorId === normalizedTargetId) {
        throw new ForbiddenException('Operación administrativa no permitida.');
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ROLE_GOVERNANCE_ADVISORY_LOCK_KEY})`;
      const targetLockKey = userAccountAdvisoryLockKey(normalizedTargetId);
      if (targetLockKey !== ROLE_GOVERNANCE_ADVISORY_LOCK_KEY) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${targetLockKey})`;
      }

      if (actorUserId !== undefined) {
        const actor = await tx.user.findFirst({
          where: { id: actorUserId.trim().toLowerCase(), deletedAt: null },
          select: { id: true, role: true },
        });
        if (!actor || !isAdministrativeRole(actor.role)) {
          throw new ForbiddenException('No tienes permisos administrativos para esta acción.');
        }
      }

      const target = await tx.user.findFirst({
        where: { id: normalizedTargetId, deletedAt: null },
        select: { id: true, role: true },
      });
      if (!target) {
        throw new NotFoundException('Usuario no encontrado');
      }

      if (isAdministrativeRole(target.role)) {
        throw new ForbiddenException(
          'Las cuentas administrativas no pueden desactivarse directamente; un SUPER_ADMIN debe revocar primero su rol administrativo.',
        );
      }

      const linkedBar = await tx.bar.findFirst({
        where: { ownerUserId: target.id },
        select: { id: true },
      });
      if (linkedBar || target.role === Role.BAR) {
        throw new ConflictException(
          'Las cuentas BAR o con establecimiento comercial vinculado requieren cierre comercial explícito.',
        );
      }
    });

    return this.users.adminDeactivateUser(normalizedTargetId);
  }
}
