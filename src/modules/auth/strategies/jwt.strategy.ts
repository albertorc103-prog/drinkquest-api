import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Role } from '@prisma/client';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AccessRevocationService } from '../../../common/auth/access-revocation.service';
import { canonicalSessionUserId } from '../../../common/auth/session-security.util';
import { PrismaService } from '../../../database/prisma.service';
import { enrichJwtAuthClaims } from '../permissions/auth-context.util';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

const VALID_ROLES = new Set<string>(Object.values(Role));

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly accessRevocation: AccessRevocationService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      // Solo HS256: evita alg=none / algorithm confusion.
      algorithms: ['HS256'],
      secretOrKey: config.getOrThrow<string>('auth.accessSecret'),
    });
  }

  async validate(
    payload: JwtPayload & { exp?: unknown; type?: unknown; fid?: unknown; jti?: unknown },
  ): Promise<JwtPayload> {
    if (!payload?.sub || typeof payload.sub !== 'string' || !payload.sub.trim()) {
      throw new UnauthorizedException('Token inválido');
    }
    // Impedir uso cruzado de refresh tokens incluso si un entorno mal configurado compartiera secretos.
    if (payload.type === 'refresh') {
      throw new UnauthorizedException('Token inválido');
    }
    // Defensa en profundidad adicional sobre ignoreExpiration: false.
    if (
      payload.exp !== undefined &&
      (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp * 1000 <= Date.now())
    ) {
      throw new UnauthorizedException('Sesión expirada');
    }

    const canonicalSub = canonicalSessionUserId(payload.sub);
    // Denylist inmediata exclusiva para eliminación definitiva de cuentas.
    if (await this.accessRevocation.isRevoked(canonicalSub)) {
      throw new UnauthorizedException('Sesión revocada');
    }
    // Corte limpio FASE 5.1: tokens sin `sv` (pre-migración) no son válidos.
    if (typeof payload.sv !== 'number' || !Number.isInteger(payload.sv) || payload.sv < 0) {
      throw new UnauthorizedException('Token inválido');
    }

    const familyId =
      typeof payload.fid === 'string' && payload.fid.trim()
        ? payload.fid.trim().toLowerCase()
        : undefined;

    // Política access legacy sin fid (transición ≤ TTL access):
    // se acepta validando solo sv + usuario activo. Logout individual NO los
    // corta (no hay familia); logoutAll / password / rol sí (sv++).
    // Tokens nuevos siempre llevan fid (issueTokens) → denylist de familia.

    try {
      // Logout individual (SEC-7A-19): denylist Redis por familia + autoridad PostgreSQL.
      if (familyId) {
        if (await this.accessRevocation.isSessionRevoked(familyId)) {
          throw new UnauthorizedException('Sesión revocada');
        }
        const activeFamily = await this.prisma.refreshToken.findFirst({
          where: {
            familyId,
            userId: canonicalSub,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
          select: { id: true },
        });
        if (!activeFamily) {
          throw new UnauthorizedException('Sesión revocada');
        }
      }

      const user = await this.prisma.user.findFirst({
        where: { id: canonicalSub, deletedAt: null },
        select: { id: true, email: true, role: true, securityVersion: true },
      });
      if (!user || !VALID_ROLES.has(user.role)) {
        throw new UnauthorizedException('Usuario no encontrado');
      }
      if (payload.sv !== user.securityVersion) {
        throw new UnauthorizedException('Sesión invalidada');
      }
      // Rol/permisos desde DB (no confiar en claims de rol del JWT).
      // Claims SaaS del access (plan/promo/qr/barId) son caché UX del cliente:
      // no se reinyectan aquí → autorización comercial lee PostgreSQL.
      const authClaims = enrichJwtAuthClaims(user.role);
      return {
        sub: user.id,
        email: user.email,
        role: user.role,
        sv: user.securityVersion,
        ...(familyId ? { fid: familyId } : {}),
        ...(typeof payload.jti === 'string' && payload.jti.trim()
          ? { jti: payload.jti.trim() }
          : {}),
        permissions: authClaims.permissions,
        accountType: authClaims.accountType,
        isAdmin: authClaims.isAdmin,
      };
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      if (err instanceof ServiceUnavailableException) throw err;
      // Infra temporal (p. ej. PostgreSQL): fail-closed sin 401 → Android no trata
      // como logout/revocación; reintenta (SafeApiCaller mapea 503 → Server retryable).
      throw new ServiceUnavailableException(
        'Servicio de autenticación temporalmente indisponible',
      );
    }
  }
}
