import { BadRequestException } from '@nestjs/common';
import { CommercialLeadPlanInterest } from '@prisma/client';
import {
  buildCommercialLeadFingerprint,
  buildContentIdempotencyKey,
  buildDedupeKey,
  fingerprintFromStoredLead,
  mapPlanInterest,
  normalizeEmail,
  normalizePhone,
} from './commercial-lead.normalize';
import { COMMERCIAL_LEAD_LIMITS } from './commercial-lead.constants';

describe('commercial-lead.normalize', () => {
  it('normaliza email a minúsculas y trim', () => {
    expect(normalizeEmail('  Foo.Bar@Example.COM ')).toBe('foo.bar@example.com');
  });

  it('rechaza email inválido', () => {
    expect(() => normalizeEmail('not-an-email')).toThrow(BadRequestException);
  });

  it('normaliza teléfono conservando + y dígitos', () => {
    expect(normalizePhone('+52 55 1234 5678')).toBe('+525512345678');
    expect(normalizePhone('55-1234-5678')).toBe('5512345678');
  });

  it('rechaza teléfono corto', () => {
    expect(() => normalizePhone('123')).toThrow(BadRequestException);
  });

  it('mapea planes web a enum Prisma', () => {
    expect(mapPlanInterest('explorer')).toBe(CommercialLeadPlanInterest.EXPLORER);
    expect(mapPlanInterest('mixologist')).toBe(CommercialLeadPlanInterest.MIXOLOGIST);
    expect(mapPlanInterest('legend')).toBe(CommercialLeadPlanInterest.LEGEND);
    expect(mapPlanInterest('asesoria')).toBe(CommercialLeadPlanInterest.ADVISORY);
  });

  it('rechaza plan inexistente', () => {
    expect(() => mapPlanInterest('enterprise')).toThrow(BadRequestException);
  });

  it('dedupeKey e idempotencyKey son estables el mismo día UTC', () => {
    const a = buildDedupeKey('a@b.co', 'Bar X');
    const b = buildDedupeKey('a@b.co', 'Bar X');
    expect(a).toBe(b);
    expect(a).toHaveLength(64);

    const k1 = buildContentIdempotencyKey({
      email: 'a@b.co',
      establishmentName: 'Bar X',
      contactName: 'Ana',
      phone: '5512345678',
      planInterest: 'explorer',
      cityState: 'CDMX',
    });
    const k2 = buildContentIdempotencyKey({
      email: 'a@b.co',
      establishmentName: 'Bar X',
      contactName: 'Ana',
      phone: '5512345678',
      planInterest: 'explorer',
      cityState: 'CDMX',
    });
    expect(k1).toBe(k2);
    expect(k1.startsWith('auto:')).toBe(true);
  });

  it('respeta límite de email', () => {
    const long = `${'a'.repeat(COMMERCIAL_LEAD_LIMITS.email)}@x.co`;
    expect(() => normalizeEmail(long)).toThrow(BadRequestException);
  });

  it('fingerprint es estable bajo normalización y diverge con contenido distinto', () => {
    const a = buildCommercialLeadFingerprint({
      email: 'A@B.CO',
      establishmentName: ' Bar X ',
      contactName: 'Ana',
      phone: '5512345678',
      cityState: 'CDMX',
      planInterest: CommercialLeadPlanInterest.EXPLORER,
      comments: 'Hola',
    });
    const b = buildCommercialLeadFingerprint({
      email: 'a@b.co',
      establishmentName: 'bar x',
      contactName: 'ana',
      phone: '5512345678',
      cityState: 'cdmx',
      planInterest: 'explorer',
      comments: 'hola',
    });
    expect(a).toBe(b);
    expect(a).toHaveLength(64);

    const c = buildCommercialLeadFingerprint({
      email: 'a@b.co',
      establishmentName: 'bar x',
      contactName: 'ana',
      phone: '5512345678',
      cityState: 'cdmx',
      planInterest: 'explorer',
      comments: 'otro mensaje',
    });
    expect(c).not.toBe(a);

    const fromStored = fingerprintFromStoredLead({
      email: 'a@b.co',
      establishmentName: 'bar x',
      contactName: 'ana',
      phone: '5512345678',
      cityState: 'cdmx',
      planInterest: 'EXPLORER',
      comments: 'Hola',
    });
    expect(fromStored).toBe(a);
  });
});
