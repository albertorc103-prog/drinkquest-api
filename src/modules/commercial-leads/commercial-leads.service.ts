import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CommercialLead,
  CommercialLeadNotifyStatus,
  CommercialLeadStatus,
  Prisma,
} from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { MailService } from '../notifications/mail.service';
import {
  COMMERCIAL_LEAD_LIMITS,
  DEFAULT_COMMERCIAL_NOTIFY_TO,
  DEFAULT_PRIVACY_POLICY_VERSION,
} from './commercial-lead.constants';
import {
  advisoryLockKey,
  buildCommercialLeadFingerprint,
  buildContentIdempotencyKey,
  buildDedupeKey,
  fingerprintFromStoredLead,
  mapPlanInterest,
  normalizeEmail,
  normalizePhone,
} from './commercial-lead.normalize';
import { AdminListCommercialLeadsQueryDto } from './dto/admin-commercial-lead.dto';
import { CreateCommercialLeadDto } from './dto/create-commercial-lead.dto';

export type PublicCommercialLeadResult = { received: true };

const IDEMPOTENCY_CONFLICT_MESSAGE = 'Conflicto de idempotencia.';

@Injectable()
export class CommercialLeadsService {
  private readonly logger = new Logger(CommercialLeadsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Alta pública. Nunca crea BAR/suscripción.
   * Respuesta pública uniforme (sin IDs ni PII).
   * SEC-7A-15: Idempotency-Key ligada a fingerprint de contenido normalizado.
   */
  async submitPublic(
    dto: CreateCommercialLeadDto,
    idempotencyHeader?: string | null,
  ): Promise<PublicCommercialLeadResult> {
    // Honeypot: éxito silencioso sin persistir.
    if (dto.website?.trim()) {
      this.logger.warn(
        JSON.stringify({ event: 'commercial_lead_honeypot_triggered' }),
      );
      return { received: true };
    }

    if (dto.privacyAccepted !== true) {
      throw new BadRequestException('Debes aceptar el aviso de privacidad.');
    }

    const email = normalizeEmail(dto.email);
    const phone = normalizePhone(dto.phone);
    const establishmentName = dto.establishmentName.trim();
    const contactName = dto.contactName.trim();
    const cityState = dto.cityState.trim();
    const planInterest = mapPlanInterest(dto.planInterest);
    const comments = dto.message?.trim() || null;
    const establishmentType = dto.establishmentType?.trim() || null;
    const socialLinks = dto.socialLinks?.trim() || null;
    const privacyPolicyVersion =
      dto.privacyPolicyVersion?.trim() ||
      this.config.get<string>('commercialLeads.privacyPolicyVersion') ||
      process.env.COMMERCIAL_LEADS_PRIVACY_VERSION?.trim() ||
      DEFAULT_PRIVACY_POLICY_VERSION;

    if (privacyPolicyVersion.length > COMMERCIAL_LEAD_LIMITS.privacyPolicyVersion) {
      throw new BadRequestException('Versión de aviso de privacidad inválida.');
    }

    const headerKey = idempotencyHeader?.trim();
    if (headerKey && headerKey.length > COMMERCIAL_LEAD_LIMITS.idempotencyKey) {
      throw new BadRequestException('Idempotency-Key demasiado largo.');
    }

    const idempotencyKey =
      headerKey && headerKey.length > 0
        ? headerKey
        : buildContentIdempotencyKey({
            email,
            establishmentName,
            contactName,
            phone,
            planInterest: dto.planInterest,
            cityState,
          });

    const requestFingerprint = buildCommercialLeadFingerprint({
      email,
      establishmentName,
      contactName,
      phone,
      cityState,
      planInterest,
      establishmentType,
      socialLinks,
      comments,
    });

    const dedupeKey = buildDedupeKey(email, establishmentName);
    const idemLock = advisoryLockKey(`idem:${idempotencyKey}`);
    const dedupeLock = advisoryLockKey(`dedupe:${dedupeKey}`);
    const lockA = Math.min(idemLock, dedupeLock);
    const lockB = Math.max(idemLock, dedupeLock);
    const now = new Date();

    let createdNew = false;
    let leadId: string | null = null;
    let branch: 'created' | 'idempotent_replay' | 'deduped' = 'created';

    try {
      const lead = await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockA})`;
          if (lockB !== lockA) {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockB})`;
          }

          const byIdem = await tx.commercialLead.findUnique({
            where: { idempotencyKey },
          });
          if (byIdem) {
            this.assertIdempotencyFingerprint(byIdem, requestFingerprint, idempotencyKey);
            branch = 'idempotent_replay';
            return byIdem;
          }

          const byDedupe = await tx.commercialLead.findUnique({
            where: { dedupeKey },
          });
          if (byDedupe) {
            branch = 'deduped';
            return byDedupe;
          }

          const created = await tx.commercialLead.create({
            data: {
              id: randomUUID(),
              establishmentName,
              contactName,
              email,
              phone,
              cityState,
              planInterest,
              establishmentType,
              socialLinks,
              comments,
              privacyAccepted: true,
              privacyPolicyVersion,
              privacyAcceptedAt: now,
              status: CommercialLeadStatus.NEW,
              notifyStatus: CommercialLeadNotifyStatus.PENDING,
              idempotencyKey,
              dedupeKey,
            },
          });
          createdNew = true;
          branch = 'created';
          return created;
        },
        { timeout: 15_000 },
      );
      leadId = lead.id;
    } catch (err) {
      if (err instanceof ConflictException) throw err;
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return this.resolveUniqueRace(idempotencyKey, dedupeKey, requestFingerprint);
      }
      throw err;
    }

    this.logger.log(
      JSON.stringify({
        event: 'commercial_lead_submit',
        branch,
        idempotencyKeyHash: this.hashOpaque(idempotencyKey),
        fingerprintHash: requestFingerprint.slice(0, 12),
        leadIdHash: leadId ? this.hashId(leadId) : undefined,
      }),
    );

    if (createdNew && leadId) {
      await this.tryNotifyNewLead(leadId);
    }

    return { received: true };
  }

  async listAdmin(query: AdminListCommercialLeadsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const where: Prisma.CommercialLeadWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.planInterest) where.planInterest = query.planInterest;
    const q = query.q?.trim();
    if (q) {
      where.OR = [
        { establishmentName: { contains: q, mode: 'insensitive' } },
        { contactName: { contains: q, mode: 'insensitive' } },
        { email: { contains: q.toLowerCase(), mode: 'insensitive' } },
        { phone: { contains: q } },
      ];
    }

    const [items, total] = await Promise.all([
      this.prisma.commercialLead.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.commercialLead.count({ where }),
    ]);

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async getAdmin(id: string): Promise<CommercialLead> {
    const lead = await this.prisma.commercialLead.findUnique({ where: { id } });
    if (!lead) throw new NotFoundException('Solicitud no encontrada');
    return lead;
  }

  async updateAdmin(
    id: string,
    patch: { status?: CommercialLeadStatus; touchLastContacted?: boolean },
  ): Promise<CommercialLead> {
    const existing = await this.getAdmin(id);
    if (!patch.status && !patch.touchLastContacted) {
      throw new BadRequestException('No hay cambios que aplicar.');
    }

    const data: Prisma.CommercialLeadUpdateInput = {};
    if (patch.status) data.status = patch.status;
    const shouldTouch =
      patch.touchLastContacted === true ||
      (patch.status != null &&
        patch.status !== CommercialLeadStatus.NEW &&
        patch.status !== existing.status);
    if (shouldTouch) data.lastContactedAt = new Date();

    return this.prisma.commercialLead.update({ where: { id }, data });
  }

  /** Expuesto para pruebas / reintento admin futuro. No envía correo real en tests. */
  async tryNotifyNewLead(leadId: string): Promise<void> {
    const lead = await this.prisma.commercialLead.findUnique({ where: { id: leadId } });
    if (!lead) return;
    if (
      lead.notifyStatus === CommercialLeadNotifyStatus.SENT ||
      lead.notifyStatus === CommercialLeadNotifyStatus.SKIPPED
    ) {
      return;
    }

    const to =
      this.config.get<string>('commercialLeads.notifyTo') ||
      process.env.COMMERCIAL_LEADS_NOTIFY_TO?.trim() ||
      DEFAULT_COMMERCIAL_NOTIFY_TO;

    if (!this.mail.isMailEnabled() || !this.mail.isConfigured()) {
      await this.prisma.commercialLead.update({
        where: { id: leadId },
        data: {
          notifyStatus: CommercialLeadNotifyStatus.SKIPPED,
          notifyAttempts: { increment: 1 },
          notifyLastError: 'mail_disabled_or_unconfigured',
        },
      });
      this.logger.log(
        JSON.stringify({
          event: 'commercial_lead_notify_skipped',
          leadIdHash: this.hashId(leadId),
          reason: 'mail_disabled_or_unconfigured',
        }),
      );
      return;
    }

    const subject = `[DrinkQuest] Nueva solicitud comercial — ${lead.planInterest}`;
    const text = [
      'Nueva solicitud comercial (sin alta automática de cuenta).',
      '',
      `Establecimiento: ${lead.establishmentName}`,
      `Contacto: ${lead.contactName}`,
      `Email: ${lead.email}`,
      `Teléfono: ${lead.phone}`,
      `Ciudad/Estado: ${lead.cityState}`,
      `Plan: ${lead.planInterest}`,
      lead.establishmentType ? `Tipo: ${lead.establishmentType}` : null,
      lead.socialLinks ? `Redes: ${lead.socialLinks}` : null,
      lead.comments ? `Mensaje: ${lead.comments}` : null,
      `Privacidad: ${lead.privacyPolicyVersion} @ ${lead.privacyAcceptedAt.toISOString()}`,
      `Lead ID: ${lead.id}`,
      '',
      'Revisar en panel admin. No se creó usuario BAR ni suscripción.',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await this.mail.sendOperationalEmail(to, subject, text);
      await this.prisma.commercialLead.update({
        where: { id: leadId },
        data: {
          notifyStatus: CommercialLeadNotifyStatus.SENT,
          notifyAttempts: { increment: 1 },
          notifiedAt: new Date(),
          notifyLastError: null,
        },
      });
      this.logger.log(
        JSON.stringify({
          event: 'commercial_lead_notify_sent',
          leadIdHash: this.hashId(leadId),
        }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown';
      await this.prisma.commercialLead.update({
        where: { id: leadId },
        data: {
          notifyStatus: CommercialLeadNotifyStatus.FAILED,
          notifyAttempts: { increment: 1 },
          notifyLastError: message.slice(0, 500),
        },
      });
      this.logger.warn(
        JSON.stringify({
          event: 'commercial_lead_notify_failed',
          leadIdHash: this.hashId(leadId),
          error: message.slice(0, 200),
        }),
      );
    }
  }

  /**
   * Carrera P2002: relee por clave y aplica la misma política de fingerprint.
   * Sin exponer datos de la solicitud original.
   */
  private async resolveUniqueRace(
    idempotencyKey: string,
    dedupeKey: string,
    requestFingerprint: string,
  ): Promise<PublicCommercialLeadResult> {
    const byIdem = await this.prisma.commercialLead.findUnique({
      where: { idempotencyKey },
    });
    if (byIdem) {
      this.assertIdempotencyFingerprint(byIdem, requestFingerprint, idempotencyKey);
      this.logger.log(
        JSON.stringify({
          event: 'commercial_lead_submit',
          branch: 'idempotent_replay_race',
          idempotencyKeyHash: this.hashOpaque(idempotencyKey),
          fingerprintHash: requestFingerprint.slice(0, 12),
        }),
      );
      return { received: true };
    }

    const byDedupe = await this.prisma.commercialLead.findUnique({
      where: { dedupeKey },
    });
    if (byDedupe) {
      this.logger.log(
        JSON.stringify({
          event: 'commercial_lead_submit',
          branch: 'deduped_race',
          idempotencyKeyHash: this.hashOpaque(idempotencyKey),
        }),
      );
      return { received: true };
    }

    // Carrera irresoluble rara: no duplicar correo; respuesta uniforme.
    this.logger.warn(
      JSON.stringify({
        event: 'commercial_lead_submit',
        branch: 'unique_race_unresolved',
        idempotencyKeyHash: this.hashOpaque(idempotencyKey),
      }),
    );
    return { received: true };
  }

  private assertIdempotencyFingerprint(
    existing: {
      email: string;
      establishmentName: string;
      contactName: string;
      phone: string;
      cityState: string;
      planInterest: string;
      establishmentType?: string | null;
      socialLinks?: string | null;
      comments?: string | null;
    },
    requestFingerprint: string,
    idempotencyKey: string,
  ): void {
    const storedFp = fingerprintFromStoredLead(existing);
    if (storedFp === requestFingerprint) return;

    this.logger.warn(
      JSON.stringify({
        event: 'commercial_lead_idempotency_conflict',
        idempotencyKeyHash: this.hashOpaque(idempotencyKey),
        fingerprintHash: requestFingerprint.slice(0, 12),
      }),
    );
    throw new ConflictException(IDEMPOTENCY_CONFLICT_MESSAGE);
  }

  private hashId(id: string): string {
    return createHash('sha256').update(id).digest('hex').slice(0, 12);
  }

  private hashOpaque(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 12);
  }
}
