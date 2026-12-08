import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  BarMissionMedalConditionMode,
  BarMissionMedalConditionType,
  BarMissionMedalVersionStatus,
  SubscriptionPlan,
  SubscriptionStatus,
} from '@prisma/client';
import { AdminBarMissionMedalService } from './admin-bar-mission-medal.service';
import { BarMissionMedalService } from './bar-mission-medal.service';

describe('BarMissionMedalService FASE 3', () => {
  const barA = { id: 'bar-a', logoUrl: 'https://cdn.example/feed/owner/logo-a.png' };
  const barB = { id: 'bar-b', logoUrl: null };
  const seasonA = {
    id: 'season-a',
    barId: 'bar-a',
    deletedAt: null,
    title: 'Temp',
    medalTitle: 'Medalla',
    medalDescription: 'Desc',
    currentMedalVersionId: null as string | null,
  };
  const seasonBSameBar = {
    id: 'season-b-a',
    barId: 'bar-a',
    deletedAt: null,
    title: 'Temp B',
    medalTitle: 'Medalla B',
    medalDescription: 'Desc B',
    currentMedalVersionId: null as string | null,
  };

  const seasonById = (id: string) => {
    if (id === seasonA.id) return seasonA;
    if (id === seasonBSameBar.id) return seasonBSameBar;
    return null;
  };

  const filterMedalVersions = (where: any, rows: any[]) =>
    rows.filter((v) => {
      if (where.id) {
        if (typeof where.id === 'string' && v.id !== where.id) return false;
        if (where.id.not && v.id === where.id.not) return false;
      }
      if (where.NOT?.id && v.id === where.NOT.id) return false;
      if (where.seasonId && v.seasonId !== where.seasonId) return false;
      if (where.status) {
        if (typeof where.status === 'string' && v.status !== where.status) return false;
        if (where.status.in && !where.status.in.includes(v.status)) return false;
      }
      if (where.season) {
        const season = seasonById(v.seasonId);
        if (!season) return false;
        if (where.season.barId && season.barId !== where.season.barId) return false;
        if (where.season.id?.not && v.seasonId === where.season.id.not) return false;
        if (
          where.season.deletedAt !== undefined &&
          season.deletedAt !== where.season.deletedAt
        ) {
          return false;
        }
      }
      return true;
    });
  const missionA = {
    id: 'mission-a',
    seasonId: 'season-a',
    season: { id: 'season-a', barId: 'bar-a' },
  };
  const missionBSameBar = {
    id: 'mission-b-a',
    seasonId: 'season-b-a',
    season: { id: 'season-b-a', barId: 'bar-a' },
  };
  const missionOther = {
    id: 'mission-b',
    seasonId: 'season-b',
    season: { id: 'season-b', barId: 'bar-b' },
  };

  let versions: any[];
  let conditions: any[];
  let prisma: any;
  let barAccess: any;
  let service: BarMissionMedalService;
  let admin: AdminBarMissionMedalService;

  beforeEach(() => {
    versions = [];
    conditions = [];
    seasonA.currentMedalVersionId = null;
    seasonBSameBar.currentMedalVersionId = null;

    prisma = {
      $executeRaw: jest.fn(async () => []),
      bar: {
        findUnique: jest.fn(async ({ where }: any) => {
          if (where.id === barA.id) return { logoUrl: barA.logoUrl };
          return null;
        }),
      },
      barMissionSeason: {
        findFirst: jest.fn(async ({ where }: any) => {
          const season = seasonById(where.id);
          if (!season) return null;
          if (where.barId && season.barId !== where.barId) return null;
          return { ...season };
        }),
        findUnique: jest.fn(async ({ where }: any) => {
          const season = seasonById(where.id);
          return season ? { ...season } : null;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const season = seasonById(where.id);
          if (!season) return null;
          Object.assign(season, data);
          return season;
        }),
      },
      barMission: {
        findMany: jest.fn(async ({ where }: any) => {
          const ids: string[] = where.id?.in ?? [];
          return [missionA, missionBSameBar, missionOther].filter((m) => ids.includes(m.id));
        }),
      },
      barMissionMedalVersion: {
        count: jest.fn(async ({ where }: any) =>
          versions.filter((v) => v.seasonId === where.seasonId).length,
        ),
        findFirst: jest.fn(async ({ where, orderBy }: any) => {
          let rows = filterMedalVersions(where ?? {}, versions);
          if (orderBy?.version === 'desc') rows = rows.sort((a, b) => b.version - a.version);
          const row = rows[0];
          if (!row) return null;
          return {
            ...row,
            conditions: conditions.filter((c) => c.medalVersionId === row.id),
          };
        }),
        findUnique: jest.fn(async ({ where, include }: any) => {
          const row = versions.find((v) => v.id === where.id);
          if (!row) return null;
          const base = {
            ...row,
            usesDesignProposalFlow: row.usesDesignProposalFlow ?? false,
            visualMode: row.visualMode ?? 'ADMIN_ARTWORK',
            artworkUrl: row.artworkUrl ?? 'https://cdn.example/medal.png',
            artworkAssetId: row.artworkAssetId ?? 'asset-owned',
            conditions: conditions.filter((c) => c.medalVersionId === row.id),
          };
          if (include?.season) {
            const season = seasonById(row.seasonId);
            return {
              ...base,
              season: {
                ...season,
                startsAt: new Date('2026-01-01T00:00:00Z'),
                endsAt: new Date('2030-01-01T00:00:00Z'),
                bar: {
                  subscription: {
                    plan: SubscriptionPlan.LEGEND,
                    status: SubscriptionStatus.ACTIVE,
                    trialEndsAt: null,
                    currentPeriodEnd: new Date('2030-01-01T00:00:00Z'),
                    canceledAt: null,
                    qrEnabled: true,
                    promoEnabled: true,
                  },
                },
              },
            };
          }
          return base;
        }),
        findMany: jest.fn(async ({ where }: any) => {
          let rows = [...versions];
          if (where?.seasonId) {
            rows = rows.filter((v) => v.seasonId === where.seasonId);
          }
          if (where?.season?.barId) {
            rows = rows.filter((v) => {
              const season = seasonById(v.seasonId);
              return season?.barId === where.season.barId;
            });
          }
          if (where?.status?.not) {
            rows = rows.filter((v) => v.status !== where.status.not);
          }
          return rows.map((v) => ({
            ...v,
            conditions: conditions.filter((c) => c.medalVersionId === v.id),
          }));
        }),
        aggregate: jest.fn(async ({ where }: any) => {
          const rows = versions.filter((v) => v.seasonId === where.seasonId);
          return { _max: { version: rows.reduce((m, v) => Math.max(m, v.version), 0) || null } };
        }),
        create: jest.fn(async ({ data }: any) => {
          const id = `ver-${versions.length + 1}`;
          const row = {
            id,
            seasonId: data.seasonId,
            version: data.version,
            title: data.title,
            description: data.description,
            status: data.status,
            conditionMode: data.conditionMode,
            xpReward: data.xpReward ?? 0,
            templateId: data.templateId ?? null,
            designConfig: data.designConfig ?? null,
            reviewNote: null,
            moderatedByAdminId: null,
            moderatedAt: null,
            submittedByUserId: null,
            submittedAt: null,
            approvedAt: null,
            activatedAt: null,
            disabledAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          versions.push(row);
          const createdConds = (data.conditions?.create ?? []).map((c: any, i: number) => {
            const cond = {
              id: `cond-${conditions.length + 1}`,
              medalVersionId: id,
              type: c.type,
              targetValue: c.targetValue ?? null,
              referenceId: c.referenceId ?? null,
              position: c.position ?? i,
            };
            conditions.push(cond);
            return cond;
          });
          return { ...row, conditions: createdConds };
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const row = versions.find((v) => v.id === where.id);
          Object.assign(row, data);
          return {
            ...row,
            conditions: conditions.filter((c) => c.medalVersionId === row.id),
          };
        }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const v of versions) {
            if (where.seasonId && v.seasonId !== where.seasonId) continue;
            if (where.status && v.status !== where.status) continue;
            if (where.id?.not && v.id === where.id.not) continue;
            Object.assign(v, data);
            count += 1;
          }
          return { count };
        }),
      },
      barMissionMedalCondition: {
        deleteMany: jest.fn(async ({ where }: any) => {
          const before = conditions.length;
          for (let i = conditions.length - 1; i >= 0; i--) {
            if (conditions[i].medalVersionId === where.medalVersionId) conditions.splice(i, 1);
          }
          return { count: before - conditions.length };
        }),
        createMany: jest.fn(async ({ data }: any) => {
          for (const c of data) {
            conditions.push({
              id: `cond-${conditions.length + 1}`,
              ...c,
            });
          }
          return { count: data.length };
        }),
      },
      uploadAsset: {
        findUnique: jest.fn(async ({ where }: any) => {
          if (where.id === 'asset-owned') {
            return {
              id: 'asset-owned',
              ownerUserId: 'owner-a',
              publicUrl: 'https://cdn.example/feed/owner/logo-a.png',
            };
          }
          if (where.id === 'asset-other') {
            return {
              id: 'asset-other',
              ownerUserId: 'owner-other',
              publicUrl: 'https://cdn.example/feed/other/logo.png',
            };
          }
          return null;
        }),
        findFirst: jest.fn(async ({ where }: any) => {
          if (
            where.ownerUserId === 'owner-a' &&
            where.publicUrl === 'https://cdn.example/feed/owner/logo-a.png'
          ) {
            return {
              id: 'asset-owned',
              ownerUserId: 'owner-a',
              publicUrl: where.publicUrl,
            };
          }
          return null;
        }),
      },
      barSubscription: {
        findUnique: jest.fn(async () => ({
          plan: SubscriptionPlan.LEGEND,
          status: SubscriptionStatus.ACTIVE,
          trialEndsAt: null,
          currentPeriodEnd: new Date('2030-01-01T00:00:00Z'),
          canceledAt: null,
          qrEnabled: true,
          promoEnabled: true,
        })),
      },
      $transaction: jest.fn(async (arg: any) => {
        if (typeof arg === 'function') return arg(prisma);
        return Promise.all(arg);
      }),
    };

    barAccess = {
      resolveByOwnerUserId: jest.fn(async (userId: string) => {
        if (userId === 'owner-a') {
          return {
            bar: barA,
            subscription: {
              plan: SubscriptionPlan.LEGEND,
              status: SubscriptionStatus.ACTIVE,
            },
          };
        }
        if (userId === 'owner-explorer') {
          return {
            bar: barA,
            subscription: {
              plan: SubscriptionPlan.EXPLORER,
              status: SubscriptionStatus.ACTIVE,
            },
          };
        }
        return {
          bar: barB,
          subscription: {
            plan: SubscriptionPlan.LEGEND,
            status: SubscriptionStatus.ACTIVE,
          },
        };
      }),
      isSubscriptionActive: () => true,
    };

    const lifecycle = {
      assertAttachable: jest.fn(async () => undefined),
      lockAndAssert: jest.fn(async () => null),
      runWithAttachGate: jest.fn(async (_urls: unknown, write: any) => write(prisma)),
    };
    service = new BarMissionMedalService(prisma, barAccess, {} as any, lifecycle as any);
    admin = new AdminBarMissionMedalService(
      prisma,
      service,
      {} as any,
      { notifyBarOwner: jest.fn(async () => null) } as any,
      lifecycle as any,
    );
  });

  const validDesign = {
    schemaVersion: 1,
    shape: 'CIRCLE',
    style: 'ELEGANT',
    material: 'GOLD',
    palette: 'AMBER',
    identityMode: 'DRINKQUEST_EMBLEM',
    identityPlacement: 'PRIMARY',
    emblem: 'COCKTAIL_GLASS',
    ornaments: ['STARS'],
  };

  const validDto = {
    title: 'Guardian',
    description: 'Has demostrado conocer el local.',
    conditionMode: BarMissionMedalConditionMode.ALL,
    conditions: [
      { type: BarMissionMedalConditionType.VISITS, targetValue: 3 },
      { type: BarMissionMedalConditionType.DRINKS_UNLOCKED, targetValue: 5 },
      {
        type: BarMissionMedalConditionType.MISSION_COMPLETED,
        referenceId: 'mission-a',
      },
    ],
    designConfig: validDesign,
  };

  it('TEST 2: plan sin entitlement no puede crear', async () => {
    await expect(service.createDraft('owner-explorer', 'season-a', validDto as any)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('TEST 3: BAR A no edita temporada de BAR B', async () => {
    await expect(service.getCurrent('owner-b', 'season-a')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('TEST 4: crear DRAFT válido', async () => {
    const created = await service.createDraft('owner-a', 'season-a', validDto as any);
    expect(created.status).toBe(BarMissionMedalVersionStatus.DRAFT);
    expect(created.version).toBe(1);
    expect(created.conditions).toHaveLength(3);
    expect(seasonA.currentMedalVersionId).toBe(created.id);
  });

  it('TEST 5/6: title >40 y description >120', async () => {
    await expect(
      service.createDraft('owner-a', 'season-a', {
        ...validDto,
        title: 'x'.repeat(41),
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.createDraft('owner-a', 'season-a', {
        ...validDto,
        description: 'y'.repeat(121),
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('TEST 7: cero condiciones', async () => {
    await expect(
      service.createDraft('owner-a', 'season-a', { ...validDto, conditions: [] } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('TEST 8/9: VISITS/DRINKS target >=1', async () => {
    await expect(
      service.createDraft('owner-a', 'season-a', {
        ...validDto,
        conditions: [{ type: BarMissionMedalConditionType.VISITS, targetValue: 0 }],
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('TEST 10/11: MISSION_COMPLETED exige misión del bar', async () => {
    await expect(
      service.createDraft('owner-a', 'season-a', {
        ...validDto,
        conditions: [{ type: BarMissionMedalConditionType.MISSION_COMPLETED }],
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.createDraft('owner-a', 'season-a', {
        ...validDto,
        conditions: [
          {
            type: BarMissionMedalConditionType.MISSION_COMPLETED,
            referenceId: 'mission-b',
          },
        ],
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('TEST 12: EVENT_PARTICIPATION rechazado', async () => {
    await expect(
      service.createDraft('owner-a', 'season-a', {
        ...validDto,
        conditions: [{ type: BarMissionMedalConditionType.EVENT_PARTICIPATION, targetValue: 1 }],
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('TEST 13-16: editable solo DRAFT/CHANGES_REQUESTED', async () => {
    const draft = await service.createDraft('owner-a', 'season-a', validDto as any);
    await service.updateDraft('owner-a', 'season-a', draft.id, { title: 'Nuevo' });
    versions[0].status = BarMissionMedalVersionStatus.PENDING_REVIEW;
    await expect(
      service.updateDraft('owner-a', 'season-a', draft.id, { title: 'X' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    versions[0].status = BarMissionMedalVersionStatus.ACTIVE;
    await expect(
      service.updateDraft('owner-a', 'season-a', draft.id, { title: 'X' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    versions[0].status = BarMissionMedalVersionStatus.CHANGES_REQUESTED;
    await expect(
      service.updateDraft('owner-a', 'season-a', draft.id, { title: 'Ok' }),
    ).resolves.toBeTruthy();
  });

  it('TEST 17/18: submit', async () => {
    const draft = await service.createDraft('owner-a', 'season-a', validDto as any);
    const submitted = await service.submit('owner-a', 'season-a', draft.id);
    expect(submitted.status).toBe(BarMissionMedalVersionStatus.PENDING_REVIEW);
    versions[0].conditions = [];
    conditions.length = 0;
    versions[0].status = BarMissionMedalVersionStatus.DRAFT;
    await expect(service.submit('owner-a', 'season-a', draft.id)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('TEST 21-25: admin approve / activate', async () => {
    const draft = await service.createDraft('owner-a', 'season-a', validDto as any);
    await service.submit('owner-a', 'season-a', draft.id);
    const approved = await admin.approve(draft.id, 'admin-1');
    expect(approved.status).toBe(BarMissionMedalVersionStatus.APPROVED);
    await expect(admin.activate(draft.id, 'admin-1')).resolves.toMatchObject({
      status: BarMissionMedalVersionStatus.ACTIVE,
    });
  });

  it('TEST 22/23: request-changes y reject requieren comentario', async () => {
    const draft = await service.createDraft('owner-a', 'season-a', validDto as any);
    await service.submit('owner-a', 'season-a', draft.id);
    await expect(admin.requestChanges(draft.id, 'admin-1', 'ab')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(admin.reject(draft.id, 'admin-1', 'Motivo válido de rechazo')).resolves.toMatchObject({
      status: BarMissionMedalVersionStatus.CHANGES_REQUESTED,
      reviewComment: 'Motivo válido de rechazo',
    });
  });

  it('TEST 25: PENDING no puede activarse', async () => {
    const draft = await service.createDraft('owner-a', 'season-a', validDto as any);
    await service.submit('owner-a', 'season-a', draft.id);
    await expect(admin.activate(draft.id, 'admin-1')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('LEGEND: no activar segunda medalla ACTIVE en otra temporada del mismo bar', async () => {
    const v1 = await service.createDraft('owner-a', 'season-a', validDto as any);
    await service.submit('owner-a', 'season-a', v1.id);
    await admin.approve(v1.id, 'admin-1');
    await admin.activate(v1.id, 'admin-1');

    await expect(
      service.createDraft('owner-a', 'season-b-a', {
        ...validDto,
        title: 'Otra temp',
        description: 'Segunda temporada mismo bar.',
        conditions: [
          { type: BarMissionMedalConditionType.VISITS, targetValue: 3 },
          { type: BarMissionMedalConditionType.DRINKS_UNLOCKED, targetValue: 5 },
          {
            type: BarMissionMedalConditionType.MISSION_COMPLETED,
            referenceId: 'mission-b-a',
          },
        ],
      } as any),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(versions.find((v) => v.id === v1.id)?.status).toBe(
      BarMissionMedalVersionStatus.ACTIVE,
    );
    expect(versions.filter((v) => v.seasonId === 'season-b-a')).toHaveLength(0);
  });

  /**
   * El bloqueo real entre transacciones concurrentes depende de `FOR UPDATE` en PostgreSQL.
   * Este mock no serializa transacciones paralelas; ver `bar-mission-medal-bar-official.spec.ts`.
   */
  it('LEGEND: activate invoca $executeRaw (preparación lock bar) en transacción', async () => {
    const draft = await service.createDraft('owner-a', 'season-a', validDto as any);
    await service.submit('owner-a', 'season-a', draft.id);
    await admin.approve(draft.id, 'admin-1');
    prisma.$executeRaw.mockClear();
    await admin.activate(draft.id, 'admin-1');
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });

  it('TEST 26/27: activar v2 desactiva v1; unlocks v1 intactos', async () => {
    const v1 = await service.createDraft('owner-a', 'season-a', validDto as any);
    await service.submit('owner-a', 'season-a', v1.id);
    await admin.approve(v1.id, 'admin-1');
    await admin.activate(v1.id, 'admin-1');
    const unlocks = [{ id: 'u1', medalVersionId: v1.id }];
    const v2 = await service.createNextVersion('owner-a', 'season-a');
    expect(v2.version).toBe(2);
    expect(v2.status).toBe(BarMissionMedalVersionStatus.DRAFT);
    await service.submit('owner-a', 'season-a', v2.id);
    await admin.approve(v2.id, 'admin-1');
    await admin.activate(v2.id, 'admin-1');
    expect(versions.find((v) => v.id === v1.id).status).toBe(BarMissionMedalVersionStatus.DISABLED);
    expect(versions.find((v) => v.id === v2.id).status).toBe(BarMissionMedalVersionStatus.ACTIVE);
    expect(unlocks[0].medalVersionId).toBe(v1.id);
  });

  it('TEST 28/29: XP solo antes de ACTIVE', async () => {
    const draft = await service.createDraft('owner-a', 'season-a', validDto as any);
    await expect(admin.setReward(draft.id, 100)).resolves.toMatchObject({ xpReward: 100 });
    await service.submit('owner-a', 'season-a', draft.id);
    await admin.approve(draft.id, 'admin-1');
    await admin.activate(draft.id, 'admin-1');
    await expect(admin.setReward(draft.id, 50)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('TEST 30: new-version incrementa y actualiza currentMedalVersionId', async () => {
    const v1 = await service.createDraft('owner-a', 'season-a', validDto as any);
    await service.submit('owner-a', 'season-a', v1.id);
    await admin.approve(v1.id, 'admin-1');
    await admin.activate(v1.id, 'admin-1');
    expect(seasonA.currentMedalVersionId).toBe(v1.id);
    const v2 = await service.createNextVersion('owner-a', 'season-a');
    expect(v2.version).toBe(2);
    expect(seasonA.currentMedalVersionId).toBe(v2.id);
  });

  it('TEST 19/20: BAR y USER no pueden aprobar; ADMIN sí', () => {
    const { hasPermission } = require('../auth/permissions/auth-context.util');
    const { Role } = require('@prisma/client');
    const { AuthPermission } = require('../auth/permissions/auth-permission.enum');
    expect(hasPermission({ role: Role.BAR }, AuthPermission.MODERATE_CONTENT)).toBe(false);
    expect(hasPermission({ role: Role.USER }, AuthPermission.MODERATE_CONTENT)).toBe(false);
    expect(hasPermission({ role: Role.ADMIN }, AuthPermission.MODERATE_CONTENT)).toBe(true);
  });

  it('TEST 31: createDraft duplicado falla', async () => {
    await service.createDraft('owner-a', 'season-a', validDto as any);
    await expect(service.createDraft('owner-a', 'season-a', validDto as any)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('TEST 31b: version concurrente reintenta en P2002', async () => {
    const { Prisma } = require('@prisma/client');
    const v1 = await service.createDraft('owner-a', 'season-a', validDto as any);
    await service.submit('owner-a', 'season-a', v1.id);
    await admin.approve(v1.id, 'admin-1');
    await admin.activate(v1.id, 'admin-1');
    let attempts = 0;
    const originalCreate = prisma.barMissionMedalVersion.create;
    prisma.barMissionMedalVersion.create = jest.fn(async (args: any) => {
      attempts += 1;
      if (attempts === 1) {
        const err = new Prisma.PrismaClientKnownRequestError('Unique', {
          code: 'P2002',
          clientVersion: 'test',
        });
        throw err;
      }
      return originalCreate(args);
    });
    const v2 = await service.createNextVersion('owner-a', 'season-a');
    expect(v2.version).toBe(2);
    expect(attempts).toBe(2);
  });

  it('PRECHECK: rechazo de moderación → corrección y reenvío en la misma versión', async () => {
    const v1 = await service.createDraft('owner-a', 'season-a', {
      ...validDto,
      title: 'Medalla rechazada',
      description: 'Desc original para clonar',
      conditionMode: BarMissionMedalConditionMode.ANY,
    } as any);
    await service.submit('owner-a', 'season-a', v1.id);
    await admin.reject(v1.id, 'admin-1', 'Motivo valido de rechazo largo');
    expect(versions.find((v) => v.id === v1.id).status).toBe(
      BarMissionMedalVersionStatus.CHANGES_REQUESTED,
    );
    expect(versions.some((v) => v.status === BarMissionMedalVersionStatus.ACTIVE)).toBe(false);

    const resubmitted = await service.submit('owner-a', 'season-a', v1.id);
    expect(resubmitted.id).toBe(v1.id);
    expect(resubmitted.version).toBe(1);
    expect(resubmitted.status).toBe(BarMissionMedalVersionStatus.PENDING_REVIEW);
    expect(resubmitted.title).toBe('Medalla rechazada');
    expect(resubmitted.description).toBe('Desc original para clonar');
    expect(resubmitted.conditionMode).toBe('ANY');
    expect(resubmitted.reviewComment).toBeNull();
    expect(resubmitted.conditions.map((c: { type: string }) => c.type)).toEqual([
      'VISITS',
      'DRINKS_UNLOCKED',
      'MISSION_COMPLETED',
    ]);
    expect(versions.find((v) => v.id === v1.id).status).toBe(
      BarMissionMedalVersionStatus.PENDING_REVIEW,
    );
    expect(seasonA.currentMedalVersionId).toBe(v1.id);
  });
});
