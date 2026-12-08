import 'reflect-metadata';
import { UnauthorizedException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { ChatController } from '../chat/chat.controller';
import { FeedController } from '../feed/feed.controller';
import { FriendsController } from '../friends/friends.controller';
import { UsersController } from '../users/users.controller';
import { REQUIRE_VERIFIED_EMAIL_KEY } from './decorators/require-verified-email.decorator';
import { EmailVerificationAccessService } from './email-verification-access.service';
import { AuthEmailNotVerifiedException } from './exceptions/auth-email-not-verified.exception';
import { WsGatewayExceptionFilter } from '../../sockets/ws-gateway-exception.filter';

function hasRequireVerifiedEmail(target: object, methodName: string): boolean {
  const method = (target as Record<string, unknown>)[methodName];
  if (typeof method !== 'function') return false;
  return Reflect.getMetadata(REQUIRE_VERIFIED_EMAIL_KEY, method) === true;
}

describe('SEC-7A-13 email verified access security', () => {
  function harness() {
    const users = new Map<
      string,
      { id: string; deletedAt: Date | null; emailVerified: boolean; role: Role }
    >([
      [
        'user-verified',
        {
          id: 'user-verified',
          deletedAt: null,
          emailVerified: true,
          role: Role.USER,
        },
      ],
      [
        'user-unverified',
        {
          id: 'user-unverified',
          deletedAt: null,
          emailVerified: false,
          role: Role.USER,
        },
      ],
      [
        'admin-live',
        {
          id: 'admin-live',
          deletedAt: null,
          emailVerified: false,
          role: Role.ADMIN,
        },
      ],
    ]);

    const prisma = {
      user: {
        findFirst: jest.fn(async ({ where }: { where: { id: string; deletedAt: null } }) => {
          const row = users.get(where.id);
          if (!row || row.deletedAt) return null;
          return { emailVerified: row.emailVerified, role: row.role };
        }),
      },
    };

    const service = new EmailVerificationAccessService(prisma as never);
    return { service, users, prisma };
  }

  it('JWT válido + emailVerified false en BD → 403 AUTH_EMAIL_NOT_VERIFIED', async () => {
    const { service } = harness();
    await expect(
      service.assertEmailVerified('user-unverified', Role.USER),
    ).rejects.toMatchObject({ code: 'AUTH_EMAIL_NOT_VERIFIED' });
  });

  it('recién verificado en BD (true) permite aunque el claim JWT no lleve el flag', async () => {
    const { service, users } = harness();
    users.get('user-unverified')!.emailVerified = true;
    await expect(
      service.assertEmailVerified('user-unverified', Role.USER),
    ).resolves.toBeUndefined();
  });

  it('ADMIN en BD exento aunque emailVerified=false', async () => {
    const { service } = harness();
    await expect(
      service.assertEmailVerified('admin-live', Role.USER),
    ).resolves.toBeUndefined();
  });

  it('usuario borrado → Unauthorized', async () => {
    const { service, users } = harness();
    users.get('user-verified')!.deletedAt = new Date();
    await expect(service.assertEmailVerified('user-verified')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('AuthEmailNotVerifiedException no revoca sesión (403 estable)', () => {
    const err = new AuthEmailNotVerifiedException();
    expect(err.getStatus()).toBe(403);
    expect((err.getResponse() as { code: string }).code).toBe('AUTH_EMAIL_NOT_VERIFIED');
  });

  it('claim JWT ADMIN desactualizado: BD dice USER no verificado → 403 (sin elevación)', async () => {
    const { service } = harness();
    await expect(
      service.assertEmailVerified('user-unverified', Role.ADMIN),
    ).rejects.toBeInstanceOf(AuthEmailNotVerifiedException);
  });

  it('rechazo no muta filas (solo SELECT emailVerified/role)', async () => {
    const { service, prisma } = harness();
    await expect(service.assertEmailVerified('user-unverified')).rejects.toBeInstanceOf(
      AuthEmailNotVerifiedException,
    );
    expect(prisma.user.findFirst).toHaveBeenCalled();
    const arg = prisma.user.findFirst.mock.calls[0][0] as {
      select?: { emailVerified: boolean; role: boolean };
    };
    expect(arg.select).toEqual({ emailVerified: true, role: true });
  });

  describe('matriz protectoras OPEN (D.3.1)', () => {
    it('block/unblock y hideRoom/delete propio NO exigen email verificado', () => {
      expect(hasRequireVerifiedEmail(FriendsController.prototype, 'block')).toBe(false);
      expect(hasRequireVerifiedEmail(FriendsController.prototype, 'unblock')).toBe(false);
      expect(hasRequireVerifiedEmail(FeedController.prototype, 'remove')).toBe(false);
      expect(hasRequireVerifiedEmail(FeedController.prototype, 'removeViaPost')).toBe(false);
      expect(hasRequireVerifiedEmail(ChatController.prototype, 'hideRoom')).toBe(false);
    });

    it('mutaciones sensibles siguen exigiendo verificación', () => {
      expect(hasRequireVerifiedEmail(FriendsController.prototype, 'send')).toBe(true);
      expect(hasRequireVerifiedEmail(FeedController.prototype, 'create')).toBe(true);
      expect(hasRequireVerifiedEmail(ChatController.prototype, 'send')).toBe(true);
      expect(hasRequireVerifiedEmail(UsersController.prototype, 'recordDailyLogin')).toBe(true);
    });
  });

  it('WS filter propaga AUTH_EMAIL_NOT_VERIFIED (no solo HTTP_403)', () => {
    const filter = new WsGatewayExceptionFilter();
    const emit = jest.fn();
    const host = {
      switchToWs: () => ({
        getClient: () => ({ emit }),
        getPattern: () => 'send_message',
      }),
    };
    filter.catch(new AuthEmailNotVerifiedException(), host as never);
    expect(emit).toHaveBeenCalledWith(
      'exception',
      expect.objectContaining({
        code: 'AUTH_EMAIL_NOT_VERIFIED',
        message: expect.stringContaining('verificar'),
      }),
    );
  });
});
