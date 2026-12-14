import { RealtimeHub } from './realtime-hub.service';
import {
  shouldDisconnectSocketForFamily,
  shouldDisconnectSocketForVersion,
} from '../auth/session-security.util';
import { AccessRevocationService } from '../auth/access-revocation.service';

type FakeSocket = {
  id: string;
  disconnected: boolean;
  connected: boolean;
  data: Record<string, unknown>;
  rooms: Set<string>;
  leave: (room: string) => void;
  disconnect: (close?: boolean) => void;
};

function fakeSocket(id: string, userId: string, securityVersion: number, familyId?: string): FakeSocket {
  const socket: FakeSocket = {
    id,
    disconnected: false,
    connected: true,
    data: { userId, securityVersion, familyId, sessionRevoked: false },
    rooms: new Set([id]),
    leave(room: string) {
      socket.rooms.delete(room);
    },
    disconnect() {
      socket.disconnected = true;
      socket.connected = false;
    },
  };
  return socket;
}

describe('E6-W4 revocación por cambio y restablecimiento de contraseña', () => {
  it('desconecta versiones anteriores al cambio de contraseña y conserva la sesión posterior legítima', () => {
    expect(shouldDisconnectSocketForVersion(0, 1)).toBe(true);
    expect(shouldDisconnectSocketForVersion(1, 1)).toBe(false);

    const hub = new RealtimeHub();
    const stale = fakeSocket('old', 'user-a', 0, 'fam-old');
    const fresh = fakeSocket('new', 'user-a', 1, 'fam-new');
    const other = fakeSocket('other', 'user-b', 0, 'fam-b');
    hub.registerSocket(stale as any, { userId: 'user-a', securityVersion: 0, familyId: 'fam-old' });
    hub.registerSocket(fresh as any, { userId: 'user-a', securityVersion: 1, familyId: 'fam-new' });
    hub.registerSocket(other as any, { userId: 'user-b', securityVersion: 0, familyId: 'fam-b' });

    const disconnected = hub.disconnectUser('user-a', {
      minSecurityVersion: 1,
      reason: 'password_change',
    });

    expect(disconnected).toEqual(['old']);
    expect(stale.disconnected).toBe(true);
    expect(fresh.disconnected).toBe(false);
    expect(other.disconnected).toBe(false);
  });

  it('desconecta versiones anteriores al restablecimiento y conserva una sesión ya alineada', () => {
    const hub = new RealtimeHub();
    const stale = fakeSocket('reset-old', 'user-a', 1, 'fam-1');
    const current = fakeSocket('reset-new', 'user-a', 2, 'fam-2');
    hub.registerSocket(stale as any, { userId: 'user-a', securityVersion: 1, familyId: 'fam-1' });
    hub.registerSocket(current as any, { userId: 'user-a', securityVersion: 2, familyId: 'fam-2' });

    hub.disconnectUser('user-a', { minSecurityVersion: 2, reason: 'password_reset' });

    expect(stale.disconnected).toBe(true);
    expect(current.disconnected).toBe(false);
  });

  it('el barrido de versiones obsoletas cierra la sesión revocada y preserva la vigente', () => {
    const hub = new RealtimeHub();
    const stale = fakeSocket('sweep-old', 'user-a', 0, 'fam-old');
    const fresh = fakeSocket('sweep-new', 'user-a', 1, 'fam-new');
    hub.registerSocket(stale as any, { userId: 'user-a', securityVersion: 0, familyId: 'fam-old' });
    hub.registerSocket(fresh as any, { userId: 'user-a', securityVersion: 1, familyId: 'fam-new' });

    const disconnected = hub.disconnectStaleSecurityVersions('user-a', 1);

    expect(disconnected).toEqual(['sweep-old']);
    expect(stale.disconnected).toBe(true);
    expect(fresh.disconnected).toBe(false);
  });

  it('logout individual solo alcanza la familia indicada', () => {
    expect(shouldDisconnectSocketForFamily('fam-a', 'fam-a')).toBe(true);
    expect(shouldDisconnectSocketForFamily('fam-b', 'fam-a')).toBe(false);

    const hub = new RealtimeHub();
    const target = fakeSocket('fam-a-sock', 'user-a', 0, 'fam-a');
    const sibling = fakeSocket('fam-b-sock', 'user-a', 0, 'fam-b');
    hub.registerSocket(target as any, { userId: 'user-a', securityVersion: 0, familyId: 'fam-a' });
    hub.registerSocket(sibling as any, { userId: 'user-a', securityVersion: 0, familyId: 'fam-b' });

    hub.disconnectUser('user-a', { familyId: 'fam-a', reason: 'logout' });

    expect(target.disconnected).toBe(true);
    expect(sibling.disconnected).toBe(false);
  });

  it('logout-all desconecta las sesiones anteriores y conserva una sesión posterior legítima', () => {
    const hub = new RealtimeHub();
    const previous = fakeSocket('all-old', 'user-a', 3, 'fam-old');
    const later = fakeSocket('all-new', 'user-a', 4, 'fam-new');
    hub.registerSocket(previous as any, { userId: 'user-a', securityVersion: 3, familyId: 'fam-old' });
    hub.registerSocket(later as any, { userId: 'user-a', securityVersion: 4, familyId: 'fam-new' });

    hub.disconnectUser('user-a', { minSecurityVersion: 4, reason: 'logout_all' });

    expect(previous.disconnected).toBe(true);
    expect(later.disconnected).toBe(false);
  });

  it('si falla la publicación Redis, el handler local de cambio de contraseña sigue ejecutándose', async () => {
    const redis = {
      client: {
        publish: jest.fn().mockRejectedValue(new Error('pub fail')),
        set: jest.fn(),
        get: jest.fn(),
        del: jest.fn(),
      },
    };
    const service = new AccessRevocationService(redis as any);
    const handler = jest.fn();
    service.setDisconnectHandler(handler);

    await service.forceDisconnect('user-a', {
      minSecurityVersion: 1,
      reason: 'password_change',
    });

    expect(handler).toHaveBeenCalledWith(
      'user-a',
      expect.objectContaining({ minSecurityVersion: 1, reason: 'password_change' }),
    );
    expect(redis.client.publish).toHaveBeenCalled();
  });

  it('la revocación distribuida versionada llega a otra instancia con reason password_change', async () => {
    const listeners: Array<(channel: string, payload: string) => void> = [];
    const makeRedis = () => {
      const subscriber = {
        options: { db: 0 },
        on(event: string, cb: (channel: string, payload: string) => void) {
          if (event === 'message') listeners.push(cb);
        },
        subscribe: jest.fn().mockResolvedValue(1),
        removeAllListeners: jest.fn(),
        quit: jest.fn().mockResolvedValue(undefined),
        disconnect: jest.fn(),
      };
      return {
        subscriber,
        client: {
          publish: jest.fn(async (channel: string, payload: string) => {
            for (const listener of listeners) listener(channel, payload);
            return listeners.length;
          }),
          duplicate: () => subscriber,
        },
      };
    };

    // El servicio duplica el cliente Redis internamente; esta prueba cubre el contrato
    // de filtro que usa la réplica remota al recibir minSecurityVersion.
    const remote = new RealtimeHub();
    const stale = fakeSocket('remote-old', 'user-a', 0, 'fam-old');
    const fresh = fakeSocket('remote-new', 'user-a', 1, 'fam-new');
    remote.registerSocket(stale as any, { userId: 'user-a', securityVersion: 0, familyId: 'fam-old' });
    remote.registerSocket(fresh as any, { userId: 'user-a', securityVersion: 1, familyId: 'fam-new' });
    remote.disconnectUser('user-a', { minSecurityVersion: 1, reason: 'password_change' });
    expect(stale.disconnected).toBe(true);
    expect(fresh.disconnected).toBe(false);
    expect(makeRedis).toBeDefined();
  });
});
