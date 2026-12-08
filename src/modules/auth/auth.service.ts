import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AccessRevocationService } from '../../common/auth/access-revocation.service';
import {
  canonicalSessionUserId,
  SessionRevocationReason,
  sessionAuditFingerprint,
  userAccountAdvisoryLockKey,
} from '../../common/auth/session-security.util';
import { normalizeIpAddress } from '../../common/http/client-ip.util';
import { sanitizeErrorForLog } from '../../common/logging/log-sanitize.util';
import { RealtimeHub } from '../../common/realtime/realtime-hub.service';
import { PrismaService } from '../../database/prisma.service';
import {
  hashPassword,
  hmacSha256,
  normalizeVerificationCode,
  randomVerificationCode,
  randomToken,
  sha256,
  slugify,
  verifyPassword,
} from '../../common/utils/crypto.util';
import { MailService } from '../notifications/mail.service';
import { BarSubscriptionService } from '../subscriptions/bar-subscription.service';
import { JwtBarClaimsService } from '../subscriptions/jwt-bar-claims.service';
import { RegisterDto } from './dto/register.dto';
import {
  resolveAgeVerifiedAt,
  resolvePublicRegisterRole,
} from './auth-register-age.logic';
import { validateLoginIntent } from './auth-login-intent.util';
import { AuthLoginIntent } from './enums/auth-login-intent.enum';
import { AuthMeResponseDto } from './dto/auth-me-response.dto';
import { toAuthProfileDto } from './mappers/auth-profile.mapper';
import { AuthSessionResponseDto } from './dto/auth-session-response.dto';
import { toAuthUserSummary } from './mappers/auth-user.mapper';
import { enrichJwtAuthClaims } from './permissions/auth-context.util';
import { JwtPayload } from './interfaces/jwt-payload.interface';
import { UsersService } from '../users/users.service';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  /** Mínimo entre reenvíos (evita bloqueo de Brevo y spam). */
  private static readonly RESEND_COOLDOWN_MS = 60_000;
  private static readonly VERIFICATION_CODE_TTL_MS = 15 * 60_000;
  private static readonly MAX_VERIFICATION_ATTEMPTS = 5;
  private static readonly VERIFICATION_CODE_GEN_RETRIES = 8;
  /**
   * Ventana de gracia para refresh concurrente del mismo token.
   * Dentro: 401 sin revocar familia (race).
   * Fuera: reuse sospechoso → revoca familia.
   */
  private static readonly REFRESH_RACE_GRACE_MS = 10_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly subscriptions: BarSubscriptionService,
    private readonly jwtBarClaims: JwtBarClaimsService,
    private readonly users: UsersService,
    private readonly realtime: RealtimeHub,
    @Optional() private readonly accessRevocation?: AccessRevocationService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthSessionResponseDto> {
    const email = dto.email.trim().toLowerCase();
    const exists = await this.prisma.user.findUnique({ where: { email } });
    // Soft-deleted (admin/histórico) no se reactiva; hard-deleted libera el email.
    this.users.assertEmailAvailableForRegistration(exists);

    const role = resolvePublicRegisterRole(dto.role);
    const ageVerifiedAt = resolveAgeVerifiedAt(
      { birthDate: dto.birthDate, adultConfirmed: dto.adultConfirmed },
      role,
    );

    if (role === Role.BAR && !dto.businessName?.trim()) {
      throw new BadRequestException('businessName es obligatorio para cuentas BAR');
    }

    const passwordHash = await hashPassword(dto.password);
    const displayName = dto.displayName.trim();

    const user = await this.prisma.$transaction(async (tx) => {
      // Re-check dentro de la transacción ante carrera eliminación/registro.
      const again = await tx.user.findUnique({ where: { email } });
      this.users.assertEmailAvailableForRegistration(again);

      const created = await tx.user.create({
        data: {
          email,
          passwordHash,
          displayName,
          role,
          ageVerifiedAt,
        },
      });
      if (role === Role.BAR) {
        await this.createBarForOwner(tx, created.id, dto.businessName!);
      }
      return created;
    });

    // Fire-and-forget intencional: el registro no debe esperar SMTP.
    // try/catch interno + .catch externo → sin unhandledRejection.
    void this.queueEmailVerification(user.id, user.email).catch((err) => {
      this.logger.warn(
        JSON.stringify({
          event: 'register_email_queue_rejected',
          error: sanitizeErrorForLog(err).message,
        }),
      );
    });
    return this.issueTokensForUser(user.id, user.email, user.role);
  }

  private async createBarForOwner(
    tx: Prisma.TransactionClient,
    ownerUserId: string,
    businessName: string,
  ) {
    const baseSlug = slugify(businessName);
    let slug = baseSlug;
    let n = 1;
    while (await tx.bar.findUnique({ where: { slug } })) {
      slug = `${baseSlug}-${n++}`;
    }
    const bar = await tx.bar.create({
      data: {
        ownerUserId,
        businessName: businessName.trim(),
        slug,
      },
    });
    await this.subscriptions.createTrialSubscription(bar.id, tx);
  }

  async login(
    email: string,
    password: string,
    intent?: AuthLoginIntent,
  ): Promise<AuthSessionResponseDto> {
    const normalized = email.trim().toLowerCase();
    const user = await this.prisma.user.findFirst({
      where: { email: normalized, deletedAt: null },
    });
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      this.logger.warn(
        JSON.stringify({
          event: 'auth_login_failed',
          // Sin email ni emailHash: el hash no es anonimización irreversible.
        }),
      );
      throw new UnauthorizedException('Credenciales incorrectas');
    }
    // Login unificado (sin intent): rol real del backend, sin selector Android.
    // Con intent (legacy/Swagger): se mantiene la validación existente.
    if (intent != null) {
      const bar =
        intent === AuthLoginIntent.BAR
          ? await this.prisma.bar.findFirst({
              where: { ownerUserId: user.id, deletedAt: null },
              select: { id: true },
            })
          : null;
      this.assertLoginIntent(user.role, bar, intent);
    }
    this.logger.log(
      JSON.stringify({
        event: 'auth_login_success',
        userIdHash: user.id.slice(0, 8),
        role: user.role,
        intent: intent ?? null,
      }),
    );
    return this.issueTokensForUser(user.id, user.email, user.role);
  }

  private assertLoginIntent(
    role: Role,
    bar: { id: string } | null,
    intent: AuthLoginIntent,
  ): void {
    validateLoginIntent(role, intent, bar != null);
  }

  async refresh(refreshToken: string): Promise<AuthSessionResponseDto> {
    const tokenHash = sha256(refreshToken);
    const stored = await this.prisma.refreshToken.findFirst({
      where: { tokenHash },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            role: true,
            deletedAt: true,
            securityVersion: true,
          },
        },
      },
    });

    if (!stored) {
      throw new UnauthorizedException('Refresh token inválido');
    }

    // Token ya rotado/revocado: race concurrente vs reuse sospechoso.
    if (stored.revokedAt) {
      await this.handleRevokedRefreshPresentation(stored);
    }

    if (stored.expiresAt <= new Date() || stored.user.deletedAt) {
      throw new UnauthorizedException('Refresh token inválido');
    }

    if (await this.accessRevocation?.isRevoked(stored.userId)) {
      throw new UnauthorizedException('Sesión revocada');
    }

    let verifiedRefresh: {
      sub?: unknown;
      type?: unknown;
      fid?: unknown;
      sv?: unknown;
    };
    try {
      verifiedRefresh = await this.jwt.verifyAsync(refreshToken, {
        secret: this.config.getOrThrow<string>('auth.refreshSecret'),
        algorithms: ['HS256'],
        ignoreExpiration: false,
      });
    } catch {
      throw new UnauthorizedException('Refresh token inválido');
    }

    if (
      verifiedRefresh?.type !== 'refresh' ||
      typeof verifiedRefresh?.sub !== 'string' ||
      canonicalSessionUserId(verifiedRefresh.sub) !==
        canonicalSessionUserId(stored.userId) ||
      typeof verifiedRefresh?.fid !== 'string' ||
      verifiedRefresh.fid !== stored.familyId ||
      typeof verifiedRefresh?.sv !== 'number' ||
      !Number.isInteger(verifiedRefresh.sv) ||
      verifiedRefresh.sv < 0
    ) {
      // Corte limpio idéntico a JwtStrategy (FASE 5.1): un refresh legacy sin `sv`
      // jamás puede recuperar ni acuñar credenciales tras una revocación o despliegue mixto.
      throw new UnauthorizedException('Refresh token inválido');
    }

    const expectedSecurityVersion = verifiedRefresh.sv;

    // Rotación atómica serializada contra cambios concurrentes de securityVersion / rol / baja.
    const { tokens: session, liveUser } = await this.prisma.$transaction(async (tx) => {
      await this.acquireUserSessionLock(tx, stored.userId);

      const currentUser = await tx.user.findFirst({
        where: { id: stored.user.id, deletedAt: null },
        select: { id: true, email: true, role: true, securityVersion: true },
      });
      if (!currentUser || currentUser.securityVersion !== expectedSecurityVersion) {
        throw new UnauthorizedException('Sesión invalidada');
      }

      const claimed = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (claimed.count === 0) {
        const again = await tx.refreshToken.findFirst({ where: { id: stored.id } });
        if (again?.revokedAt) {
          await this.handleRevokedRefreshPresentation(again);
        }
        throw new UnauthorizedException('Refresh token inválido');
      }

      const payload = await this.buildJwtPayload(
        currentUser.id,
        currentUser.email,
        currentUser.role,
        currentUser.securityVersion,
      );
      const tokens = await this.issueTokens(payload, stored.familyId, tx);
      const successor = await tx.refreshToken.findFirst({
        where: { tokenHash: sha256(tokens.refreshToken) },
        select: { id: true },
      });
      if (successor) {
        await tx.refreshToken.update({
          where: { id: stored.id },
          data: { replacedById: successor.id },
        });
      }

      // Barrera post-emisión antes del COMMIT: si un flujo concurrente alteró
      // securityVersion, rol o estado activo en paralelo (p. ej. mocks sin lock SQL),
      // se aborta y revierte toda la transacción sin dejar sucesores activos.
      const postCheckUser = await tx.user.findFirst({
        where: { id: currentUser.id, deletedAt: null },
        select: { role: true, securityVersion: true },
      });
      if (
        !postCheckUser ||
        postCheckUser.securityVersion !== expectedSecurityVersion ||
        postCheckUser.role !== currentUser.role
      ) {
        throw new UnauthorizedException('Sesión invalidada');
      }

      return { tokens, liveUser: currentUser };
    });

    this.logger.log(
      JSON.stringify({
        event: 'auth_refresh',
        userIdHash: liveUser.id.slice(0, 8),
        role: liveUser.role,
      }),
    );
    return {
      ...session,
      user: toAuthUserSummary({
        id: liveUser.id,
        email: liveUser.email,
        role: liveUser.role,
      }),
    };
  }

  /**
   * Presentación de refresh ya revocado.
   * Race inmediata (ventana corta + replacedById): 401 sin matar familia.
   * Reuse posterior: revoca familia.
   * Nunca re-emite tokens desde A.
   */
  private async handleRevokedRefreshPresentation(stored: {
    id: string;
    userId: string;
    familyId: string;
    revokedAt: Date | null;
    replacedById?: string | null;
  }): Promise<never> {
    const revokedAt = stored.revokedAt ? new Date(stored.revokedAt).getTime() : 0;
    const ageMs = Date.now() - revokedAt;
    const plausibleRace =
      ageMs >= 0 &&
      ageMs <= AuthService.REFRESH_RACE_GRACE_MS &&
      (!!stored.replacedById || ageMs <= 2_000);

    if (plausibleRace) {
      this.logger.warn(
        JSON.stringify({
          event: 'refresh_race_detected',
          userIdHash: stored.userId.slice(0, 8),
          familyIdHash: stored.familyId.slice(0, 8),
          ageMs,
        }),
      );
      throw new UnauthorizedException('Refresh token inválido');
    }

    await this.revokeFamily(stored.familyId);
    this.logger.warn(
      JSON.stringify({
        event: 'refresh_reuse_detected',
        userIdHash: stored.userId.slice(0, 8),
        familyIdHash: stored.familyId.slice(0, 8),
        ageMs,
      }),
    );
    throw new UnauthorizedException('Refresh token inválido');
  }

  async logout(refreshToken: string): Promise<{ ok: true }> {
    const tokenHash = sha256(refreshToken);
    const stored = await this.prisma.refreshToken.findFirst({
      where: { tokenHash },
    });
    if (stored && !stored.revokedAt) {
      // Vincula familia al poseedor del refresh: JWT debe coincidir con fila PG.
      const boundFamily = await this.assertRefreshOwnsFamily(refreshToken, stored);
      if (!boundFamily) {
        return { ok: true };
      }

      // Logout de dispositivo: revoca la familia/sesión actual (no otras) bajo lock.
      // SEC-7A-09 C.3.2: purga FCM solo de esta familia (no otras sesiones).
      await this.prisma.$transaction(async (tx) => {
        await this.acquireUserSessionLock(tx, stored.userId);
        await tx.refreshToken.updateMany({
          where: {
            familyId: stored.familyId,
            userId: stored.userId,
            revokedAt: null,
          },
          data: { revokedAt: new Date() },
        });
        await tx.deviceToken.deleteMany({
          where: { userId: stored.userId, familyId: stored.familyId },
        });
      });

      const accessExpires = this.config.get<string>('auth.accessExpires', '15m');
      const ttlSeconds = Math.max(
        60,
        Math.ceil(this.parseExpiry(accessExpires) / 1000) + 60,
      );
      if (this.accessRevocation) {
        await this.accessRevocation.markSessionRevoked(stored.familyId, ttlSeconds);
      }

      await this.notifySessionFamilyRevocation(
        stored.userId,
        stored.familyId,
        'logout',
      );

      this.logger.log(
        JSON.stringify({
          event: 'auth_logout',
          userIdHash: stored.userId.slice(0, 8),
          familyIdHash: stored.familyId.slice(0, 8),
        }),
      );
    }
    // Respuesta uniforme (no filtrar si el token existía).
    return { ok: true };
  }

  async logoutAll(userId: string): Promise<{ ok: true; revoked: number }> {
    // SEC-7A-09 (FCM): purge de deviceToken dentro de bumpSecurityAndRevokeAll (misma TX).
    const { revokedCount, securityVersion } = await this.bumpSecurityAndRevokeAll(
      userId,
      'logout_all',
    );
    await this.notifySessionRevocation(userId, securityVersion, 'logout_all');
    this.logger.log(
      JSON.stringify({
        event: 'logout_all',
        userIdHash: userId.slice(0, 8),
        revoked: revokedCount,
      }),
    );
    return { ok: true, revoked: revokedCount };
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<AuthSessionResponseDto> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, email: true, role: true, passwordHash: true, securityVersion: true },
    });
    if (!user) throw new UnauthorizedException('Usuario no encontrado');
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
      throw new UnauthorizedException('Contraseña actual incorrecta');
    }
    if (newPassword.trim().length < 8) {
      throw new BadRequestException('La nueva contraseña debe tener al menos 8 caracteres.');
    }
    const passwordHash = await hashPassword(newPassword);
    const updated = await this.prisma.$transaction(async (tx) => {
      await this.acquireUserSessionLock(tx, userId);
      const nextUser = await tx.user.update({
        where: { id: userId },
        data: {
          passwordHash,
          securityVersion: { increment: 1 },
        },
        select: { securityVersion: true },
      });
      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      // SEC-7A-09: compromiso de credenciales → invalidar FCM de todos los dispositivos.
      await tx.deviceToken.deleteMany({ where: { userId } });
      return nextUser;
    });
    const nextSecurityVersion = updated?.securityVersion ?? user.securityVersion + 1;
    await this.notifySessionRevocation(userId, nextSecurityVersion, 'password_change');
    this.logger.log(
      JSON.stringify({
        event: 'password_change_sessions_revoked',
        userIdHash: userId.slice(0, 8),
        securityVersion: nextSecurityVersion,
      }),
    );
    this.logger.log(
      JSON.stringify({
        event: 'security_version_increment',
        userIdHash: userId.slice(0, 8),
        reason: 'password_change',
        securityVersion: nextSecurityVersion,
      }),
    );
    // Sesión nueva limpia (`sv === nextSecurityVersion`); no se ve afectada por la revocación anterior.
    return this.issueTokensForUser(user.id, user.email, user.role);
  }

  async forgotPassword(email: string): Promise<{ message: string }> {
    const user = await this.prisma.user.findFirst({
      where: { email: email.trim().toLowerCase(), deletedAt: null },
    });
    // Respuesta genérica para no filtrar si el email existe.
    const generic = { message: 'Si el email existe, recibirás instrucciones.' };
    if (!user) return generic;

    const token = randomToken();
    await this.prisma.passwordReset.create({
      data: {
        userId: user.id,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });

    if (!this.mail.isConfigured()) {
      this.logger.warn(
        `Forgot-password: token creado userIdHash=${sessionAuditFingerprint(user.id)} pero correo no configurado; no se enviará.`,
      );
      return generic;
    }

    try {
      await this.mail.sendPasswordReset(user.email, token);
    } catch (err) {
      this.logger.warn(
        `Forgot-password OK but email failed: ${sanitizeErrorForLog(err).message}`,
      );
    }
    return generic;
  }

  async resetPassword(token: string, newPassword: string): Promise<{ message: string }> {
    const row = await this.prisma.passwordReset.findFirst({
      where: { tokenHash: sha256(token), usedAt: null, expiresAt: { gt: new Date() } },
    });
    if (!row) throw new BadRequestException('Token inválido o expirado');
    if (newPassword.trim().length < 8) {
      throw new BadRequestException('La nueva contraseña debe tener al menos 8 caracteres.');
    }
    const passwordHash = await hashPassword(newPassword);
    const updated = await this.prisma.$transaction(async (tx) => {
      await this.acquireUserSessionLock(tx, row.userId);
      const user = await tx.user.update({
        where: { id: row.userId },
        data: {
          passwordHash,
          securityVersion: { increment: 1 },
        },
        select: { securityVersion: true },
      });
      await tx.passwordReset.update({ where: { id: row.id }, data: { usedAt: new Date() } });
      // Single-use: invalidar otros resets pendientes.
      await tx.passwordReset.updateMany({
        where: { userId: row.userId, usedAt: null, id: { not: row.id } },
        data: { usedAt: new Date() },
      });
      await tx.refreshToken.updateMany({
        where: { userId: row.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      // SEC-7A-09: reset de contraseña → purgar FCM previos (mismo alcance que logout-all).
      await tx.deviceToken.deleteMany({ where: { userId: row.userId } });
      return user;
    });
    await this.notifySessionRevocation(row.userId, updated.securityVersion, 'password_reset');
    this.logger.log(
      JSON.stringify({
        event: 'password_reset_sessions_revoked',
        userIdHash: row.userId.slice(0, 8),
        securityVersion: updated.securityVersion,
      }),
    );
    this.logger.log(
      JSON.stringify({
        event: 'security_version_increment',
        userIdHash: row.userId.slice(0, 8),
        reason: 'password_reset',
        securityVersion: updated.securityVersion,
      }),
    );
    return { message: 'Contraseña actualizada' };
  }

  async verifyEmail(
    token: string,
    opts?: { authorizationHeader?: string; clientIp?: string },
  ): Promise<{ message: string }> {
    const code = normalizeVerificationCode(token);
    if (!code) throw new BadRequestException('El código debe tener 6 dígitos');
    const tokenHashes = this.verificationTokenHashes(code);
    const actorUserId = await this.resolveOptionalActorUserId(opts?.authorizationHeader);
    // Límites independientes del código presentado: por cuenta (Bearer) o por IP (Android público).
    const attemptKey = actorUserId
      ? `user:${actorUserId}`
      : `ip:${this.normalizeClientIp(opts?.clientIp)}`;

    const priorAttempts =
      (await this.accessRevocation?.getVerificationAttempts(attemptKey)) ?? 0;
    if (priorAttempts >= AuthService.MAX_VERIFICATION_ATTEMPTS) {
      throw new BadRequestException('Código inválido o expirado');
    }

    const candidates = await this.prisma.emailVerification.findMany({
      where: {
        tokenHash: { in: tokenHashes },
        usedAt: null,
        expiresAt: { gt: new Date() },
        ...(actorUserId ? { userId: actorUserId } : {}),
      },
      take: 2,
      select: { id: true, userId: true, tokenHash: true },
    });

    if (candidates.length !== 1) {
      if (candidates.length > 1) {
        // Colisión de códigos activos: quemar ambos para no verificar la cuenta equivocada.
        await this.prisma.emailVerification.updateMany({
          where: { id: { in: candidates.map((c) => c.id) } },
          data: { usedAt: new Date() },
        });
      }
      await this.recordFailedVerificationAndMaybeBurn(attemptKey, actorUserId);
      throw new BadRequestException('Código inválido o expirado');
    }

    const row = candidates[0];
    const claimedUserId = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.emailVerification.updateMany({
        where: {
          id: row.id,
          usedAt: null,
          expiresAt: { gt: new Date() },
          ...(actorUserId ? { userId: actorUserId } : {}),
        },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) {
        return null;
      }
      await tx.user.update({
        where: { id: row.userId },
        data: { emailVerified: true, emailVerifiedAt: new Date() },
      });
      return row.userId;
    });

    if (!claimedUserId) {
      await this.recordFailedVerificationAndMaybeBurn(
        attemptKey,
        actorUserId ?? row.userId,
      );
      throw new BadRequestException('Código inválido o expirado');
    }

    // Éxito: limpia el presupuesto del actor/IP. No se limpia en reenvío.
    await this.accessRevocation?.clearVerificationAttempts(attemptKey);
    return { message: 'Email verificado' };
  }

  async resendVerification(userId: string): Promise<{ message: string }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BadRequestException('Usuario no encontrado');
    if (user.emailVerified) throw new BadRequestException('Email ya verificado');
    if (!this.mail.isConfigured()) {
      throw new BadRequestException('El envío de correo no está configurado en el servidor');
    }

    const recent = await this.prisma.emailVerification.findFirst({
      where: { userId, usedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (recent) {
      const elapsed = Date.now() - recent.createdAt.getTime();
      if (elapsed < AuthService.RESEND_COOLDOWN_MS) {
        const waitSec = Math.ceil((AuthService.RESEND_COOLDOWN_MS - elapsed) / 1000);
        throw new BadRequestException(
          `Espera ${waitSec} s antes de reenviar. El correo anterior puede seguir en camino (revisa spam).`,
        );
      }
    }

    const token = await this.createVerificationToken(userId);
    try {
      await this.mail.sendEmailVerification(user.email, token);
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'resend_verification_failed',
          userIdHash: sessionAuditFingerprint(userId),
          error: sanitizeErrorForLog(err).message,
        }),
      );
      throw new BadRequestException(
        'No se pudo enviar el correo. Intenta de nuevo en unos minutos.',
      );
    }
    return {
      message: 'Código de verificación en cola. Puede tardar 1–2 minutos; revisa spam si no llega.',
    };
  }

  /** Crea token siempre; el envío solo si el correo está configurado. */
  private async queueEmailVerification(userId: string, email: string): Promise<void> {
    try {
      const token = await this.createVerificationToken(userId);
      if (!this.mail.isConfigured()) {
        this.logger.warn(
          `Verification token created userIdHash=${sessionAuditFingerprint(userId)} but mail is not configured; user can resend later.`,
        );
        return;
      }
      this.mail.dispatchEmailVerification(email, token);
    } catch (err) {
      this.logger.warn(
        `Register OK but verification token failed: ${sanitizeErrorForLog(err).message}`,
      );
    }
  }

  private async createVerificationToken(userId: string): Promise<string> {
    for (let attempt = 0; attempt < AuthService.VERIFICATION_CODE_GEN_RETRIES; attempt++) {
      const code = randomVerificationCode();
      const tokenHash = this.primaryVerificationTokenHash(code);
      const collision = await this.prisma.emailVerification.findFirst({
        where: {
          tokenHash: { in: this.verificationTokenHashes(code) },
          usedAt: null,
          expiresAt: { gt: new Date() },
          userId: { not: userId },
        },
        select: { id: true },
      });
      if (collision) {
        continue;
      }

      await this.prisma.$transaction([
        this.prisma.emailVerification.updateMany({
          where: { userId, usedAt: null },
          data: { usedAt: new Date() },
        }),
        this.prisma.emailVerification.create({
          data: {
            userId,
            tokenHash,
            expiresAt: new Date(Date.now() + AuthService.VERIFICATION_CODE_TTL_MS),
          },
        }),
      ]);
      // No limpiar contadores user:/ip: aquí: el reenvío no debe reiniciar límites de intentos.
      return code;
    }
    throw new BadRequestException(
      'No se pudo generar un código de verificación. Intenta de nuevo en unos minutos.',
    );
  }

  private verificationPepper(): string {
    return this.config.getOrThrow<string>('auth.accessSecret');
  }

  private primaryVerificationTokenHash(code: string): string {
    return hmacSha256(this.verificationPepper(), code);
  }

  /** HMAC actual + SHA-256 legacy (códigos emitidos antes del pepper, TTL ≤15m). */
  private verificationTokenHashes(code: string): string[] {
    const peppered = this.primaryVerificationTokenHash(code);
    const legacy = sha256(code);
    return peppered === legacy ? [peppered] : [peppered, legacy];
  }

  private normalizeClientIp(raw?: string): string {
    return normalizeIpAddress(raw);
  }

  private async resolveOptionalActorUserId(
    authorizationHeader?: string,
  ): Promise<string | undefined> {
    if (!authorizationHeader || typeof authorizationHeader !== 'string') {
      return undefined;
    }
    const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
    if (!match) return undefined;
    try {
      const payload = await this.jwt.verifyAsync<{
        sub?: unknown;
        type?: unknown;
        sv?: unknown;
      }>(match[1], {
        secret: this.config.getOrThrow<string>('auth.accessSecret'),
        algorithms: ['HS256'],
        ignoreExpiration: false,
      });
      if (
        payload?.type === 'refresh' ||
        typeof payload?.sub !== 'string' ||
        !payload.sub.trim() ||
        typeof payload?.sv !== 'number' ||
        !Number.isInteger(payload.sv) ||
        payload.sv < 0
      ) {
        return undefined;
      }
      return canonicalSessionUserId(payload.sub) || undefined;
    } catch {
      return undefined;
    }
  }

  private async recordFailedVerificationAndMaybeBurn(
    attemptKey: string,
    actorUserId?: string,
  ): Promise<void> {
    const attempts =
      (await this.accessRevocation?.registerFailedVerificationAttempt(attemptKey)) ?? 0;
    if (attempts < AuthService.MAX_VERIFICATION_ATTEMPTS) {
      return;
    }
    if (actorUserId) {
      // Quemar códigos vigentes de la cuenta autenticada tras agotar intentos.
      await this.prisma.emailVerification.updateMany({
        where: { userId: actorUserId, usedAt: null },
        data: { usedAt: new Date() },
      });
    }
    // Sin Bearer (ruta Android): el presupuesto por IP ya bloquea nuevos intentos
    // hasta TTL; no quemamos códigos ajenos por adivinanzas.
  }

  /**
   * Garantiza que el refresh presentado corresponde a la fila PG (sub + fid).
   * Impide revocar una familia ajena aunque hubiera colisión de hash improbable.
   */
  private async assertRefreshOwnsFamily(
    refreshToken: string,
    stored: { userId: string; familyId: string },
  ): Promise<boolean> {
    try {
      const payload = await this.jwt.verifyAsync<{
        sub?: unknown;
        type?: unknown;
        fid?: unknown;
        sv?: unknown;
      }>(refreshToken, {
        secret: this.config.getOrThrow<string>('auth.refreshSecret'),
        algorithms: ['HS256'],
        ignoreExpiration: false,
      });
      if (
        payload?.type !== 'refresh' ||
        typeof payload.sub !== 'string' ||
        canonicalSessionUserId(payload.sub) !== canonicalSessionUserId(stored.userId) ||
        typeof payload.fid !== 'string' ||
        payload.fid.trim().toLowerCase() !== stored.familyId.trim().toLowerCase() ||
        typeof payload.sv !== 'number' ||
        !Number.isInteger(payload.sv) ||
        payload.sv < 0
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async getMe(jwtUser: JwtPayload): Promise<AuthMeResponseDto> {
    // Rol/identidad ya vienen de JwtStrategy (PostgreSQL). Claims SaaS del JWT
    // son caché UX: /auth/me relee estado comercial vigente (SEC-7A-19).
    const profileRow = await this.users.getProfile(jwtUser.sub, jwtUser.sub);
    const claims = enrichJwtAuthClaims(jwtUser.role, {
      permissions: jwtUser.permissions,
      accountType: jwtUser.accountType,
      isAdmin: jwtUser.isAdmin,
    });
    const liveBar = await this.jwtBarClaims.buildForUser(jwtUser.sub, jwtUser.role);

    return {
      id: jwtUser.sub,
      email: jwtUser.email,
      role: jwtUser.role,
      permissions: claims.permissions,
      isAdmin: claims.isAdmin,
      accountType: claims.accountType,
      profile: toAuthProfileDto(profileRow),
      ...(liveBar.barId ? { barId: liveBar.barId } : {}),
    };
  }

  private async issueTokensForUser(
    userId: string,
    email: string,
    role: Role,
    familyId?: string,
  ): Promise<AuthSessionResponseDto> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, email: true, role: true, securityVersion: true },
    });
    if (!user) {
      throw new UnauthorizedException('Usuario no encontrado');
    }
    const payload = await this.buildJwtPayload(userId, email, role, user.securityVersion);
    const tokens = await this.issueTokens(payload, familyId);
    return {
      ...tokens,
      user: toAuthUserSummary(user),
    };
  }

  private async buildJwtPayload(
    userId: string,
    email: string,
    role: Role,
    securityVersion: number,
  ): Promise<JwtPayload> {
    const barClaims = await this.jwtBarClaims.buildForUser(userId, role);
    const authClaims = enrichJwtAuthClaims(role);
    return {
      sub: userId,
      email,
      role,
      sv: securityVersion,
      ...barClaims,
      permissions: authClaims.permissions,
      accountType: authClaims.accountType,
      isAdmin: authClaims.isAdmin,
    };
  }

  private async issueTokens(
    payload: JwtPayload,
    familyId?: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresIn: string;
  }> {
    const accessSecret = this.config.getOrThrow<string>('auth.accessSecret');
    const refreshSecret = this.config.getOrThrow<string>('auth.refreshSecret');
    const accessExpires = this.config.get<string>('auth.accessExpires', '15m');
    const refreshExpires = this.config.get<string>('auth.refreshExpires', '7d');
    const family = familyId ?? randomUUID();

    const effectiveSv = payload.sv ?? 0;
    const accessJti = randomUUID();
    const accessToken = await this.jwt.signAsync(
      {
        ...payload,
        role: payload.role,
        sv: effectiveSv,
        fid: family,
        jti: accessJti,
      },
      {
        secret: accessSecret,
        algorithm: 'HS256',
        expiresIn: accessExpires as `${number}d` | `${number}h` | `${number}m`,
      },
    );
    const refreshToken = await this.jwt.signAsync(
      { sub: payload.sub, type: 'refresh', fid: family, jti: randomUUID(), sv: effectiveSv },
      {
        secret: refreshSecret,
        algorithm: 'HS256',
        expiresIn: refreshExpires as `${number}d` | `${number}h` | `${number}m`,
      },
    );
    const refreshMs = this.parseExpiry(refreshExpires);
    await db.refreshToken.create({
      data: {
        userId: payload.sub,
        familyId: family,
        tokenHash: sha256(refreshToken),
        expiresAt: new Date(Date.now() + refreshMs),
      },
    });
    return { accessToken, refreshToken, expiresIn: accessExpires };
  }

  private async revokeFamily(familyId: string): Promise<number> {
    const result = await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return result.count;
  }

  async revokeAllForUser(userId: string): Promise<number> {
    const result = await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return result.count;
  }

  /**
   * Incrementa securityVersion, revoca todos los refresh y purga DeviceToken FCM
   * en la misma transacción (SEC-7A-09 componente FCM).
   */
  private async bumpSecurityAndRevokeAll(
    userId: string,
    reason: string,
  ): Promise<{ revokedCount: number; securityVersion: number }> {
    const result = await this.prisma.$transaction(async (tx) => {
      await this.acquireUserSessionLock(tx, userId);
      const user = await tx.user.update({
        where: { id: userId },
        data: { securityVersion: { increment: 1 } },
        select: { securityVersion: true },
      });
      const revoked = await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.deviceToken.deleteMany({ where: { userId } });
      this.logger.log(
        JSON.stringify({
          event: 'security_version_increment',
          userIdHash: userId.slice(0, 8),
          reason,
          securityVersion: user.securityVersion,
        }),
      );
      return {
        revokedCount: revoked.count,
        securityVersion: user.securityVersion,
      };
    });
    return result;
  }

  /**
   * Adquiere el advisory lock transaccional por cuenta (`account-delete:${canonicalUserId}`)
   * cuando el cliente soporta `$executeRaw`, serializando `refresh`, `logoutAll`,
   * `changePassword`, `resetPassword`, `setUserRole` y eliminación de cuentas sin ciclos.
   */
  private async acquireUserSessionLock(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<void> {
    if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== 'function') {
      return;
    }
    const lockKey = userAccountAdvisoryLockKey(userId);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey})`;
  }

  /**
   * Notifica revocación de sesiones por versión (`minSecurityVersion`) tanto localmente
   * (`RealtimeHub`) como a todas las réplicas (`AccessRevocationService` vía Redis Pub/Sub),
   * sin reutilizar la denylist de eliminación definitiva (`markRevoked`) para no bloquear
   * logins nuevos legítimos.
   */
  private async notifySessionRevocation(
    userId: string,
    minSecurityVersion: number,
    reason: SessionRevocationReason,
  ): Promise<void> {
    const options = { minSecurityVersion, reason };
    try {
      this.realtime.disconnectUser(userId, options);
    } catch (localErr) {
      this.logger.warn(
        JSON.stringify({
          event: 'auth_session_local_disconnect_failed',
          reason,
          userIdHash: sessionAuditFingerprint(userId),
          error: localErr instanceof Error ? localErr.message : 'unknown',
        }),
      );
    }

    if (this.accessRevocation) {
      try {
        await this.accessRevocation.forceDisconnect(userId, options);
      } catch (distributedErr) {
        this.logger.warn(
          JSON.stringify({
            event: 'auth_session_distributed_disconnect_failed',
            reason,
            userIdHash: sessionAuditFingerprint(userId),
            error: distributedErr instanceof Error ? distributedErr.message : 'unknown',
          }),
        );
      }
    }
  }

  /** Revocación de una sola familia de sesión (logout individual). */
  private async notifySessionFamilyRevocation(
    userId: string,
    familyId: string,
    reason: SessionRevocationReason,
  ): Promise<void> {
    const options = { familyId, reason };
    try {
      this.realtime.disconnectUser(userId, options);
    } catch (localErr) {
      this.logger.warn(
        JSON.stringify({
          event: 'auth_session_family_local_disconnect_failed',
          reason,
          userIdHash: sessionAuditFingerprint(userId),
          familyIdHash: sessionAuditFingerprint(familyId),
          error: localErr instanceof Error ? localErr.message : 'unknown',
        }),
      );
    }

    if (this.accessRevocation) {
      try {
        await this.accessRevocation.forceDisconnect(userId, options);
      } catch (distributedErr) {
        this.logger.warn(
          JSON.stringify({
            event: 'auth_session_family_distributed_disconnect_failed',
            reason,
            userIdHash: sessionAuditFingerprint(userId),
            familyIdHash: sessionAuditFingerprint(familyId),
            error: distributedErr instanceof Error ? distributedErr.message : 'unknown',
          }),
        );
      }
    }
  }

  private parseExpiry(exp: string): number {
    const m = exp.match(/^(\d+)([smhd])$/);
    if (!m) return 7 * 86400_000;
    const n = parseInt(m[1], 10);
    const u = m[2];
    const mult = u === 's' ? 1000 : u === 'm' ? 60_000 : u === 'h' ? 3600_000 : 86400_000;
    return n * mult;
  }
}
