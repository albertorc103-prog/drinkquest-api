import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtAuthGuard } from './jwt-auth.guard';

describe('JwtAuthGuard (SEC-7A-19 D.6.1)', () => {
  const guard = new JwtAuthGuard();

  it('propaga ServiceUnavailableException (503) sin convertir a 401', () => {
    const err = new ServiceUnavailableException('pg down');
    expect(() => guard.handleRequest(err, null as any, null)).toThrow(
      ServiceUnavailableException,
    );
  });

  it('propaga UnauthorizedException (401) de sesión inválida', () => {
    const err = new UnauthorizedException('Sesión revocada');
    expect(() => guard.handleRequest(err, null as any, null)).toThrow(UnauthorizedException);
  });

  it('sin user ni error → 401', () => {
    expect(() => guard.handleRequest(null, null as any, null)).toThrow(UnauthorizedException);
  });

  it('user válido → retorna user', () => {
    const user = { sub: 'u1' };
    expect(guard.handleRequest(null, user as any, null)).toEqual(user);
  });
});
