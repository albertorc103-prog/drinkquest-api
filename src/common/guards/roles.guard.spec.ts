import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { RolesGuard } from './roles.guard';

function mockContext(user?: { sub: string; role: Role }) {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as any;
}

describe('RolesGuard (SEC-7A-11)', () => {
  let guard: RolesGuard;
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new RolesGuard(reflector);
  });

  it('permite Role.USER cuando el endpoint exige USER', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.USER]);
    expect(guard.canActivate(mockContext({ sub: 'u1', role: Role.USER }))).toBe(true);
  });

  it('rechaza BAR/ADMIN/SUPER_ADMIN en endpoint USER con mensaje de cuenta de usuario', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.USER]);
    for (const role of [Role.BAR, Role.ADMIN, Role.SUPER_ADMIN]) {
      try {
        guard.canActivate(mockContext({ sub: 'x', role }));
        fail('expected ForbiddenException');
      } catch (err) {
        expect(err).toBeInstanceOf(ForbiddenException);
        expect((err as ForbiddenException).message).toContain('cuentas de usuario');
        expect((err as ForbiddenException).message).not.toContain('Negocio');
      }
    }
  });

  it('conserva mensaje de negocio cuando el endpoint exige BAR', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.BAR]);
    expect(() =>
      guard.canActivate(mockContext({ sub: 'u1', role: Role.USER })),
    ).toThrow(/permiso de negocio|Negocio/);
  });

  it('usa mensaje administrativo cuando el endpoint exige ADMIN/SUPER_ADMIN', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue([Role.ADMIN, Role.SUPER_ADMIN]);
    expect(() =>
      guard.canActivate(mockContext({ sub: 'u1', role: Role.USER })),
    ).toThrow(/administrativo/);
  });

  it('pasa sin metadata de roles', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    expect(guard.canActivate(mockContext({ sub: 'u1', role: Role.USER }))).toBe(true);
    expect(ROLES_KEY).toBe('roles');
  });
});
