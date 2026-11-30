import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { AuthForbiddenException } from '../auth/exceptions/auth-forbidden.exception';
import { AuthPermission } from '../auth/permissions/auth-permission.enum';
import { PERMISSIONS_KEY } from '../auth/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { AdminCommercialLeadsController } from './admin-commercial-leads.controller';
import { CommercialLeadsController } from './commercial-leads.controller';

/** Constantes internas de @nestjs/throttler (no reexportadas en el entrypoint tipado). */
const THROTTLER_LIMIT = 'THROTTLER:LIMIT';
const THROTTLER_TTL = 'THROTTLER:TTL';

function mockContext(user?: { sub: string; role: Role; permissions?: string[] }) {
  return {
    getHandler: () => AdminCommercialLeadsController.prototype.list,
    getClass: () => AdminCommercialLeadsController,
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as any;
}

describe('Commercial leads — auth + throttle (Fase 4.1)', () => {
  it('7. rate limiting: POST público 5 / 600000 ms', () => {
    const handler = CommercialLeadsController.prototype.submit;
    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(5);
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(600_000);
  });

  it('13. ADMIN con MANAGE_BARS → permitido', () => {
    const reflector = new Reflector();
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => {
      if (key === PERMISSIONS_KEY) return [AuthPermission.MANAGE_BARS];
      return undefined;
    });
    const guard = new PermissionsGuard(reflector);
    expect(
      guard.canActivate(
        mockContext({
          sub: 'admin-1',
          role: Role.ADMIN,
        }),
      ),
    ).toBe(true);
  });

  it('14. USER y BAR → rechazados', () => {
    const reflector = new Reflector();
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([AuthPermission.MANAGE_BARS]);
    const guard = new PermissionsGuard(reflector);

    expect(() =>
      guard.canActivate(mockContext({ sub: 'u1', role: Role.USER, permissions: [] })),
    ).toThrow(AuthForbiddenException);

    expect(() =>
      guard.canActivate(
        mockContext({
          sub: 'b1',
          role: Role.BAR,
          permissions: [AuthPermission.MANAGE_BAR],
        }),
      ),
    ).toThrow(AuthForbiddenException);
  });

  it('admin controller declara RequirePermissions(MANAGE_BARS)', () => {
    const meta = Reflect.getMetadata(
      PERMISSIONS_KEY,
      AdminCommercialLeadsController,
    );
    expect(meta).toEqual([AuthPermission.MANAGE_BARS]);
  });
});
