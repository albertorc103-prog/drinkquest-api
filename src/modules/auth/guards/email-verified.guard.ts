import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { REQUIRE_VERIFIED_EMAIL_KEY } from '../decorators/require-verified-email.decorator';
import { EmailVerificationAccessService } from '../email-verification-access.service';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

@Injectable()
export class EmailVerifiedGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly emailVerification: EmailVerificationAccessService,
    private readonly jwtAuthGuard: JwtAuthGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const requireVerified = this.reflector.getAllAndOverride<boolean>(
      REQUIRE_VERIFIED_EMAIL_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requireVerified) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{ user?: JwtPayload }>();
    if (!request.user?.sub) {
      const jwtOk = await Promise.resolve(this.jwtAuthGuard.canActivate(context));
      if (!jwtOk) {
        return false;
      }
    }

    const { user } = context.switchToHttp().getRequest<{ user?: JwtPayload }>();
    if (!user?.sub) {
      throw new UnauthorizedException('No autenticado');
    }

    await this.emailVerification.assertEmailVerified(user.sub, user.role);
    return true;
  }
}