import { BadRequestException } from '@nestjs/common';
import { CommercialLeadPlanInterest } from '@prisma/client';
import { createHash } from 'crypto';
import {
  COMMERCIAL_LEAD_LIMITS,
  type CommercialLeadPlanInput,
} from './commercial-lead.constants';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i;

export function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!email || email.length > COMMERCIAL_LEAD_LIMITS.email) {
    throw new BadRequestException('Correo electrónico inválido.');
  }
  if (!EMAIL_RE.test(email)) {
    throw new BadRequestException('El formato del correo no es válido.');
  }
  return email;
}

/** Conserva dígitos y un '+' inicial opcional; elimina espacios/guiones. */
export function normalizePhone(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 7 || trimmed.length > COMMERCIAL_LEAD_LIMITS.phone) {
    throw new BadRequestException('Teléfono o WhatsApp inválido.');
  }
  const compact = trimmed.replace(/[^\d+]/g, '');
  const normalized = compact.startsWith('+')
    ? `+${compact.slice(1).replace(/\D/g, '')}`
    : compact.replace(/\D/g, '');
  if (normalized.replace(/\D/g, '').length < 7) {
    throw new BadRequestException('El teléfono parece demasiado corto.');
  }
  if (normalized.length > COMMERCIAL_LEAD_LIMITS.phone) {
    throw new BadRequestException('Teléfono o WhatsApp inválido.');
  }
  return normalized;
}

export function mapPlanInterest(raw: string): CommercialLeadPlanInterest {
  const key = raw.trim().toLowerCase() as CommercialLeadPlanInput;
  switch (key) {
    case 'explorer':
      return CommercialLeadPlanInterest.EXPLORER;
    case 'mixologist':
      return CommercialLeadPlanInterest.MIXOLOGIST;
    case 'legend':
      return CommercialLeadPlanInterest.LEGEND;
    case 'asesoria':
      return CommercialLeadPlanInterest.ADVISORY;
    default:
      throw new BadRequestException('Plan de interés no válido.');
  }
}

export function utcDayBucket(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function buildDedupeKey(email: string, establishmentName: string, now = new Date()): string {
  const material = `${email}|${establishmentName.trim().toLowerCase()}|${utcDayBucket(now)}`;
  return createHash('sha256').update(material).digest('hex');
}

export function buildContentIdempotencyKey(parts: {
  email: string;
  establishmentName: string;
  contactName: string;
  phone: string;
  planInterest: string;
  cityState: string;
}): string {
  const material = [
    parts.email,
    parts.establishmentName.trim().toLowerCase(),
    parts.contactName.trim().toLowerCase(),
    parts.phone,
    parts.planInterest.trim().toLowerCase(),
    parts.cityState.trim().toLowerCase(),
    utcDayBucket(),
  ].join('|');
  return `auto:${createHash('sha256').update(material).digest('hex')}`;
}

/**
 * SEC-7A-15: huella canónica del contenido comercial normalizado.
 * No incluye PII en claro en logs; solo el hex SHA-256.
 * Recomputable desde filas legacy (sin columna fingerprint).
 */
export function buildCommercialLeadFingerprint(parts: {
  email: string;
  establishmentName: string;
  contactName: string;
  phone: string;
  cityState: string;
  planInterest: string;
  establishmentType?: string | null;
  socialLinks?: string | null;
  comments?: string | null;
}): string {
  const material = [
    parts.email.trim().toLowerCase(),
    parts.establishmentName.trim().toLowerCase(),
    parts.contactName.trim().toLowerCase(),
    parts.phone.trim(),
    parts.cityState.trim().toLowerCase(),
    String(parts.planInterest).trim().toLowerCase(),
    (parts.establishmentType ?? '').trim().toLowerCase(),
    (parts.socialLinks ?? '').trim().toLowerCase(),
    (parts.comments ?? '').trim().toLowerCase(),
  ].join('\u001f');
  return createHash('sha256').update(material).digest('hex');
}

/** Fingerprint desde fila persistida (legacy o nueva). */
export function fingerprintFromStoredLead(lead: {
  email: string;
  establishmentName: string;
  contactName: string;
  phone: string;
  cityState: string;
  planInterest: string;
  establishmentType?: string | null;
  socialLinks?: string | null;
  comments?: string | null;
}): string {
  return buildCommercialLeadFingerprint(lead);
}

export function advisoryLockKey(material: string): number {
  const hex = createHash('sha256').update(`commercial-lead:${material}`).digest('hex').slice(0, 8);
  return Number.parseInt(hex, 16) | 0;
}
