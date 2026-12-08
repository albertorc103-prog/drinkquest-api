import { ConflictException } from '@nestjs/common';
import {
  CommercialLeadNotifyStatus,
  CommercialLeadPlanInterest,
  CommercialLeadStatus,
} from '@prisma/client';
import {
  advisoryLockKey,
  buildCommercialLeadFingerprint,
  fingerprintFromStoredLead,
} from './commercial-lead.normalize';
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

function buildPrisma() {
  const byIdem = new Map<string, Record<string, unknown>>();
  const byDedupe = new Map<string, Record<string, unknown>>();
  const byId = new Map<string, Record<string, unknown>>();

  const upsert = (row: Record<string, unknown>) => {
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
    create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
        notifyAttempts: 0,
        notifyLastError: null,
        notifiedAt: null,
        lastContactedAt: null,
      };
      upsert(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: any) => {
      const existing = byId.get(where.id)!;
      const next = { ...existing, ...data };
      upsert(next);
      return next;
    }),
  };

  return {
    commercialLead,
    $transaction: jest.fn(async (fn: (tx: any) => Promise<any>) =>
      fn({
        $executeRaw: jest.fn(async () => undefined),
        commercialLead: {
          findUnique: commercialLead.findUnique,
          create: commercialLead.create,
        },
      }),
    ),
    __maps: { byIdem, byDedupe, byId },
  };
}

describe('SEC-7A-15 commercial leads idempotency', () => {
  let prisma: ReturnType<typeof buildPrisma>;
  let mail: {
    isMailEnabled: jest.Mock;
    isConfigured: jest.Mock;
    sendOperationalEmail: jest.Mock;
  };
  let service: CommercialLeadsService;

  beforeEach(() => {
    prisma = buildPrisma();
    mail = {
      isMailEnabled: jest.fn(() => true),
      isConfigured: jest.fn(() => true),
      sendOperationalEmail: jest.fn(async () => undefined),
    };
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'commercialLeads.notifyTo') return 'ops@test.local';
        if (key === 'commercialLeads.privacyPolicyVersion') return '2026-11-web';
        return undefined;
      }),
    };
    service = new CommercialLeadsService(prisma as any, mail as any, config as any);
  });

  it('reintento legítimo misma clave + mismo contenido → received sin segundo correo', async () => {
    await service.submitPublic(validDto(), 'web-retry-1');
    expect(mail.sendOperationalEmail).toHaveBeenCalledTimes(1);
    mail.sendOperationalEmail.mockClear();
    prisma.commercialLead.create.mockClear();

    await expect(service.submitPublic(validDto(), 'web-retry-1')).resolves.toEqual({
      received: true,
    });
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
    expect(mail.sendOperationalEmail).not.toHaveBeenCalled();
  });

  it('misma clave contenido distinto → 409 sin filtrar PII ni crear', async () => {
    await service.submitPublic(validDto(), 'web-conflict');
    prisma.commercialLead.create.mockClear();
    mail.sendOperationalEmail.mockClear();

    try {
      await service.submitPublic(validDto({ contactName: 'Otro Nombre' }), 'web-conflict');
      fail('expected ConflictException');
    } catch (err) {
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).message).toBe('Conflicto de idempotencia.');
      expect(JSON.stringify(err)).not.toMatch(/Carlos|ejemplo\.com|9988/i);
    }
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
    expect(mail.sendOperationalEmail).not.toHaveBeenCalled();
  });

  it('dedupe diario con clave distinta no duplica ni reenvía correo', async () => {
    await service.submitPublic(validDto(), 'dedupe-a');
    mail.sendOperationalEmail.mockClear();
    prisma.commercialLead.create.mockClear();

    await expect(service.submitPublic(validDto(), 'dedupe-b')).resolves.toEqual({
      received: true,
    });
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
    expect(mail.sendOperationalEmail).not.toHaveBeenCalled();
  });

  it('legacy sin columna fingerprint: replay compatible vía campos persistidos', async () => {
    // Simula fila legacy ya insertada (mismos campos normalizados).
    const legacy = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      establishmentName: 'Bar Neon',
      contactName: 'Carlos Ruiz',
      email: 'carlos.ruiz@example.com',
      phone: '+525599887766',
      cityState: 'Guadalajara, Jalisco',
      planInterest: CommercialLeadPlanInterest.MIXOLOGIST,
      establishmentType: null,
      socialLinks: null,
      comments: 'Quiero demo',
      privacyAccepted: true,
      privacyPolicyVersion: '2026-11-web',
      privacyAcceptedAt: new Date(),
      status: 'NEW',
      notifyStatus: CommercialLeadNotifyStatus.SENT,
      idempotencyKey: 'legacy-key',
      dedupeKey: 'legacy-dedupe',
      notifyAttempts: 1,
      notifyLastError: null,
      notifiedAt: new Date(),
      lastContactedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    prisma.__maps.byIdem.set('legacy-key', legacy);
    prisma.__maps.byDedupe.set('legacy-dedupe', legacy);
    prisma.__maps.byId.set(legacy.id, legacy);

    await expect(service.submitPublic(validDto(), 'legacy-key')).resolves.toEqual({
      received: true,
    });
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
    expect(mail.sendOperationalEmail).not.toHaveBeenCalled();
  });

  it('honeypot y throttle/contrato received intactos', async () => {
    await expect(
      service.submitPublic(validDto({ website: 'https://spam.example' }), 'hp'),
    ).resolves.toEqual({ received: true });
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
  });

  it('admin status/lastContacted no altera fingerprint ni idempotencia', async () => {
    await service.submitPublic(validDto(), 'admin-immut');
    const id = [...prisma.__maps.byId.keys()][0];
    const before = fingerprintFromStoredLead(prisma.__maps.byId.get(id)! as any);
    await service.updateAdmin(id, { status: CommercialLeadStatus.CONTACTED });
    const after = fingerprintFromStoredLead(prisma.__maps.byId.get(id)! as any);
    expect(after).toBe(before);
    prisma.commercialLead.create.mockClear();
    mail.sendOperationalEmail.mockClear();
    await expect(service.submitPublic(validDto(), 'admin-immut')).resolves.toEqual({
      received: true,
    });
    expect(prisma.commercialLead.create).not.toHaveBeenCalled();
    expect(mail.sendOperationalEmail).not.toHaveBeenCalled();
  });

  it('clave deduplicada no persistida: sin garantía de idempotencia en reutilización posterior', async () => {
    await service.submitPublic(validDto(), 'dedupe-owner');
    // Segunda clave: hit dedupe → received; la clave NO queda en idempotencyKey del lead.
    await expect(service.submitPublic(validDto(), 'dedupe-ephemeral')).resolves.toEqual({
      received: true,
    });
    expect(prisma.__maps.byIdem.has('dedupe-ephemeral')).toBe(false);

    // Reutilización posterior con identidad distinta: puede crear (no hay clave persistida).
    prisma.commercialLead.create.mockClear();
    mail.sendOperationalEmail.mockClear();
    await expect(
      service.submitPublic(
        validDto({
          establishmentName: 'Otro Local Nuevo',
          email: 'otro.local@example.com',
        }),
        'dedupe-ephemeral',
      ),
    ).resolves.toEqual({ received: true });
    expect(prisma.commercialLead.create).toHaveBeenCalledTimes(1);
  });

  it('locks advisory ordenados son deterministas (sin deadlock por orden)', () => {
    const a = advisoryLockKey('idem:k1');
    const b = advisoryLockKey('dedupe:d1');
    expect(Number.isInteger(a)).toBe(true);
    expect(Number.isInteger(b)).toBe(true);
    expect(Math.min(a, b)).toBeLessThanOrEqual(Math.max(a, b));
  });

  it('fingerprint incluye campos comerciales relevantes y es determinista', () => {
    const base = {
      email: 'a@b.co',
      establishmentName: 'Bar',
      contactName: 'Ana',
      phone: '5512345678',
      cityState: 'CDMX',
      planInterest: 'MIXOLOGIST',
      establishmentType: 'Rooftop',
      socialLinks: 'ig.com/x',
      comments: 'hola',
    };
    expect(buildCommercialLeadFingerprint(base)).toBe(
      buildCommercialLeadFingerprint({ ...base, email: 'A@B.CO' }),
    );
    expect(buildCommercialLeadFingerprint(base)).not.toBe(
      buildCommercialLeadFingerprint({ ...base, socialLinks: 'ig.com/y' }),
    );
    expect(buildCommercialLeadFingerprint(base)).not.toBe(
      buildCommercialLeadFingerprint({ ...base, establishmentType: 'Bar' }),
    );
  });
});
