import { Injectable, UnauthorizedException } from '@nestjs/common';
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

  async validate(payload: JwtPayload & { exp?: unknown; type?: unknown }): Promise<JwtPayload> {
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
    const authClaims = enrichJwtAuthClaims(user.role);
    return {
      sub: user.id,
      email: user.email,
      role: user.role,
      sv: user.securityVersion,
      permissions: authClaims.permissions,
      accountType: authClaims.accountType,
      isAdmin: authClaims.isAdmin,
      barId: payload.barId,
      subscriptionStatus: payload.subscriptionStatus,
      subscriptionPlan: payload.subscriptionPlan,
      qrEnabled: payload.qrEnabled,
      promoEnabled: payload.promoEnabled,
    };
  }
}
