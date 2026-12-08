import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * Preserva 503 de JwtStrategy (infra temporal) frente al wrapping genérico a 401
 * de AuthGuard, para no forzar logout en Android ante caídas breves de PostgreSQL.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  handleRequest<TUser = unknown>(err: Error | null, user: TUser, info: Error | null): TUser {
    if (err instanceof ServiceUnavailableException) throw err;
    if (err instanceof UnauthorizedException) throw err;
    if (err) throw err;
    if (!user) {
      throw info instanceof Error
        ? new UnauthorizedException(info.message || 'No autorizado')
        : new UnauthorizedException('No autorizado');
    }
    return user;
  }
}
