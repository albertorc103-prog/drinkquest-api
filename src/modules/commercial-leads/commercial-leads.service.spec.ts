import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  CommercialLeadNotifyStatus,
  CommercialLeadPlanInterest,
  CommercialLeadStatus,
  Prisma,
} from '@prisma/client';
import { CommercialLeadsService } from './commercial-leads.service';
import { CreateCommercialLeadDto } from './dto/create-commercial-lead.dto';

function validDto(overrides: Partial<CreateCommercialLeadDto> = {}): CreateCommercialLeadDto {
  return {
    establishmentName: 'Bar Neon',
    contactName: 'Carlos Ruiz',
    email: 'Carlos.Ruiz@Example.COM',
    phone: '+52 55 9988 7766',
    cityState: 'Guadalajara, Jalisco',
    planInterest: 'mixologist',
    privacyAccepted: true,
    message: 'Quiero demo',
    ...overrides,
  };
}

type LeadRow = Record<string, unknown>;

function buildPrisma() {
  const byIdem = new Map<string, LeadRow>();
  const byDedupe = new Map<string, LeadRow>();
  const byId = new Map<string, LeadRow>();

  const upsertMaps = (row: LeadRow) => {
    byIdem.set(String(row.idempotencyKey), row);
    byDedupe.set(String(row.dedupeKey), row);
    byId.set(String(row.id), row);
  };

  const commercialLead = {
    findUnique: jest.fn(async ({ where }: { where: Record<string, string> }) => {
      if (where.id) return byId.get(where.id) ?? null;
      if (where.idempotencyKey) return byIdem.get(where.idempotencyKey) ?? null;
      if (where.dedupeKey) return byDedupe.get(where.dedupeKey) ?? null;
      return null;
    }),
    create: jest.fn(async ({ data }: { data: LeadRow }) => {
      const row = {
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
        lastContactedAt: null,
        notifyAttempts: 0,
        notifyLastError: null,
        notifiedAt: null,
      };
      upsertMaps(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const existing = byId.get(where.id);
      if (!existing) throw new Error('missing');
      const next = { ...existing };
      for (const [k, v] of Object.entries(data)) {
        if (v && typeof v === 'object' && 'increment' in (v as object)) {
          next[k] = Number(next[k] ?? 0) + Number((v as { increment: number }).increment);
        } else {
          next[k] = v as unknown;
        }
      }
      upsertMaps(next);
      return next;
    }),
    findMany: jest.fn(async ({ where, skip, take }: any) => {
      let items = [...byId.values()];
      if (where?.status) items = items.filter((i) => i.status === where.status);
      if (where?.planInterest) items = items.filter((i) => i.planInterest === where.planInterest);
      if (where?.OR) {
        const q = String(where.OR[0]?.establishmentName?.contains ?? '').toLowerCase();
        items = items.filter(
          (i) =>
            String(i.establishmentName).toLowerCase().includes(q) ||
            String(i.contactName).toLowerCase().includes(q) ||
            String(i.email).toLowerCase().includes(q),
        );
      }
      return items.slice(skip ?? 0, (skip ?? 0) + (take ?? 20));
    }),
    count: jest.fn(async ({ where }: any) => {
      let items = [...byId.values()];
      if (where?.status) items = items.filter((i) => i.status === where.status);
      return items.length;
    }),
  };

  const prisma: any = {
    commercialLead,
    user: { create: jest.fn() },
    bar: { create: jest.fn() },
    barProfile: { create: jest.fn() },
    subscription: { create: jest.fn() },
    barSubscription: { create: jest.fn() },
    $transaction: jest.fn(async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        $executeRaw: jest.fn(async () => undefined),
        commercialLead: {
          findUnique: commercialLead.findUnique,
          create: commercialLead.create,
        },
      };
      return fn(tx);
    }),
    __maps: { byIdem, byDedupe, byId },
  };
  return prisma;
}

describe('CommercialLeadsService (Fase 4.1)', () => {
  let prisma: ReturnType<typeof buildPrisma>;
  let mail: {
    isMailEnabled: jest.Mock;
    isConfigured: jest.Mock;
    sendOperationalEmail: jest.Mock;
  };
  let config: { get: jest.Mock };
  let service: CommercialLeadsService;

  beforeEach(() => {
    prisma = buildPrisma();
    mail = {
      isMailEnabled: jest.fn(() => false),
      isConfigured: jest.fn(() => false),
      sendOperationalEmail: jest.fn(async () => undefined),
    };
    config = {
      get: jest.fn((key: string) => {
        if (key === 'commercialLeads.notifyTo') return 'drinkquestapp@gmail.com';
        if (key === 'commercialLeads.privacyPolicyVersion') return '2026-11-web';
        return undefined;
      }),
    };
    service = new CommercialLeadsService(prisma as any, mail as any, config as any);
  });

  it('1. solicitud válida → received + persistida NEW', async () => {
    const res = await service.submitPublic(validDto());
    expect(res).toEqual({ received: true });
    expect(prisma.commercialLead.create).toHaveBeenCalled();
    const created = prisma.commercialLead.create.mock.calls[0][0].data;
    expect(created.status).toBe(CommercialLeadStatus.NEW);
    expect(created.email).toBe('carlos.ruiz@example.com');
    expect(created.phone).toBe('+525599887766');
    expect(created.planInterest).toBe(CommercialLeadPlanInterest.MIXOLOGIST);
    expect(created.privacyAccepted).toBe(true);
    expect(Object.keys(res)).toEqual(['received']);
  });

  it('2. datos inválidos (email) → BadRequest', async () => {
    await expect(service.submitPublic(validDto({ email: 'nope' }))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
  });

  it('3. plan inexistente → BadRequest', async () => {
    await expect(
      service.submitPublic(validDto({ planInterest: 'enterprise' })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('4. falta consentimiento → BadRequest', async () => {
    await expect(
      service.submitPublic(validDto({ privacyAccepted: false })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
  });

  it('5. límites de longitud (versión privacidad) → BadRequest', async () => {
    await expect(
      service.submitPublic(validDto({ privacyPolicyVersion: 'v'.repeat(65) })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('6. honeypot → éxito sin persistir', async () => {
    const res = await service.submitPublic(validDto({ website: 'http://spam.bot' }));
    expect(res).toEqual({ received: true });
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
  });

  it('8. duplicados (mismo email+establecimiento el mismo día) → no segundo create', async () => {
    await service.submitPublic(validDto(), 'key-a');
    prisma.commercialLead.create.mockClear();
    const res = await service.submitPublic(
      validDto({ contactName: 'Otro', message: 'otra vez' }),
      'key-b',
    );
    expect(res).toEqual({ received: true });
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
  });

  it('9. misma Idempotency-Key + mismo contenido → replay sin create', async () => {
    await service.submitPublic(validDto(), 'client-key-1');
    prisma.commercialLead.create.mockClear();
    await expect(service.submitPublic(validDto(), 'client-key-1')).resolves.toEqual({
      received: true,
    });
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
  });

  it('9b. misma Idempotency-Key + contenido distinto → 409 genérico (SEC-7A-15)', async () => {
    await service.submitPublic(validDto(), 'client-key-conflict');
    prisma.commercialLead.create.mockClear();
    await expect(
      service.submitPublic(
        validDto({ establishmentName: 'Otro Bar Distinto' }),
        'client-key-conflict',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
  });

  it('10. concurrencia P2002 mismo contenido → received sin correo extra', async () => {
    await service.submitPublic(validDto(), 'race-key');
    prisma.commercialLead.create.mockClear();
    mail.sendOperationalEmail.mockClear();
    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(service.submitPublic(validDto(), 'race-key')).resolves.toEqual({
      received: true,
    });
    expect(mail.sendOperationalEmail).not.toHaveBeenCalled();
  });

  it('11. persistencia: campos clave guardados', async () => {
    await service.submitPublic(
      validDto({
        establishmentType: 'Rooftop',
        socialLinks: 'ig.com/bar',
        privacyPolicyVersion: '2026-11-web',
      }),
    );
    const data = prisma.commercialLead.create.mock.calls[0][0].data;
    expect(data.establishmentType).toBe('Rooftop');
    expect(data.socialLinks).toBe('ig.com/bar');
    expect(data.comments).toBe('Quiero demo');
    expect(data.privacyPolicyVersion).toBe('2026-11-web');
    expect(data.notifyStatus).toBe(CommercialLeadNotifyStatus.PENDING);
  });

  it('12. fallo / mail deshabilitado no impide persistencia', async () => {
    mail.isMailEnabled.mockReturnValue(false);
    const res = await service.submitPublic(validDto(), 'mail-skip');
    expect(res).toEqual({ received: true });
    expect(prisma.commercialLead.create).toHaveBeenCalled();
    expect(mail.sendOperationalEmail).not.toHaveBeenCalled();

    mail.isMailEnabled.mockReturnValue(true);
    mail.isConfigured.mockReturnValue(true);
    mail.sendOperationalEmail.mockRejectedValueOnce(new Error('smtp down'));
    const leadId = [...prisma.__maps.byId.keys()][0];
    await prisma.commercialLead.update({
      where: { id: leadId },
      data: { notifyStatus: CommercialLeadNotifyStatus.PENDING },
    });
    await service.tryNotifyNewLead(leadId);
    const updated = prisma.__maps.byId.get(leadId)!;
    expect(updated.notifyStatus).toBe(CommercialLeadNotifyStatus.FAILED);
  });

  it('15. actualización de estado admin + lastContactedAt', async () => {
    await service.submitPublic(validDto(), 'upd-1');
    const id = [...prisma.__maps.byId.keys()][0];
    const updated = await service.updateAdmin(id, {
      status: CommercialLeadStatus.CONTACTED,
    });
    expect(updated.status).toBe(CommercialLeadStatus.CONTACTED);
    expect(updated.lastContactedAt).toBeInstanceOf(Date);
  });

  it('16. filtros y paginación admin', async () => {
    await service.submitPublic(validDto({ planInterest: 'explorer' }), 'list-1');
    await service.submitPublic(
      validDto({
        establishmentName: 'Otro Local',
        email: 'otro@ejemplo.com',
        planInterest: 'legend',
      }),
      'list-2',
    );
    const page = await service.listAdmin({
      status: CommercialLeadStatus.NEW,
      planInterest: CommercialLeadPlanInterest.LEGEND,
      page: 1,
      limit: 10,
    });
    expect(page.total).toBeGreaterThanOrEqual(1);
    expect(page.page).toBe(1);
    expect(page.limit).toBe(10);
    expect(page.items.every((i) => i.planInterest === CommercialLeadPlanInterest.LEGEND)).toBe(
      true,
    );

    const search = await service.listAdmin({ q: 'Neon', page: 1, limit: 5 });
    expect(search.items.length).toBeGreaterThanOrEqual(1);
  });

  it('getAdmin 404', async () => {
    await expect(
      service.getAdmin('00000000-0000-4000-8000-000000000099'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('17. no crea usuarios, bars ni suscripciones', async () => {
    await service.submitPublic(validDto(), 'no-auto');
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(prisma.bar.create).not.toHaveBeenCalled();
    expect(prisma.barProfile.create).not.toHaveBeenCalled();
    expect(prisma.subscription.create).not.toHaveBeenCalled();
    expect(prisma.barSubscription.create).not.toHaveBeenCalled();
  });
});
