import { ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { WsException } from '@nestjs/websockets';
import { Role } from '@prisma/client';
import { Server } from 'socket.io';
import {
  AccessRevocationService,
  AUTH_FORCE_DISCONNECT_CHANNEL,
} from '../common/auth/access-revocation.service';
import { RealtimeHub } from '../common/realtime/realtime-hub.service';
import { ChatGateway } from './chat.gateway';
import { WsGatewayExceptionFilter } from './ws-gateway-exception.filter';

const ACCESS_SECRET = 'test_ws_access_secret_hs256_6_3_7b3';
const REFRESH_SECRET = 'test_ws_refresh_secret_hs256_6_3_7b3';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

interface MockDbUser {
  id: string;
  role: Role;
  securityVersion: number;
  deletedAt: Date | null;
  isOnline: boolean;
}

function createInMemoryRedisCluster() {
  const kv = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const subscribers = new Set<{
    options: { db: number };
    handlers: Map<string, Array<(...args: unknown[]) => void>>;
    subscribe: jest.Mock;
    unsubscribe: jest.Mock;
    quit: jest.Mock;
    disconnect: jest.Mock;
    removeAllListeners: jest.Mock;
    on: jest.Mock;
    emit: (event: string, ...args: unknown[]) => void;
  }>();

  let redisDown = false;

  function makeNode() {
    const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
    const subscriber: any = {
      options: { db: 0 },
      handlers,
      subscribe: jest.fn(async () => {
        if (redisDown) throw new Error('redis subscribe unavailable');
        return 1;
      }),
      unsubscribe: jest.fn(async () => 1),
      quit: jest.fn(async () => 'OK'),
      disconnect: jest.fn(),
      removeAllListeners: jest.fn((ev?: string) => {
        if (ev) handlers.delete(ev);
        else handlers.clear();
      }),
      on: jest.fn((ev: string, cb: (...args: unknown[]) => void): any => {
        const arr = handlers.get(ev) ?? [];
        arr.push(cb);
        handlers.set(ev, arr);
        return subscriber;
      }),
      emit: (ev: string, ...args: unknown[]) => {
        for (const cb of handlers.get(ev) ?? []) {
          cb(...args);
        }
      },
    };
    subscribers.add(subscriber);

    const client = {
      options: { db: 0 },
      set: jest.fn(async (key: string, val: string, ..._args: unknown[]) => {
        if (redisDown) throw new Error('redis down');
        kv.set(key, val);
        return 'OK';
      }),
      get: jest.fn(async (key: string) => {
        if (redisDown) throw new Error('redis down');
        return kv.get(key) ?? null;
      }),
      del: jest.fn(async (...keys: string[]) => {
        if (redisDown) throw new Error('redis down');
        let n = 0;
        for (const key of keys) {
          const hadKv = kv.delete(key);
          const hadSet = sets.delete(key);
          if (hadKv || hadSet) n += 1;
        }
        return n;
      }),
      exists: jest.fn(async (...keys: string[]) => {
        if (redisDown) throw new Error('redis down');
        let n = 0;
        for (const key of keys) {
          if (kv.has(key) || sets.has(key)) n += 1;
        }
        return n;
      }),
      expire: jest.fn(async (_key: string, _seconds: number) => {
        if (redisDown) throw new Error('redis down');
        return 1;
      }),
      sadd: jest.fn(async (key: string, ...members: string[]) => {
        if (redisDown) throw new Error('redis down');
        const s = sets.get(key) ?? new Set<string>();
        let added = 0;
        for (const m of members) {
          if (!s.has(m)) {
            s.add(m);
            added += 1;
          }
        }
        sets.set(key, s);
        return added;
      }),
      srem: jest.fn(async (key: string, ...members: string[]) => {
        if (redisDown) throw new Error('redis down');
        const s = sets.get(key);
        if (!s) return 0;
        let removed = 0;
        for (const m of members) {
          if (s.delete(m)) removed += 1;
        }
        if (s.size === 0) sets.delete(key);
        return removed;
      }),
      scard: jest.fn(async (key: string) => {
        if (redisDown) throw new Error('redis down');
        return sets.get(key)?.size ?? 0;
      }),
      smembers: jest.fn(async (key: string) => {
        if (redisDown) throw new Error('redis down');
        return [...(sets.get(key) ?? new Set<string>())];
      }),
      pipeline: jest.fn(() => {
        const ops: Array<() => Promise<[Error | null, unknown]>> = [];
        const pipe = {
          exists: (key: string) => {
            ops.push(async () => {
              try {
                const n = await client.exists(key);
                return [null, n] as [Error | null, unknown];
              } catch (e) {
                return [e as Error, null];
              }
            });
            return pipe;
          },
          scard: (key: string) => {
            ops.push(async () => {
              try {
                const n = await client.scard(key);
                return [null, n] as [Error | null, unknown];
              } catch (e) {
                return [e as Error, null];
              }
            });
            return pipe;
          },
          exec: async () => {
            const out: Array<[Error | null, unknown]> = [];
            for (const op of ops) out.push(await op());
            return out;
          },
        };
        return pipe;
      }),
      publish: jest.fn(async (channel: string, message: string) => {
        if (redisDown) throw new Error('redis publish down');
        for (const sub of subscribers) {
          sub.emit('message', channel, message);
        }
        return subscribers.size;
      }),
      duplicate: jest.fn(() => subscriber),
    };

    return {
      redisService: { client },
      subscriber,
    };
  }

  return {
    kv,
    sets,
    setRedisDown: (down: boolean) => {
      redisDown = down;
    },
    makeNode,
  };
}

function createFakeSocket(opts: {
  id: string;
  authToken?: unknown;
  authorizationHeader?: string;
  onDisconnect?: (socket: any) => void;
}) {
  const rooms = new Set<string>();
  const emitted: Array<{ event: string; payload: unknown }> = [];
  const roomBroadcasts: Array<{ room: string; event: string; payload: unknown }> = [];

  const socket: any = {
    id: opts.id,
    connected: true,
    disconnected: false,
    data: {},
    rooms,
    emitted,
    roomBroadcasts,
    handshake: {
      auth: opts.authToken !== undefined ? { token: opts.authToken } : {},
      headers: opts.authorizationHeader ? { authorization: opts.authorizationHeader } : {},
    },
    join: jest.fn((room: string) => {
      rooms.add(room);
    }),
    leave: jest.fn((room: string) => {
      rooms.delete(room);
    }),
    emit: jest.fn((event: string, payload: unknown) => {
      emitted.push({ event, payload });
      return true;
    }),
    to: jest.fn((room: string) => ({
      emit: jest.fn((event: string, payload: unknown) => {
        roomBroadcasts.push({ room, event, payload });
      }),
    })),
    disconnect: jest.fn(() => {
      if (socket.disconnected) return socket;
      socket.connected = false;
      socket.disconnected = true;
      opts.onDisconnect?.(socket);
      return socket;
    }),
  };

  return socket;
}

describe('FASE 6.3.7B.3 — ChatGateway, RealtimeHub y seguridad de sesiones WebSocket (SEC-7A-05)', () => {
  const jwt = new JwtService({});

  function buildGatewayReplica(shared: {
    dbUsers: Map<string, MockDbUser>;
    roomMemberships: Map<string, Set<string>>;
    redisNode: ReturnType<ReturnType<typeof createInMemoryRedisCluster>['makeNode']>;
    isDbDown: () => boolean;
  }) {
    const serverSockets = new Map<string, any>();
    const serverBroadcasts: Array<{ event: string; payload: unknown }> = [];
    const roomEmissions: Array<{ target: string; event: string; payload: unknown }> = [];
    const middlewares: Array<(socket: any, next: (err?: Error) => void) => void> = [];

    const mockServer: any = {
      sockets: serverSockets,
      middlewares,
      serverBroadcasts,
      roomEmissions,
      use: jest.fn((fn: (socket: any, next: (err?: Error) => void) => void) => {
        middlewares.push(fn);
        return mockServer;
      }),
      emit: jest.fn((event: string, payload: unknown) => {
        serverBroadcasts.push({ event, payload });
        return true;
      }),
      to: jest.fn((target: string) => ({
        emit: jest.fn((event: string, payload: unknown) => {
          roomEmissions.push({ target, event, payload });
        }),
      })),
      in: jest.fn((target: string) => ({
        disconnectSockets: jest.fn(() => {
          for (const s of serverSockets.values()) {
            if (s.rooms.has(target)) {
              s.disconnect(true);
            }
          }
        }),
      })),
    };

    const usersService = {
      findAuthSecurity: jest.fn(async (userId: string) => {
        if (shared.isDbDown()) {
          throw new Error('postgres connection refused');
        }
        const row = shared.dbUsers.get(userId);
        if (!row || row.deletedAt) return null;
        return {
          id: row.id,
          role: row.role,
          securityVersion: row.securityVersion,
        };
      }),
      setOnline: jest.fn(async (userId: string, online: boolean) => {
        if (shared.isDbDown()) {
          throw new Error('postgres connection refused');
        }
        const row = shared.dbUsers.get(userId);
        if (!row) throw new Error('Record not found');
        row.isOnline = online;
        return row;
      }),
    };

    const chatService = {
      listRoomIdsForUser: jest.fn(async (userId: string) => {
        const list: string[] = [];
        for (const [roomId, members] of shared.roomMemberships.entries()) {
          if (members.has(userId)) list.push(roomId);
        }
        return list;
      }),
      getSummary: jest.fn(async (userId: string) => ({
        unreadMessages: 2,
        unreadNotifications: 1,
        viewerId: userId,
      })),
      assertParticipant: jest.fn(async (roomId: string, userId: string) => {
        const members = shared.roomMemberships.get(roomId);
        if (!members?.has(userId)) {
          throw new ForbiddenException('No perteneces a esta sala');
        }
        return { roomId, userId };
      }),
      sendMessage: jest.fn(async (roomId: string, senderId: string, text?: string) => {
        const members = shared.roomMemberships.get(roomId);
        if (!members?.has(senderId)) {
          throw new ForbiddenException('No perteneces a esta sala');
        }
        return {
          id: 'msg-1',
          roomId,
          senderId,
          body: text ?? '',
          createdAt: new Date().toISOString(),
        };
      }),
      toggleReaction: jest.fn(async (messageId: string, userId: string, emoji: string) => ({
        messageId,
        roomId: 'room-ab',
        reactions: [{ emoji, count: 1, reactedByMe: true }],
        actorId: userId,
      })),
      markRead: jest.fn(async (messageId: string, userId: string, roomId?: string) => ({
        messageId,
        userId,
        roomId: roomId ?? 'room-ab',
      })),
      markRoomRead: jest.fn(async () => ({ ok: true, marked: 3 })),
    };

    const config = {
      get: (k: string, defaultVal?: unknown) => {
        if (k === 'app.nodeEnv') return 'development';
        if (k === 'app.corsOrigins') return '';
        if (k === 'app.url') return 'http://localhost:3000';
        return defaultVal;
      },
      getOrThrow: (k: string) => {
        if (k === 'auth.accessSecret') return ACCESS_SECRET;
        throw new Error(`Missing config ${k}`);
      },
    };

    const realtime = new RealtimeHub();
    const accessRevocation = new AccessRevocationService(shared.redisNode.redisService as any);
    const friendsService = {
      listPresenceRecipientIds: jest.fn(async () => [] as string[]),
      areBlocked: jest.fn(async () => false),
    };
    const emailVerification = {
      requiresVerifiedForWsEvent: jest.fn(() => false),
      assertEmailVerified: jest.fn(async () => undefined),
    };
    const gateway = new ChatGateway(
      jwt,
      config as any,
      chatService as any,
      usersService as any,
      shared.redisNode.redisService as any,
      realtime,
      accessRevocation,
      friendsService as any,
      emailVerification as any,
    );

    accessRevocation.onModuleInit();
    gateway.afterInit(mockServer);
    gateway.onModuleInit();

    async function connectClient(opts: {
      id: string;
      authToken?: unknown;
      authorizationHeader?: string;
    }): Promise<{ accepted: boolean; error?: Error; socket: any }> {
      const socket = createFakeSocket({
        ...opts,
        onDisconnect: (s) => {
          serverSockets.delete(s.id);
          void gateway.handleDisconnect(s);
        },
      });

      for (const mw of middlewares) {
        const mwErr = await new Promise<Error | undefined>((resolve) => {
          mw(socket, (err?: Error) => resolve(err));
        });
        if (mwErr) {
          socket.connected = false;
          socket.disconnected = true;
          return { accepted: false, error: mwErr, socket };
        }
      }

      serverSockets.set(socket.id, socket);
      await gateway.handleConnection(socket);
      return { accepted: !socket.disconnected, socket };
    }

    return {
      gateway,
      realtime,
      accessRevocation,
      usersService,
      chatService,
      friendsService,
      mockServer,
      connectClient,
    };
  }

  async function signAccessToken(
    claims: { sub: string; role?: Role; sv?: number; type?: string },
    expiresIn: `${number}s` | `${number}m` | `-${number}s` = '15m',
    secret = ACCESS_SECRET,
  ) {
    const payload: Record<string, unknown> = {
      sub: claims.sub,
      email: `${claims.sub.slice(0, 6)}@drinkquest.test`,
      role: claims.role ?? Role.USER,
    };
    if (claims.sv !== undefined) payload.sv = claims.sv;
    if (claims.type !== undefined) payload.type = claims.type;
    return jwt.signAsync(payload, {
      secret,
      algorithm: 'HS256',
      expiresIn: expiresIn as any,
    });
  }

  function buildScenario() {
    const dbUsers = new Map<string, MockDbUser>([
      [
        USER_A,
        {
          id: USER_A,
          role: Role.USER,
          securityVersion: 1,
          deletedAt: null,
          isOnline: false,
        },
      ],
      [
        USER_B,
        {
          id: USER_B,
          role: Role.USER,
          securityVersion: 1,
          deletedAt: null,
          isOnline: false,
        },
      ],
    ]);
    const roomMemberships = new Map<string, Set<string>>([
      ['room-ab', new Set([USER_A, USER_B])],
      ['room-b-only', new Set([USER_B])],
    ]);
    const redisCluster = createInMemoryRedisCluster();
    let dbDown = false;

    const replicaA = buildGatewayReplica({
      dbUsers,
      roomMemberships,
      redisNode: redisCluster.makeNode(),
      isDbDown: () => dbDown,
    });

    const replicaB = buildGatewayReplica({
      dbUsers,
      roomMemberships,
      redisNode: redisCluster.makeNode(),
      isDbDown: () => dbDown,
    });

    return {
      dbUsers,
      roomMemberships,
      redisCluster,
      setDbDown: (down: boolean) => {
        dbDown = down;
      },
      replicaA,
      replicaB,
    };
  }

  describe('SEC-7A-10 presencia acotada', () => {
    it('emite presence solo a amigos autorizados (no broadcast global ni desconocidos)', async () => {
      const ctx = buildScenario();
      const emitSpy = jest.spyOn(ctx.replicaA.realtime, 'emitToUser');
      ctx.replicaA.friendsService.listPresenceRecipientIds.mockResolvedValue([USER_B]);

      const tokenA = await signAccessToken({ sub: USER_A, sv: 1, type: undefined });
      const resA = await ctx.replicaA.connectClient({ id: 'sock-a-pres', authToken: tokenA });
      expect(resA.accepted).toBe(true);

      expect(ctx.replicaA.mockServer.serverBroadcasts.filter((b: any) => b.event === 'presence')).toEqual(
        [],
      );
      expect(emitSpy).toHaveBeenCalledWith(USER_A, 'presence', { userId: USER_A, online: true });
      expect(emitSpy).toHaveBeenCalledWith(USER_B, 'presence', { userId: USER_A, online: true });
      emitSpy.mockRestore();
    });

    it('fallo Redis en scard no fuerza offline ni broadcast (fail-closed)', async () => {
      const ctx = buildScenario();
      const emitSpy = jest.spyOn(ctx.replicaA.realtime, 'emitToUser');
      const tokenA = await signAccessToken({ sub: USER_A, sv: 1 });
      const res = await ctx.replicaA.connectClient({ id: 'sock-a-redis', authToken: tokenA });
      expect(res.accepted).toBe(true);
      emitSpy.mockClear();

      ctx.redisCluster.setRedisDown(true);
      res.socket.disconnect();
      await new Promise((r) => setImmediate(r));
      await ctx.replicaA.gateway.handleDisconnect(res.socket);

      expect(ctx.replicaA.mockServer.serverBroadcasts.filter((b: any) => b.event === 'presence')).toEqual(
        [],
      );
      expect(emitSpy).not.toHaveBeenCalledWith(
        expect.anything(),
        'presence',
        expect.objectContaining({ online: false }),
      );
      emitSpy.mockRestore();
    });

    it('SEC-7A-15: presencia Redis con TTL/marcador; multi-dispositivo y disconnect tardío', async () => {
      const ctx = buildScenario();
      const tokenA = await signAccessToken({ sub: USER_A, sv: 1 });
      const a1 = await ctx.replicaA.connectClient({ id: 'sock-a-ttl-1', authToken: tokenA });
      const a2 = await ctx.replicaA.connectClient({ id: 'sock-a-ttl-2', authToken: tokenA });
      expect(a1.accepted).toBe(true);
      expect(a2.accepted).toBe(true);

      const setKey = `online:${USER_A}`;
      expect(ctx.redisCluster.sets.get(setKey)?.has('sock-a-ttl-1')).toBe(true);
      expect(ctx.redisCluster.sets.get(setKey)?.has('sock-a-ttl-2')).toBe(true);
      expect(ctx.redisCluster.kv.get(`online_sock:${USER_A}:sock-a-ttl-1`)).toBe('1');
      expect(ctx.redisCluster.kv.get(`online_sock:${USER_A}:sock-a-ttl-2`)).toBe('1');

      a1.socket.disconnect();
      await ctx.replicaA.gateway.handleDisconnect(a1.socket);
      expect(ctx.redisCluster.sets.get(setKey)?.has('sock-a-ttl-1')).toBe(false);
      expect(ctx.redisCluster.sets.get(setKey)?.has('sock-a-ttl-2')).toBe(true);
      expect(ctx.dbUsers.get(USER_A)!.isOnline).toBe(true);

      // Disconnect tardío del socket ya limpiado no tumba la sesión nueva.
      await ctx.replicaA.gateway.handleDisconnect(a1.socket);
      expect(ctx.redisCluster.sets.get(setKey)?.has('sock-a-ttl-2')).toBe(true);
      expect(ctx.dbUsers.get(USER_A)!.isOnline).toBe(true);
    });

    it('SEC-7A-15: JWT expirado no renueva presencia; limpia timer', async () => {
      const ctx = buildScenario();
      const tokenA = await signAccessToken({ sub: USER_A, sv: 1 });
      const res = await ctx.replicaA.connectClient({ id: 'sock-exp-renew', authToken: tokenA });
      expect(res.accepted).toBe(true);

      const gateway = ctx.replicaA.gateway as any;
      const state = gateway.socketStates.get(res.socket);
      expect(state?.presenceRenewTimer).toBeDefined();

      state.tokenExp = Math.floor(Date.now() / 1000) - 10;
      const redisSet = gateway.redis.client.set as jest.Mock;
      redisSet.mockClear();

      await gateway.renewPresenceSafe(res.socket, state);

      expect(state.presenceRenewTimer).toBeUndefined();
      expect(redisSet).not.toHaveBeenCalled();
    });
  });

  describe('1. Handshake WebSocket antes de aceptar conexión', () => {
    it('acepta handshake válido por auth.token (contrato Android 2.0.6) y por header Bearer', async () => {
      const ctx = buildScenario();
      const tokenA = await signAccessToken({ sub: USER_A, sv: 1 });
      const tokenB = await signAccessToken({ sub: USER_B, sv: 1 });

      const resA = await ctx.replicaA.connectClient({ id: 'sock-a1', authToken: tokenA });
      const resB = await ctx.replicaA.connectClient({
        id: 'sock-b1',
        authorizationHeader: `Bearer ${tokenB}`,
      });

      expect(resA.accepted).toBe(true);
      expect(resB.accepted).toBe(true);
      expect(resA.socket.rooms.has(`user:${USER_A}`)).toBe(true);
      expect(resA.socket.rooms.has('room:room-ab')).toBe(true);
      expect(resA.socket.emitted).toContainEqual({
        event: 'messenger_summary',
        payload: expect.objectContaining({ viewerId: USER_A }),
      });
      expect(ctx.dbUsers.get(USER_A)?.isOnline).toBe(true);
      // SEC-7A-10: sin broadcast global de presencia.
      expect(ctx.replicaA.mockServer.serverBroadcasts).not.toContainEqual(
        expect.objectContaining({ event: 'presence' }),
      );
      expect(ctx.replicaA.friendsService.listPresenceRecipientIds).toHaveBeenCalledWith(USER_A);
    });

    it('rechaza antes de aceptar conexión: sin token, firma inválida, refresh token, sin sv, expirado y revocado', async () => {
      const ctx = buildScenario();
      const wrongSecretToken = await signAccessToken({ sub: USER_A, sv: 1 }, '15m', REFRESH_SECRET);
      const refreshMisused = await signAccessToken({ sub: USER_A, sv: 1, type: 'refresh' });
      const missingSv = await signAccessToken({ sub: USER_A });
      const expiredToken = await signAccessToken({ sub: USER_A, sv: 1 }, '-10s');
      const staleSvToken = await signAccessToken({ sub: USER_A, sv: 0 });

      const cases = [
        await ctx.replicaA.connectClient({ id: 's-no-tok' }),
        await ctx.replicaA.connectClient({ id: 's-bad-hdr', authorizationHeader: 'Basic abc' }),
        await ctx.replicaA.connectClient({ id: 's-bad-sig', authToken: wrongSecretToken }),
        await ctx.replicaA.connectClient({ id: 's-refresh', authToken: refreshMisused }),
        await ctx.replicaA.connectClient({ id: 's-no-sv', authToken: missingSv }),
        await ctx.replicaA.connectClient({ id: 's-exp', authToken: expiredToken }),
        await ctx.replicaA.connectClient({ id: 's-stale-sv', authToken: staleSvToken }),
      ];

      for (const c of cases) {
        expect(c.accepted).toBe(false);
        expect(c.error).toBeInstanceOf(Error);
        expect(c.socket.rooms.size).toBe(0);
      }
      expect(ctx.replicaA.usersService.setOnline).not.toHaveBeenCalled();
      expect(ctx.replicaA.chatService.getSummary).not.toHaveBeenCalled();
    });

    it('rechaza en el motor real Namespace._add de Socket.IO 4.8 emitiendo CONNECT_ERROR sin disparar connection', async () => {
      const ctx = buildScenario();
      const io = new Server();
      const chatNsp = io.of('/chat');
      const connectedSockets: string[] = [];
      chatNsp.on('connection', (s) => connectedSockets.push(s.id));

      ctx.replicaA.gateway.afterInit(chatNsp);

      const staleToken = await signAccessToken({ sub: USER_A, sv: 0 });
      const packets: any[] = [];
      const fakeEngineClient: any = {
        id: 'engine-1',
        conn: { readyState: 'open', protocol: 4, remoteAddress: '127.0.0.1' },
        request: {
          headers: {},
          url: '/socket.io/?EIO=4&transport=websocket',
          connection: { encrypted: false },
        },
        _packet: (pkt: unknown) => packets.push(pkt),
        _remove: jest.fn(),
      };

      await (chatNsp as any)._add(fakeEngineClient, { token: staleToken }, () => {});
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));

      expect(connectedSockets).toHaveLength(0);
      expect(chatNsp.sockets.size).toBe(0);
      // Socket.IO PacketType.CONNECT_ERROR === 4
      expect(packets.some((p) => p?.type === 4 && p?.nsp === '/chat')).toBe(true);
    });

    it('rechaza handshake si la cuenta está en denylist de eliminación o soft-deleted', async () => {
      const ctx = buildScenario();
      const validToken = await signAccessToken({ sub: USER_A, sv: 1 });

      await ctx.replicaA.accessRevocation.markRevoked(USER_A, 60);
      const deniedByRedis = await ctx.replicaA.connectClient({
        id: 's-denylist',
        authToken: validToken,
      });
      expect(deniedByRedis.accepted).toBe(false);

      await ctx.replicaA.accessRevocation.clearRevoked(USER_A);
      ctx.dbUsers.get(USER_A)!.deletedAt = new Date();
      const deniedByDeletedAt = await ctx.replicaA.connectClient({
        id: 's-deleted',
        authToken: validToken,
      });
      expect(deniedByDeletedAt.accepted).toBe(false);
    });
  });

  describe('2. Bloqueo de sockets no autenticados, expirados o revocados en todos los eventos', () => {
    it('impide los 6 eventos a un socket no autenticado sin invocar ChatService', async () => {
      const ctx = buildScenario();
      const rawUnauthSocket = createFakeSocket({ id: 'unauth-raw' });

      await expect(
        ctx.replicaA.gateway.joinRoom(rawUnauthSocket, { roomId: 'room-ab' }),
      ).rejects.toBeInstanceOf(WsException);
      await expect(
        ctx.replicaA.gateway.typing(rawUnauthSocket, { roomId: 'room-ab', typing: true }),
      ).rejects.toBeInstanceOf(WsException);
      await expect(
        ctx.replicaA.gateway.sendMessage(rawUnauthSocket, { roomId: 'room-ab', text: 'hola' }),
      ).rejects.toBeInstanceOf(WsException);
      await expect(
        ctx.replicaA.gateway.toggleReaction(rawUnauthSocket, { messageId: 'm1', emoji: '👍' }),
      ).rejects.toBeInstanceOf(WsException);
      await expect(
        ctx.replicaA.gateway.readMessage(rawUnauthSocket, { messageId: 'm1', roomId: 'room-ab' }),
      ).rejects.toBeInstanceOf(WsException);
      await expect(
        ctx.replicaA.gateway.readRoom(rawUnauthSocket, { roomId: 'room-ab' }),
      ).rejects.toBeInstanceOf(WsException);

      expect(rawUnauthSocket.disconnected).toBe(true);
      expect(ctx.replicaA.chatService.assertParticipant).not.toHaveBeenCalled();
      expect(ctx.replicaA.chatService.sendMessage).not.toHaveBeenCalled();
      expect(ctx.replicaA.chatService.toggleReaction).not.toHaveBeenCalled();
      expect(ctx.replicaA.chatService.markRead).not.toHaveBeenCalled();
      expect(ctx.replicaA.chatService.markRoomRead).not.toHaveBeenCalled();
    });

    it('PostgreSQL es autoridad: aunque Redis Pub/Sub caiga y no llegue disconnect, el siguiente evento rechaza y desconecta el socket revocado', async () => {
      const ctx = buildScenario();
      const token = await signAccessToken({ sub: USER_A, sv: 1 });
      const { accepted, socket } = await ctx.replicaB.connectClient({
        id: 'sock-b-surviving',
        authToken: token,
      });
      expect(accepted).toBe(true);

      // Simulamos caída total de Redis y bump de securityVersion directamente en PostgreSQL
      ctx.redisCluster.setRedisDown(true);
      ctx.dbUsers.get(USER_A)!.securityVersion = 2;

      await expect(
        ctx.replicaB.gateway.sendMessage(socket, { roomId: 'room-ab', text: 'intento post-revoke' }),
      ).rejects.toBeInstanceOf(WsException);

      expect(socket.disconnected).toBe(true);
      expect(ctx.replicaB.chatService.sendMessage).not.toHaveBeenCalled();
    });

    it('rechaza y desconecta en evento si el access JWT expiró después de conectar', async () => {
      const ctx = buildScenario();
      const shortLived = await signAccessToken({ sub: USER_A, sv: 1 }, '1s');
      const { accepted, socket } = await ctx.replicaA.connectClient({
        id: 'sock-expiring',
        authToken: shortLived,
      });
      expect(accepted).toBe(true);

      // Forzamos avance de expiración del estado del token sin esperar 1s real
      socket.data.session.tokenExp = Math.floor(Date.now() / 1000) - 5;

      await expect(
        ctx.replicaA.gateway.readRoom(socket, { roomId: 'room-ab' }),
      ).rejects.toBeInstanceOf(WsException);
      expect(socket.disconnected).toBe(true);
      expect(ctx.replicaA.chatService.markRoomRead).not.toHaveBeenCalled();
    });
  });

  describe('3. Concurrencia de eventos y supresión de respuestas tardías', () => {
    it('serializa ráfaga concurrente en el mismo socket y corta los eventos encolados al revocarse en el primero', async () => {
      const ctx = buildScenario();
      const token = await signAccessToken({ sub: USER_A, sv: 1 });
      const { socket } = await ctx.replicaA.connectClient({ id: 'sock-burst', authToken: token });

      ctx.dbUsers.get(USER_A)!.securityVersion = 2;

      const settled = await Promise.allSettled([
        ctx.replicaA.gateway.sendMessage(socket, { roomId: 'room-ab', text: '1' }),
        ctx.replicaA.gateway.joinRoom(socket, { roomId: 'room-ab' }),
        ctx.replicaA.gateway.typing(socket, { roomId: 'room-ab', typing: true }),
        ctx.replicaA.gateway.toggleReaction(socket, { messageId: 'm1', emoji: '🔥' }),
        ctx.replicaA.gateway.readRoom(socket, { roomId: 'room-ab' }),
      ]);

      expect(settled.every((r) => r.status === 'rejected')).toBe(true);
      expect(socket.disconnected).toBe(true);
      expect(ctx.replicaA.chatService.sendMessage).not.toHaveBeenCalled();
      expect(ctx.replicaA.chatService.assertParticipant).not.toHaveBeenCalled();
      expect(ctx.replicaA.chatService.toggleReaction).not.toHaveBeenCalled();
      expect(ctx.replicaA.chatService.markRoomRead).not.toHaveBeenCalled();
    });

    it('suprime respuesta tardía si la sesión es revocada mientras sendMessage está en vuelo', async () => {
      const ctx = buildScenario();
      const token = await signAccessToken({ sub: USER_A, sv: 1 });
      const { socket } = await ctx.replicaA.connectClient({ id: 'sock-inflight', authToken: token });

      let releaseSend!: () => void;
      let markEnteredSend!: () => void;
      const enteredSend = new Promise<void>((resolve) => {
        markEnteredSend = resolve;
      });
      ctx.replicaA.chatService.sendMessage.mockImplementationOnce(async () => {
        markEnteredSend();
        await new Promise<void>((resolve) => {
          releaseSend = resolve;
        });
        return {
          id: 'msg-late',
          roomId: 'room-ab',
          senderId: USER_A,
          body: 'secreto',
          createdAt: new Date().toISOString(),
        };
      });

      const pendingCall = ctx.replicaA.gateway.sendMessage(socket, {
        roomId: 'room-ab',
        text: 'secreto',
      });

      // Esperamos determinísticamente a que sendMessage esté en vuelo
      await enteredSend;

      // Mientras está en vuelo, llega revocación distribuida por logoutAll (sv -> 2)
      ctx.dbUsers.get(USER_A)!.securityVersion = 2;
      await ctx.replicaB.accessRevocation.forceDisconnect(USER_A, {
        minSecurityVersion: 2,
        reason: 'logout_all',
      });

      expect(socket.disconnected).toBe(true);
      releaseSend();

      await expect(pendingCall).rejects.toBeInstanceOf(WsException);
    });

    it('suprime emisión tardía de messenger_summary si la sesión se revoca en mitad de handleConnection', async () => {
      const ctx = buildScenario();
      const token = await signAccessToken({ sub: USER_A, sv: 1 });

      let releaseSummary!: () => void;
      let markEnteredSummary!: () => void;
      const enteredSummary = new Promise<void>((resolve) => {
        markEnteredSummary = resolve;
      });
      ctx.replicaA.chatService.getSummary.mockImplementationOnce(async (userId: string) => {
        markEnteredSummary();
        await new Promise<void>((resolve) => {
          releaseSummary = resolve;
        });
        return { unreadMessages: 9, unreadNotifications: 4, viewerId: userId };
      });

      const connectingPromise = ctx.replicaA.connectClient({ id: 'sock-mid-conn', authToken: token });
      await enteredSummary;

      // Se revoca la sesión mientras handleConnection espera getSummary
      ctx.dbUsers.get(USER_A)!.securityVersion = 2;
      await ctx.replicaB.accessRevocation.forceDisconnect(USER_A, {
        minSecurityVersion: 2,
        reason: 'password_reset',
      });

      releaseSummary();
      const connRes = await connectingPromise;

      expect(connRes.accepted).toBe(false);
      expect(connRes.socket.disconnected).toBe(true);
      expect(
        connRes.socket.emitted.some((e: { event: string }) => e.event === 'messenger_summary'),
      ).toBe(false);
    });
  });

  describe('4. Revocación distribuida por versión, mensajes repetidos/fuera de orden y nuevo login', () => {
    it('desconecta sockets antiguos en otra réplica sin desconectar una sesión nueva legítima (sv >= minSecurityVersion)', async () => {
      const ctx = buildScenario();
      const oldToken = await signAccessToken({ sub: USER_A, sv: 1 });
      const oldConnA = await ctx.replicaA.connectClient({ id: 'old-a', authToken: oldToken });
      const oldConnB = await ctx.replicaB.connectClient({ id: 'old-b', authToken: oldToken });
      const otherUserConn = await ctx.replicaB.connectClient({
        id: 'user-b-sock',
        authToken: await signAccessToken({ sub: USER_B, sv: 1 }),
      });

      expect(oldConnA.accepted).toBe(true);
      expect(oldConnB.accepted).toBe(true);
      expect(otherUserConn.accepted).toBe(true);

      // El usuario cambia contraseña / re-loginea con sv = 2 ANTES de que llegue un pub/sub repetido o tardío
      ctx.dbUsers.get(USER_A)!.securityVersion = 2;
      const newToken = await signAccessToken({ sub: USER_A, sv: 2 });
      const newConnB = await ctx.replicaB.connectClient({ id: 'new-b-sv2', authToken: newToken });
      expect(newConnB.accepted).toBe(true);

      // Réplica A publica revocación para minSecurityVersion = 2
      await ctx.replicaA.accessRevocation.forceDisconnect(USER_A, {
        minSecurityVersion: 2,
        reason: 'password_change',
      });

      // Sockets viejos (sv = 1) desconectados en ambas réplicas
      expect(oldConnA.socket.disconnected).toBe(true);
      expect(oldConnB.socket.disconnected).toBe(true);

      // Sesión nueva legítima (sv = 2) y sesión de otro usuario (USER_B) siguen conectadas e intactas
      expect(newConnB.socket.disconnected).toBe(false);
      expect(otherUserConn.socket.disconnected).toBe(false);
      expect(ctx.dbUsers.get(USER_A)?.isOnline).toBe(true);
      expect(ctx.redisCluster.sets.get(`online:${USER_A}`)?.has('new-b-sv2')).toBe(true);
      expect(ctx.redisCluster.sets.get(`online:${USER_A}`)?.has('old-b')).toBe(false);

      // La sesión nueva puede seguir emitiendo eventos protegidos
      await expect(
        ctx.replicaB.gateway.joinRoom(newConnB.socket, { roomId: 'room-ab' }),
      ).resolves.toEqual({ ok: true });
    });

    it('es idempotente ante publicaciones repetidas, tardías y fuera de orden en Redis Pub/Sub', async () => {
      const ctx = buildScenario();
      const sV1 = await ctx.replicaB.connectClient({
        id: 's-v1',
        authToken: await signAccessToken({ sub: USER_A, sv: 1 }),
      });
      ctx.dbUsers.get(USER_A)!.securityVersion = 3;
      const sV3 = await ctx.replicaB.connectClient({
        id: 's-v3',
        authToken: await signAccessToken({ sub: USER_A, sv: 3 }),
      });

      expect(sV1.accepted).toBe(true);
      expect(sV3.accepted).toBe(true);

      // Llega primero v=3, luego repetido v=3, luego fuera de orden/tardío v=2
      const msgV3 = JSON.stringify({
        v: 1,
        userId: USER_A,
        minSecurityVersion: 3,
        reason: 'admin_role_change',
        eventId: 'evt-v3-a',
        ts: Date.now(),
      });
      const msgV3Dup = JSON.stringify({
        v: 1,
        userId: USER_A,
        minSecurityVersion: 3,
        reason: 'admin_role_change',
        eventId: 'evt-v3-b',
        ts: Date.now(),
      });
      const msgV2Late = JSON.stringify({
        v: 1,
        userId: USER_A,
        minSecurityVersion: 2,
        reason: 'logout_all',
        eventId: 'evt-v2-late',
        ts: Date.now() - 5000,
      });

      await ctx.redisCluster.makeNode().redisService.client.publish(
        AUTH_FORCE_DISCONNECT_CHANNEL,
        msgV3,
      );
      await ctx.redisCluster.makeNode().redisService.client.publish(
        AUTH_FORCE_DISCONNECT_CHANNEL,
        msgV3Dup,
      );
      await ctx.redisCluster.makeNode().redisService.client.publish(
        AUTH_FORCE_DISCONNECT_CHANNEL,
        msgV2Late,
      );
      await new Promise((r) => setImmediate(r));

      expect(sV1.socket.disconnected).toBe(true);
      expect(sV1.socket.disconnect).toHaveBeenCalledTimes(1);
      expect(sV3.socket.disconnected).toBe(false);
      expect(ctx.dbUsers.get(USER_A)?.isOnline).toBe(true);
    });
  });

  describe('5. Comportamiento seguro ante fallos de Redis y PostgreSQL', () => {
    it('si PostgreSQL cae, falla cerrado (fail-closed) tanto en handshake como en eventos protegidos', async () => {
      const ctx = buildScenario();
      const token = await signAccessToken({ sub: USER_A, sv: 1 });
      const { accepted, socket } = await ctx.replicaA.connectClient({
        id: 'sock-pg-ok',
        authToken: token,
      });
      expect(accepted).toBe(true);

      // Cae PostgreSQL
      ctx.setDbDown(true);

      // 1) Handshake nuevo rechazado fail-closed
      const failedHandshake = await ctx.replicaA.connectClient({
        id: 'sock-pg-down',
        authToken: token,
      });
      expect(failedHandshake.accepted).toBe(false);

      // 2) Evento en socket ya conectado rechazado fail-closed sin ejecutar ChatService
      await expect(
        ctx.replicaA.gateway.sendMessage(socket, { roomId: 'room-ab', text: 'test' }),
      ).rejects.toBeInstanceOf(WsException);
      expect(ctx.replicaA.chatService.sendMessage).not.toHaveBeenCalled();

      // 3) Al recuperarse PostgreSQL, el socket legítimo vuelve a operar normalmente
      ctx.setDbDown(false);
      await expect(
        ctx.replicaA.gateway.sendMessage(socket, { roomId: 'room-ab', text: 'recuperado' }),
      ).resolves.toMatchObject({ body: 'recuperado' });
    });

    it('si Redis cae completamente, PostgreSQL mantiene operativa una sesión válida y bloquea una revocada', async () => {
      const ctx = buildScenario();
      ctx.redisCluster.setRedisDown(true);

      const validToken = await signAccessToken({ sub: USER_A, sv: 1 });
      const staleToken = await signAccessToken({ sub: USER_A, sv: 0 });

      const okConn = await ctx.replicaA.connectClient({ id: 'sock-redis-down-ok', authToken: validToken });
      const badConn = await ctx.replicaA.connectClient({ id: 'sock-redis-down-bad', authToken: staleToken });

      expect(okConn.accepted).toBe(true);
      expect(badConn.accepted).toBe(false);

      await expect(
        ctx.replicaA.gateway.readRoom(okConn.socket, { roomId: 'room-ab' }),
      ).resolves.toEqual({ ok: true, marked: 3 });
    });
  });

  describe('6. Regresión funcional de chat, typing, reacciones, markRead, autorización de sala y presencia', () => {
    it('preserva contratos de join_room, typing, send_message, toggle_reaction, read_message, read_room y presencia multi-dispositivo', async () => {
      const ctx = buildScenario();
      const tokenA = await signAccessToken({ sub: USER_A, sv: 1 });

      const tab1 = await ctx.replicaA.connectClient({ id: 'tab-1', authToken: tokenA });
      const tab2 = await ctx.replicaA.connectClient({ id: 'tab-2', authToken: tokenA });
      expect(tab1.accepted).toBe(true);
      expect(tab2.accepted).toBe(true);

      // join_room autorizado vs sala ajena prohibida
      await expect(
        ctx.replicaA.gateway.joinRoom(tab1.socket, { roomId: 'room-ab' }),
      ).resolves.toEqual({ ok: true });
      await expect(
        ctx.replicaA.gateway.joinRoom(tab1.socket, { roomId: 'room-b-only' }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // typing
      await ctx.replicaA.gateway.typing(tab1.socket, { roomId: 'room-ab', typing: true });
      expect(tab1.socket.roomBroadcasts).toContainEqual({
        room: 'room:room-ab',
        event: 'typing',
        payload: { userId: USER_A, roomId: 'room-ab', typing: true },
      });

      // send_message, toggle_reaction, read_message, read_room
      const sent = await ctx.replicaA.gateway.sendMessage(tab1.socket, {
        roomId: 'room-ab',
        text: 'Hola DrinkQuest',
      });
      expect(sent).toMatchObject({ id: 'msg-1', roomId: 'room-ab', senderId: USER_A });

      const reaction = await ctx.replicaA.gateway.toggleReaction(tab1.socket, {
        messageId: 'msg-1',
        emoji: '🍻',
      });
      expect(reaction).toMatchObject({ messageId: 'msg-1' });

      await expect(
        ctx.replicaA.gateway.readMessage(tab1.socket, { messageId: 'msg-1', roomId: 'room-ab' }),
      ).resolves.toEqual({ ok: true });

      await expect(
        ctx.replicaA.gateway.readRoom(tab1.socket, { roomId: 'room-ab' }),
      ).resolves.toEqual({ ok: true, marked: 3 });

      // Presencia multi-pestaña: cerrar tab1 mantiene online=true porque tab2 sigue activa
      tab1.socket.disconnect();
      await new Promise((r) => setImmediate(r));
      expect(ctx.dbUsers.get(USER_A)?.isOnline).toBe(true);

      // Cerrar tab2 transiciona a online=false de forma limpia e idempotente
      tab2.socket.disconnect();
      await new Promise((r) => setImmediate(r));
      await ctx.replicaA.gateway.handleDisconnect(tab2.socket);
      expect(ctx.dbUsers.get(USER_A)?.isOnline).toBe(false);
      expect(ctx.replicaA.mockServer.serverBroadcasts).not.toContainEqual(
        expect.objectContaining({ event: 'presence' }),
      );
      expect(ctx.replicaA.friendsService.listPresenceRecipientIds).toHaveBeenCalledWith(USER_A);
    });

    it('WsGatewayExceptionFilter traduce ForbiddenException y WsException sin exponer stack traces', () => {
      const filter = new WsGatewayExceptionFilter();
      const emitted: unknown[] = [];
      const fakeClient = { emit: (ev: string, data: unknown) => emitted.push({ ev, data }) };
      const host: any = {
        switchToWs: () => ({
          getClient: () => fakeClient,
          getPattern: () => 'join_room',
        }),
      };

      filter.catch(new ForbiddenException('No perteneces a esta sala'), host);
      filter.catch(new WsException({ code: 'SESSION_REVOKED', message: 'Sesión invalidada' }), host);

      expect(emitted).toEqual([
        {
          ev: 'exception',
          data: { status: 'error', code: 'HTTP_403', message: 'No perteneces a esta sala' },
        },
        {
          ev: 'exception',
          data: { status: 'error', code: 'SESSION_REVOKED', message: 'Sesión invalidada' },
        },
      ]);
    });
  });

  describe('7. Revisión final 6.3.7B.3.1: entrega saliente privada, pérdida de Pub/Sub, expiración inactiva y limpieza sin fugas', () => {
    it('sockets pasivos revocados NO reciben mensajes privados ni read/typing incluso si se perdió el evento Redis Pub/Sub', async () => {
      const ctx = buildScenario();
      const staleTokenA = await signAccessToken({ sub: USER_A, sv: 1 });
      const tokenB = await signAccessToken({ sub: USER_B, sv: 1 });

      const connStaleA = await ctx.replicaA.connectClient({
        id: 'sock-passive-stale-a',
        authToken: staleTokenA,
      });
      const connB = await ctx.replicaA.connectClient({
        id: 'sock-sender-b',
        authToken: tokenB,
      });
      expect(connStaleA.accepted).toBe(true);
      expect(connB.accepted).toBe(true);

      await ctx.replicaA.gateway.joinRoom(connStaleA.socket, { roomId: 'room-ab' });
      await ctx.replicaA.gateway.joinRoom(connB.socket, { roomId: 'room-ab' });
      expect(connStaleA.socket.rooms.has('room:room-ab')).toBe(true);
      expect(connStaleA.socket.rooms.has(`user:${USER_A}`)).toBe(true);

      // Limpiamos el `messenger_summary` inicial legítimo recibido durante handleConnection (sv=1)
      connStaleA.socket.emitted.length = 0;

      // Simulamos pérdida total del mensaje Pub/Sub: `securityVersion` de USER_A sube a 2 en PostgreSQL
      // sin que haya llegado ningún `auth:force_disconnect`, y USER_A también abre una sesión nueva legítima (sv=2).
      ctx.dbUsers.get(USER_A)!.securityVersion = 2;
      const freshTokenA = await signAccessToken({ sub: USER_A, sv: 2 });
      const connFreshA = await ctx.replicaA.connectClient({
        id: 'sock-passive-fresh-a',
        authToken: freshTokenA,
      });
      expect(connFreshA.accepted).toBe(true);
      await ctx.replicaA.gateway.joinRoom(connFreshA.socket, { roomId: 'room-ab' });

      ctx.replicaA.usersService.findAuthSecurity.mockClear();

      // Emitimos mensaje privado + messenger_summary seguidos (como hace ChatService.broadcastMessage)
      ctx.replicaA.realtime.emitToUser(USER_A, 'message', {
        id: 'msg-secret-1',
        body: 'Solo para sesión vigente',
      });
      ctx.replicaA.realtime.emitToUser(USER_A, 'messenger_summary', {
        totalUnread: 1,
      });

      await new Promise((r) => setTimeout(r, 20));

      // Coalescencia: las dos emisiones concurrentes para USER_A compartieron 1 sola consulta PG
      expect(ctx.replicaA.usersService.findAuthSecurity).toHaveBeenCalledTimes(1);

      // El socket pasivo revocado fue expulsado, limpió sus salas y NO recibió ningún evento privado
      expect(connStaleA.socket.disconnected).toBe(true);
      expect(connStaleA.socket.rooms.has(`user:${USER_A}`)).toBe(false);
      expect(connStaleA.socket.rooms.has('room:room-ab')).toBe(false);
      expect(
        connStaleA.socket.emitted.filter(
          (e: { event: string }) => e.event === 'message' || e.event === 'messenger_summary',
        ),
      ).toHaveLength(0);

      // La sesión nueva legítima (sv = 2) SÍ recibió ambos eventos intactos
      expect(connFreshA.socket.disconnected).toBe(false);
      expect(connFreshA.socket.emitted).toContainEqual({
        event: 'message',
        payload: { id: 'msg-secret-1', body: 'Solo para sesión vigente' },
      });
      expect(connFreshA.socket.emitted).toContainEqual({
        event: 'messenger_summary',
        payload: { totalUnread: 1 },
      });

      // También verificamos emitToRoom('read') y typing ante otro socket pasivo obsoleto en la sala
      ctx.dbUsers.get(USER_A)!.securityVersion = 3;
      ctx.replicaA.realtime.emitToRoom('room-ab', 'read', { roomId: 'room-ab', userId: USER_B });
      await new Promise((r) => setTimeout(r, 20));

      expect(connFreshA.socket.disconnected).toBe(true);
      expect(
        connFreshA.socket.emitted.filter((e: { event: string }) => e.event === 'read'),
      ).toHaveLength(0);
      expect(connB.socket.emitted).toContainEqual({
        event: 'read',
        payload: { roomId: 'room-ab', userId: USER_B },
      });
    });

    it('socket inactivo cuyo JWT expira deja de recibir mensajes privados de inmediato, se auto-expulsa por timer y limpia salas/presencia/colas sin fugas', async () => {
      const ctx = buildScenario();
      // Emitimos un JWT con vigencia de solo 1 segundo
      const shortLivedToken = await signAccessToken({ sub: USER_A, sv: 1 }, '1s');

      const conn = await ctx.replicaA.connectClient({
        id: 'sock-idle-expiring',
        authToken: shortLivedToken,
      });
      expect(conn.accepted).toBe(true);
      await ctx.replicaA.gateway.joinRoom(conn.socket, { roomId: 'room-ab' });
      expect(ctx.replicaA.realtime.countActiveSocketsForUser(USER_A)).toBe(1);
      expect(ctx.dbUsers.get(USER_A)?.isOnline).toBe(true);

      // Esperamos a que venza el segundo de vigencia sin que el cliente envíe ningún evento
      await new Promise((r) => setTimeout(r, 1150));

      // Intentamos entregarle un mensaje privado justo tras vencer
      ctx.replicaA.realtime.emitToUser(USER_A, 'message', { id: 'after-exp', body: 'No entregar' });
      await new Promise((r) => setTimeout(r, 20));

      expect(conn.socket.disconnected).toBe(true);
      expect(
        conn.socket.emitted.filter((e: { event: string }) => e.event === 'message'),
      ).toHaveLength(0);
      expect(conn.socket.rooms.has(`user:${USER_A}`)).toBe(false);
      expect(conn.socket.rooms.has('room:room-ab')).toBe(false);
      expect(ctx.replicaA.realtime.countActiveSocketsForUser(USER_A)).toBe(0);
      expect(ctx.dbUsers.get(USER_A)?.isOnline).toBe(false);
      expect((conn.socket.data as any).session).toBeUndefined();

      // onModuleDestroy limpia cualquier estado residual sin dejar timers activos
      ctx.replicaA.gateway.onModuleDestroy();
      ctx.replicaB.gateway.onModuleDestroy();
    });

    it('formato legacy texto plano en Redis (eliminación de cuenta / despliegue gradual) desconecta todos los sockets y limpia presencia', async () => {
      const ctx = buildScenario();
      const t1 = await signAccessToken({ sub: USER_A, sv: 1 });
      const t2 = await signAccessToken({ sub: USER_A, sv: 1 });

      const c1 = await ctx.replicaB.connectClient({ id: 'legacy-del-1', authToken: t1 });
      const c2 = await ctx.replicaB.connectClient({ id: 'legacy-del-2', authToken: t2 });
      expect(c1.accepted).toBe(true);
      expect(c2.accepted).toBe(true);

      // AccountDeletionService o nodo previo publica userId en texto plano sin opciones JSON
      await ctx.replicaA.accessRevocation.forceDisconnect(USER_A);
      await new Promise((r) => setImmediate(r));

      expect(c1.socket.disconnected).toBe(true);
      expect(c2.socket.disconnected).toBe(true);
      expect(c1.socket.rooms.has(`user:${USER_A}`)).toBe(false);
      expect(ctx.dbUsers.get(USER_A)?.isOnline).toBe(false);

      ctx.replicaA.gateway.onModuleDestroy();
      ctx.replicaB.gateway.onModuleDestroy();
    });

    it('barrera post-await suprime el ack al socket revocado en vuelo sin confundirse con rollback de una escritura ya confirmada', async () => {
      const ctx = buildScenario();
      const token = await signAccessToken({ sub: USER_A, sv: 1 });
      const { socket } = await ctx.replicaA.connectClient({
        id: 'sock-inflight-write',
        authToken: token,
      });

      let persistedInDb = false;
      ctx.replicaA.chatService.sendMessage.mockImplementationOnce(async () => {
        // La sesión era válida al entrar al handler; ChatService persiste el mensaje...
        persistedInDb = true;
        // ...y justo antes de devolver el ack al cliente se revoca la sesión
        await ctx.replicaA.accessRevocation.forceDisconnect(USER_A, {
          minSecurityVersion: 2,
          reason: 'logout_all',
        });
        return {
          id: 'msg-committed',
          roomId: 'room-ab',
          senderId: USER_A,
          body: 'en vuelo',
          createdAt: new Date().toISOString(),
        };
      });

      await expect(
        ctx.replicaA.gateway.sendMessage(socket, { roomId: 'room-ab', text: 'en vuelo' }),
      ).rejects.toBeInstanceOf(WsException);

      // La escritura iniciada cuando la sesión era válida ya había confirmado en ChatService,
      // pero el socket revocado fue desconectado y NO recibió el ack de retorno.
      expect(persistedInDb).toBe(true);
      expect(socket.disconnected).toBe(true);

      ctx.replicaA.gateway.onModuleDestroy();
      ctx.replicaB.gateway.onModuleDestroy();
    });
  });

  describe('D.14 — socket.join async (no-floating-promises)', () => {
    it('rechazo de join en reconexión handleConnection → eviction', async () => {
      const ctx = buildScenario();
      const token = await signAccessToken({ sub: USER_A, sv: 1 });
      const res = await ctx.replicaA.connectClient({
        id: 'sock-join-fail',
        authToken: token,
      });
      expect(res.accepted).toBe(true);

      const live = res.socket;
      live.join.mockRejectedValueOnce(new Error('redis_adapter_join_failed'));
      await ctx.replicaA.gateway.handleConnection(live);

      expect(live.disconnected).toBe(true);

      ctx.replicaA.gateway.onModuleDestroy();
      ctx.replicaB.gateway.onModuleDestroy();
    });

    it('join_room await: fallo de join propaga error al cliente', async () => {
      const ctx = buildScenario();
      const token = await signAccessToken({ sub: USER_A, sv: 1 });
      const { socket } = await ctx.replicaA.connectClient({
        id: 'sock-join-room-fail',
        authToken: token,
      });
      expect(socket.disconnected).toBe(false);

      socket.join.mockRejectedValueOnce(new Error('join_room_adapter_down'));

      await expect(
        ctx.replicaA.gateway.joinRoom(socket, { roomId: 'room-ab' }),
      ).rejects.toBeTruthy();

      ctx.replicaA.gateway.onModuleDestroy();
      ctx.replicaB.gateway.onModuleDestroy();
    });

    it('join_room: revocación tras join hace leave y no deja ack OK', async () => {
      const ctx = buildScenario();
      const token = await signAccessToken({ sub: USER_A, sv: 1 });
      const { socket } = await ctx.replicaA.connectClient({
        id: 'sock-join-revoke',
        authToken: token,
      });

      let joinResolved = false;
      socket.join.mockImplementationOnce(async (room: string) => {
        socket.rooms.add(room);
        await ctx.replicaA.accessRevocation.forceDisconnect(USER_A, {
          minSecurityVersion: 2,
          reason: 'logout_all',
        });
        joinResolved = true;
      });

      await expect(
        ctx.replicaA.gateway.joinRoom(socket, { roomId: 'room-ab' }),
      ).rejects.toBeInstanceOf(WsException);

      expect(joinResolved).toBe(true);
      expect(socket.leave).toHaveBeenCalledWith('room:room-ab');
      expect(socket.rooms.has('room:room-ab')).toBe(false);

      ctx.replicaA.gateway.onModuleDestroy();
      ctx.replicaB.gateway.onModuleDestroy();
    });
  });
});
