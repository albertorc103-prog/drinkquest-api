import { HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AppException } from '../../common/errors/app-exception';
import { PrismaService } from '../../database/prisma.service';
import { AuthEmailNotVerifiedException } from './exceptions/auth-email-not-verified.exception';

const ADMIN_ROLES = new Set<Role>([Role.ADMIN, Role.SUPER_ADMIN]);
const WS_EVENTS_REQUIRING_VERIFIED = new Set(['typing', 'send_message', 'toggle_reaction']);

@Injectable()
export class EmailVerificationAccessService {
  constructor(private readonly prisma: PrismaService) {}

  requiresVerifiedForWsEvent(eventName: string): boolean {
    return WS_EVENTS_REQUIRING_VERIFIED.has(eventName);
  }

  /**
   * Autoridad: PostgreSQL vigente (no claims JWT).
   * `roleHint` solo evita trabajo extra en el happy-path admin; la exención se confirma en BD.
   */
  async assertEmailVerified(userId: string, _roleHint?: Role): Promise<void> {
    const user = await this.loadUserVerificationState(userId);
    if (ADMIN_ROLES.has(user.role)) {
      return;
    }
    if (!user.emailVerified) {
      throw new AuthEmailNotVerifiedException();
    }
  }

  private async loadUserVerificationState(
    userId: string,
  ): Promise<{ emailVerified: boolean; role: Role }> {
    try {
      const user = await this.prisma.user.findFirst({
        where: { id: userId, deletedAt: null },
        select: { emailVerified: true, role: true },
      });
      if (!user) {
        throw new UnauthorizedException('Usuario no encontrado');
      }
      return user;
    } catch (err) {
      if (err instanceof UnauthorizedException || err instanceof AuthEmailNotVerifiedException) {
        throw err;
      }
      throw new AppException(
        'AUTH_EMAIL_VERIFICATION_UNAVAILABLE',
        'No se pudo verificar el estado de la cuenta. Inténtalo de nuevo.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }
}