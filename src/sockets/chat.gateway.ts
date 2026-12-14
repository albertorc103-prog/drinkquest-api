import {
  BadRequestException,
  ForbiddenException,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  UseFilters,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import { Role } from '@prisma/client';
import { Namespace, Server, Socket } from 'socket.io';
import { AccessRevocationService } from '../common/auth/access-revocation.service';
import {
  canonicalSessionUserId,
  ForceDisconnectOptions,
  sessionAuditFingerprint,
  shouldDisconnectSocketForFamily,
} from '../common/auth/session-security.util';
import {
  clearUserOnline,
  markSocketOnline,
  PRESENCE_RENEW_INTERVAL_MS,
  removeSocketOnline,
  renewSocketOnline,
} from '../common/realtime/online-presence.util';
import {
  leaveAllManagedRooms,
  RecipientValidationResult,
  RealtimeHub,
} from '../common/realtime/realtime-hub.service';
import { RedisService } from '../common/redis/redis.service';
import { EmailVerificationAccessService } from '../modules/auth/email-verification-access.service';
import { ChatService } from '../modules/chat/chat.service';
import { FriendsService } from '../modules/friends/friends.service';
import { UsersService } from '../modules/users/users.service';
import {
  JoinRoomDto,
  ReadMessageWsDto,
  ReadRoomDto,
  SendMessageWsDto,
  ToggleReactionWsDto,
  TypingDto,
} from './dto/chat-gateway.dto';
import {
  isAllowedRequestOrigin,
  normalizeRequestOriginHeader,
} from '../common/utils/cors.util';
import { consumeWsEventRateLimitDistributed } from './ws-event-rate-limit.redis';
import {
  groupSocketsForStaleSweep,
  shouldEvictForSecurityVersion,
} from './stale-session-sweep.util';
import { WsGatewayExceptionFilter } from './ws-gateway-exception.filter';

const VALID_ROLES = new Set<string>(Object.values(Role));
const STALE_SESSION_SWEEP_MS = 10_000;
const BEARER_HEADER_REGEX = /^Bearer\s+(\S+)$/i;
const MAX_PENDING_EVENTS_PER_SOCKET = 32;
const MAX_NODE_TIMEOUT_MS = 2_147_483_647;

export interface SocketSessionState {
  userId: string;
  role: Role;
  securityVersion: number;
  /** Familia de sesión del access JWT (`fid`); ausente en tokens legacy. */
  familyId?: string;
  /** Epoch en segundos (`exp` obligatorio del access JWT). */
  tokenExp: number;
  authenticatedAtMs: number;
  revoked: boolean;
  presenceCleaned: boolean;
  pendingEvents: number;
  eventTail: Promise<void>;
  expiryTimer?: ReturnType<typeof setTimeout>;
  /** Renueva TTL de presencia Redis; no es revocación de sesión. */
  presenceRenewTimer?: ReturnType<typeof setInterval>;
}

interface WsHandshakeError extends Error {
  data?: { code: string; message: string };
}

function createWsHandshakeError(code: string, message: string): WsHandshakeError {
  const err = new Error(message) as WsHandshakeError;
  err.data = { code, message };
  return err;
}

/** CORS de Socket.IO se configura en ConfigurableIoAdapter (main.ts) desde CORS_ORIGINS. */
@UseFilters(WsGatewayExceptionFilter)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  }),
)
@WebSocketGateway({ namespace: '/chat' })
export class ChatGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleInit,
    OnModuleDestroy
{
  @WebSocketServer()
  server!: Server | Namespace;

  private readonly logger = new Logger(ChatGateway.name);
  private readonly attachedServers = new WeakSet<object>();
  private readonly socketStates = new WeakMap<Socket, SocketSessionState>();
  private readonly activeStatesBySocketId = new Map<string, { socket: Socket; state: SocketSessionState }>();
  private staleSessionSweepTimer?: ReturnType<typeof setInterval>;
  private staleSessionSweepInFlight: Promise<number> | null = null;
  private staleSessionSweepStopped = false;

  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly chat: ChatService,
    private readonly users: UsersService,
    private readonly redis: RedisService,
    private readonly realtime: RealtimeHub,
    private readonly accessRevocation: AccessRevocationService,
    private readonly friends: FriendsService,
    private readonly emailVerification: EmailVerificationAccessService,
  ) {}

  afterInit(server: Server | Namespace) {
    this.server = server;
    this.attachServerHooks(server);
    this.registerRealtimeSecurityHooks();
  }

  onModuleInit() {
    if (this.server) {
      this.attachServerHooks(this.server);
    }
    this.registerRealtimeSecurityHooks();
    this.accessRevocation.setDisconnectHandler(async (userId, options) => {
      await this.handleDistributedDisconnect(userId, options);
    });
    if (process.env.NODE_ENV !== 'test') {
      this.startStaleSessionSweep();
    }
  }

  onModuleDestroy() {
    this.staleSessionSweepStopped = true;
    if (this.staleSessionSweepTimer) {
      clearInterval(this.staleSessionSweepTimer);
      this.staleSessionSweepTimer = undefined;
    }
    this.staleSessionSweepInFlight = null;
    for (const { state } of this.activeStatesBySocketId.values()) {
      this.clearExpiryTimer(state);
    }
    this.activeStatesBySocketId.clear();
    this.realtime.clearAllTrackedSockets();
    this.realtime.setRecipientSessionValidator(null);
    this.realtime.setSocketEvictor(null);
  }

  private registerRealtimeSecurityHooks(): void {
    this.realtime.setSocketEvictor(async (socket, reason) => {
      await this.evictRevokedSocket(socket, reason);
    });
    this.realtime.setRecipientSessionValidator(async (userId) => {
      return this.validateRecipientSessionState(userId);
    });
  }

  private async validateRecipientSessionState(
    userId: string,
  ): Promise<RecipientValidationResult> {
    if (await this.accessRevocation.isRevoked(userId)) {
      return { valid: false };
    }
    try {
      const dbUser = await this.users.findAuthSecurity(userId);
      if (!dbUser) {
        return { valid: false };
      }
      const role = (dbUser.role ?? Role.USER) as Role;
      if (!VALID_ROLES.has(role)) {
        return { valid: false };
      }
      return { valid: true, securityVersion: dbUser.securityVersion };
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'ws_outbound_db_unavailable',
          userIdHash: sessionAuditFingerprint(userId),
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
      return 'unavailable';
    }
  }

  private attachServerHooks(server: Server | Namespace) {
    if (!server || typeof server !== 'object') return;
    this.realtime.setServer(server);
    if (this.attachedServers.has(server)) return;
    this.attachedServers.add(server);

    if (typeof (server as { use?: unknown }).use === 'function') {
      server.use((client: Socket, next: (err?: Error) => void) => {
        void this.handleHandshakeMiddleware(client, next);
      });
    }
  }

  /**
   * Middleware de handshake Socket.IO: autentica y valida cuenta activa + `securityVersion`
   * contra PostgreSQL ANTES de aceptar la conexión en `/chat`.
   */
  async handleHandshakeMiddleware(
    client: Socket,
    next: (err?: Error) => void,
  ): Promise<void> {
    try {
      const handshakeOrigin = this.resolveHandshakeOrigin(client);
      const nodeEnv = this.config.get<string>('app.nodeEnv', 'development');
      const corsOriginsRaw = this.config.get<string>('app.corsOrigins', '');
      const publicUrl = this.config.get<string>('app.url', '');
      if (
        !isAllowedRequestOrigin(handshakeOrigin, nodeEnv, corsOriginsRaw, publicUrl)
      ) {
        next(createWsHandshakeError('CORS_ORIGIN_DENIED', 'Origen no permitido'));
        return;
      }

      const state = await this.authenticateSocketHandshake(client);
      this.bindSocketState(client, state);
      next();
    } catch (err) {
      this.clearClientAuthData(client);
      const handshakeErr =
        err instanceof Error && 'data' in err
          ? (err as WsHandshakeError)
          : createWsHandshakeError('UNAUTHORIZED', 'No autorizado');
      next(handshakeErr);
    }
  }

  async handleConnection(client: Socket) {
    let state = this.socketStates.get(client);
    try {
      // Defensa en profundidad si `handleConnection` se invoca sin pasar por `server.use`.
      if (!state) {
        state = await this.authenticateSocketHandshake(client);
        this.bindSocketState(client, state);
      } else {
        await this.revalidateSocketSession(client, 'connection_post_handshake');
      }

      if (!this.isSocketAlive(client, state)) {
        await this.evictRevokedSocket(client, 'closed_during_handshake');
        return;
      }

      this.realtime.registerSocket(client, {
        userId: state.userId,
        securityVersion: state.securityVersion,
        familyId: state.familyId,
        tokenExp: state.tokenExp,
      });
      this.scheduleSocketExpiryTimer(client, state);

      // Socket.IO 4 + adapter Redis: join() puede devolver Promise — await obligatorio.
      await this.joinManagedRoom(client, `user:${state.userId}`);
      await this.joinManagedRoom(
        client,
        `user_sv:${state.userId}:${state.securityVersion}`,
      );
      if (state.familyId) {
        await this.joinManagedRoom(
          client,
          `user_fid:${state.userId}:${state.familyId}`,
        );
      }

      await this.users.setOnline(state.userId, true);

      try {
        await markSocketOnline(this.redis.client, state.userId, client.id);
        this.schedulePresenceRenewTimer(client, state);
      } catch (redisErr) {
        this.logger.warn(
          JSON.stringify({
            event: 'ws_presence_redis_sadd_failed',
            userIdHash: sessionAuditFingerprint(state.userId),
            error: redisErr instanceof Error ? redisErr.message : 'unknown',
          }),
        );
      }

      const roomIds = await this.chat.listRoomIdsForUser(state.userId);
      if (!this.isSocketAlive(client, state)) {
        await this.cleanupSocketPresenceIdempotent(client, state);
        return;
      }

      for (const roomId of roomIds) {
        await this.joinManagedRoom(client, `room:${roomId}`);
      }

      await this.emitAuthorizedPresence(state.userId, true);

      const summary = await this.chat.getSummary(state.userId);
      if (!this.isSocketAlive(client, state)) {
        await this.cleanupSocketPresenceIdempotent(client, state);
        return;
      }

      client.emit('messenger_summary', summary);
    } catch {
      await this.evictRevokedSocket(client, 'connection_setup_failed');
    }
  }

  async handleDisconnect(client: Socket) {
    const state = this.resolveSocketState(client);
    if (state) {
      this.clearExpiryTimer(state);
    }
    leaveAllManagedRooms(client);
    if (client?.id) {
      this.realtime.unregisterSocket(client.id);
      this.activeStatesBySocketId.delete(client.id);
    }
    this.socketStates.delete(client);
    if (state) {
      await this.cleanupSocketPresenceIdempotent(client, state);
    }
    if (client?.data && typeof client.data === 'object') {
      client.data.session = undefined;
    }
  }

  @SubscribeMessage('join_room')
  async joinRoom(@ConnectedSocket() client: Socket, @MessageBody() body: JoinRoomDto) {
    return this.executeProtectedEvent(client, 'join_room', async (state) => {
      const roomId = body.roomId;
      try {
        await this.chat.assertParticipant(roomId, state.userId);
      } catch {
        throw new ForbiddenException('No perteneces a esta sala');
      }
      this.assertStillActivePostAwait(client, state);
      await this.joinManagedRoom(client, `room:${roomId}`);
      // Revocación durante await join: no dejar membresía huérfana ni ack OK.
      try {
        this.assertStillActivePostAwait(client, state);
      } catch (err) {
        try {
          await client.leave(`room:${roomId}`);
        } catch {
          // best-effort leave; la eviction/cleanup posterior cubre el resto
        }
        throw err;
      }
      return { ok: true };
    });
  }

  @SubscribeMessage('typing')
  async typing(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: TypingDto,
  ) {
    return this.executeProtectedEvent(client, 'typing', async (state) => {
      const roomId = body.roomId;
      try {
        await this.chat.assertParticipant(roomId, state.userId);
      } catch {
        throw new ForbiddenException('No perteneces a esta sala');
      }
      const canBroadcast = await this.realtime.purgeStaleSocketsInRoom(roomId, client.id);
      this.assertStillActivePostAwait(client, state);
      if (!canBroadcast) return;
      client.to(`room:${roomId}`).emit('typing', {
        userId: state.userId,
        roomId,
        typing: body.typing,
      });
    });
  }

  @SubscribeMessage('send_message')
  async sendMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: SendMessageWsDto,
  ) {
    return this.executeProtectedEvent(client, 'send_message', async (state) => {
      const message = await this.chat.sendMessage(
        body.roomId,
        state.userId,
        body.text,
        body.imageUrl,
        undefined,
        undefined,
        body.replyToId,
      );
      this.assertStillActivePostAwait(client, state);
      return message;
    });
  }

  @SubscribeMessage('toggle_reaction')
  async toggleReaction(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: ToggleReactionWsDto,
  ) {
    return this.executeProtectedEvent(client, 'toggle_reaction', async (state) => {
      const result = await this.chat.toggleReaction(body.messageId, state.userId, body.emoji);
      this.assertStillActivePostAwait(client, state);
      return result;
    });
  }

  @SubscribeMessage('read_message')
  async readMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: ReadMessageWsDto,
  ) {
    return this.executeProtectedEvent(client, 'read_message', async (state) => {
      await this.chat.markRead(body.messageId, state.userId, body.roomId);
      this.assertStillActivePostAwait(client, state);
      return { ok: true };
    });
  }

  @SubscribeMessage('read_room')
  async readRoom(@ConnectedSocket() client: Socket, @MessageBody() body: ReadRoomDto) {
    return this.executeProtectedEvent(client, 'read_room', async (state) => {
      const result = await this.chat.markRoomRead(body.roomId, state.userId);
      this.assertStillActivePostAwait(client, state);
      return result;
    });
  }

  private extractBearerToken(client: Socket): string {
    const rawAuthToken = client?.handshake?.auth?.token;
    if (typeof rawAuthToken === 'string' && rawAuthToken.trim().length > 0) {
      const trimmed = rawAuthToken.trim();
      const bearerMatch = BEARER_HEADER_REGEX.exec(trimmed);
      return bearerMatch ? bearerMatch[1] : trimmed;
    }

    const rawHeader = client?.handshake?.headers?.authorization;
    if (typeof rawHeader === 'string') {
      const match = BEARER_HEADER_REGEX.exec(rawHeader.trim());
      if (match?.[1]) {
        return match[1];
      }
    }

    return '';
  }

  private async authenticateSocketHandshake(client: Socket): Promise<SocketSessionState> {
    const token = this.extractBearerToken(client);
    if (!token) {
      this.logger.warn(
        JSON.stringify({
          event: 'ws_handshake_rejected',
          reason: 'missing_token',
        }),
      );
      throw createWsHandshakeError('UNAUTHORIZED', 'Token de autenticación requerido');
    }

    let payload: {
      sub?: unknown;
      sv?: unknown;
      exp?: unknown;
      role?: unknown;
      type?: unknown;
      fid?: unknown;
    };
    try {
      payload = await this.jwt.verifyAsync(token, {
        secret: this.config.getOrThrow<string>('auth.accessSecret'),
        algorithms: ['HS256'],
        ignoreExpiration: false,
      });
    } catch (err) {
      const expired = err instanceof Error && err.name === 'TokenExpiredError';
      this.logger.warn(
        JSON.stringify({
          event: 'ws_handshake_rejected',
          reason: expired ? 'token_expired' : 'invalid_jwt',
        }),
      );
      throw createWsHandshakeError(
        expired ? 'TOKEN_EXPIRED' : 'UNAUTHORIZED',
        expired ? 'Sesión expirada' : 'Token inválido',
      );
    }

    if (
      payload?.type === 'refresh' ||
      typeof payload?.sub !== 'string' ||
      !payload.sub.trim() ||
      typeof payload.sv !== 'number' ||
      !Number.isInteger(payload.sv) ||
      payload.sv < 0 ||
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      payload.exp * 1000 <= Date.now()
    ) {
      this.logger.warn(
        JSON.stringify({
          event: 'ws_handshake_rejected',
          reason: 'invalid_claims',
        }),
      );
      throw createWsHandshakeError('UNAUTHORIZED', 'Credenciales de sesión inválidas');
    }

    const userId = canonicalSessionUserId(payload.sub);
    if (!userId) {
      throw createWsHandshakeError('UNAUTHORIZED', 'Credenciales de sesión inválidas');
    }

    if (await this.accessRevocation.isRevoked(userId)) {
      this.logger.warn(
        JSON.stringify({
          event: 'ws_handshake_rejected',
          reason: 'account_revoked_denylist',
          userIdHash: sessionAuditFingerprint(userId),
        }),
      );
      throw createWsHandshakeError('SESSION_REVOKED', 'Sesión revocada');
    }

    const familyId =
      typeof payload.fid === 'string' && payload.fid.trim()
        ? payload.fid.trim().toLowerCase()
        : undefined;

    if (familyId) {
      if (await this.accessRevocation.isSessionRevoked(familyId)) {
        this.logger.warn(
          JSON.stringify({
            event: 'ws_handshake_rejected',
            reason: 'session_family_revoked',
            userIdHash: sessionAuditFingerprint(userId),
            familyIdHash: sessionAuditFingerprint(familyId),
          }),
        );
        throw createWsHandshakeError('SESSION_REVOKED', 'Sesión revocada');
      }
    }

    let user: { id: string; role?: Role; securityVersion: number } | null;
    try {
      user = await this.users.findAuthSecurity(userId);
    } catch (dbErr) {
      this.logger.warn(
        JSON.stringify({
          event: 'ws_handshake_db_unavailable',
          userIdHash: sessionAuditFingerprint(userId),
          error: dbErr instanceof Error ? dbErr.message : 'unknown',
        }),
      );
      throw createWsHandshakeError(
        'SERVICE_UNAVAILABLE',
        'No se pudo verificar el estado de la sesión',
      );
    }

    if (!user || user.securityVersion !== payload.sv) {
      this.logger.warn(
        JSON.stringify({
          event: 'ws_handshake_rejected',
          reason: !user ? 'user_not_found' : 'security_version_mismatch',
          userIdHash: sessionAuditFingerprint(userId),
        }),
      );
      throw createWsHandshakeError('SESSION_REVOKED', 'Sesión invalidada');
    }

    const effectiveRole = (user.role ?? payload.role ?? Role.USER) as Role;
    if (!VALID_ROLES.has(effectiveRole)) {
      this.logger.warn(
        JSON.stringify({
          event: 'ws_handshake_rejected',
          reason: 'invalid_role',
          userIdHash: sessionAuditFingerprint(userId),
        }),
      );
      throw createWsHandshakeError('FORBIDDEN', 'Rol de cuenta no autorizado');
    }

    return {
      userId: canonicalSessionUserId(user.id),
      role: effectiveRole,
      securityVersion: user.securityVersion,
      ...(familyId ? { familyId } : {}),
      tokenExp: payload.exp,
      authenticatedAtMs: Date.now(),
      revoked: false,
      presenceCleaned: false,
      pendingEvents: 0,
      eventTail: Promise.resolve(),
    };
  }

  private async executeProtectedEvent<T>(
    client: Socket,
    eventName: string,
    handler: (state: SocketSessionState) => Promise<T>,
  ): Promise<T> {
    const state = this.socketStates.get(client);
    if (!client || !state || !this.isSocketAlive(client, state)) {
      await this.evictRevokedSocket(client, `unauthenticated_event:${eventName}`);
      throw new WsException({
        code: 'UNAUTHORIZED',
        message: 'Sesión no autenticada o revocada',
      });
    }

    const rateLimit = await consumeWsEventRateLimitDistributed(
      this.redis.client,
      state.userId,
      eventName,
    );
    if (!rateLimit.allowed) {
      throw new WsException({
        code: 'RATE_LIMITED',
        message: 'Demasiados eventos en la ventana de tiempo',
        retryAfterMs: rateLimit.retryAfterMs,
      });
    }

    // Renovación oportunista de presencia (TTL); no afecta revocación sv/fid.
    void this.renewPresenceSafe(client, state);

    if (state.pendingEvents >= MAX_PENDING_EVENTS_PER_SOCKET) {
      throw new WsException({
        code: 'RATE_LIMITED',
        message: 'Demasiados eventos simultáneos en la sesión',
      });
    }

    state.pendingEvents += 1;
    const previous = state.eventTail;
    let release!: () => void;
    state.eventTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    try {
      await previous;
      await this.revalidateSocketSession(client, eventName);
      if (this.emailVerification.requiresVerifiedForWsEvent(eventName)) {
        await this.emailVerification.assertEmailVerified(state.userId, state.role);
      }
      const result = await handler(state);
      this.assertStillActivePostAwait(client, state);
      return result;
    } finally {
      state.pendingEvents = Math.max(0, state.pendingEvents - 1);
      release();
    }
  }

  private async revalidateSocketSession(client: Socket, context: string): Promise<SocketSessionState> {
    const state = this.socketStates.get(client);
    if (!state || !this.isSocketAlive(client, state)) {
      await this.evictRevokedSocket(client, `socket_inactive:${context}`);
      throw new WsException({
        code: 'SESSION_REVOKED',
        message: 'Sesión no autenticada o revocada',
      });
    }

    if (!Number.isFinite(state.tokenExp) || state.tokenExp * 1000 <= Date.now()) {
      await this.evictRevokedSocket(client, `token_expired:${context}`);
      throw new WsException({
        code: 'TOKEN_EXPIRED',
        message: 'Sesión expirada',
      });
    }

    if (await this.accessRevocation.isRevoked(state.userId)) {
      await this.evictRevokedSocket(client, `denylist_revoked:${context}`);
      throw new WsException({
        code: 'SESSION_REVOKED',
        message: 'Sesión revocada',
      });
    }

    if (state.familyId && (await this.accessRevocation.isSessionRevoked(state.familyId))) {
      await this.evictRevokedSocket(client, `session_family_revoked:${context}`);
      throw new WsException({
        code: 'SESSION_REVOKED',
        message: 'Sesión revocada',
      });
    }

    let dbUser: { id: string; role?: Role; securityVersion: number } | null;
    try {
      dbUser = await this.users.findAuthSecurity(state.userId);
    } catch (dbErr) {
      // Fail-closed: ante indisponibilidad de PostgreSQL no se ejecuta ningún evento protegido.
      this.logger.warn(
        JSON.stringify({
          event: 'ws_event_db_unavailable',
          context,
          userIdHash: sessionAuditFingerprint(state.userId),
          error: dbErr instanceof Error ? dbErr.message : 'unknown',
        }),
      );
      throw new WsException({
        code: 'SERVICE_UNAVAILABLE',
        message: 'No se pudo verificar el estado de la sesión',
      });
    }

    const effectiveRole = (dbUser?.role ?? state.role) as Role;
    if (!dbUser || dbUser.securityVersion !== state.securityVersion || !VALID_ROLES.has(effectiveRole)) {
      await this.evictRevokedSocket(client, `security_version_mismatch:${context}`);
      throw new WsException({
        code: 'SESSION_REVOKED',
        message: 'Sesión invalidada',
      });
    }

    state.role = effectiveRole;
    if (client.data && typeof client.data === 'object') {
      client.data.role = effectiveRole;
    }
    return state;
  }

  /**
   * Une el socket a una sala gestionada. Con Redis adapter, `join` es async;
   * fallos suben al caller (connection → eviction; join_room → error WS).
   */
  private async joinManagedRoom(client: Socket, room: string): Promise<void> {
    await client.join(room);
  }

  private assertStillActivePostAwait(client: Socket, state: SocketSessionState): void {
    // Nota arquitectónica: esta barrera suprime respuestas ack, uniones a salas y emisiones
    // tardías hacia un socket cuya sesión fue revocada o expiró mientras la operación estaba en vuelo;
    // NO constituye un rollback transaccional de escrituras que ya hubieran hecho COMMIT en PostgreSQL.
    if (
      !this.isSocketAlive(client, state) ||
      !Number.isFinite(state.tokenExp) ||
      state.tokenExp * 1000 <= Date.now()
    ) {
      throw new WsException({
        code: 'SESSION_REVOKED',
        message: 'Sesión invalidada durante la operación',
      });
    }
  }

  private isSocketAlive(client: Socket | undefined, state: SocketSessionState | undefined): boolean {
    if (!client || !state) return false;
    if (state.revoked) return false;
    if ((client.data as { sessionRevoked?: boolean } | undefined)?.sessionRevoked === true) {
      state.revoked = true;
      return false;
    }
    if (client.disconnected === true || client.connected === false) {
      return false;
    }
    return true;
  }

  private bindSocketState(client: Socket, state: SocketSessionState): void {
    this.socketStates.set(client, state);
    if (client?.id) {
      this.activeStatesBySocketId.set(client.id, { socket: client, state });
    }
    if (!client.data || typeof client.data !== 'object') {
      (client as { data: Record<string, unknown> }).data = {};
    }
    client.data.userId = state.userId;
    client.data.securityVersion = state.securityVersion;
    client.data.familyId = state.familyId;
    client.data.role = state.role;
    client.data.sessionRevoked = false;
    client.data.session = state;
  }

  private scheduleSocketExpiryTimer(client: Socket, state: SocketSessionState): void {
    this.clearExpiryTimer(state);
    if (!Number.isFinite(state.tokenExp)) return;
    const delayMs = Math.min(
      Math.max(0, state.tokenExp * 1000 - Date.now()),
      MAX_NODE_TIMEOUT_MS,
    );
    const timer = setTimeout(() => {
      void this.evictRevokedSocket(client, 'token_expired_idle');
    }, delayMs);
    timer.unref?.();
    state.expiryTimer = timer;
  }

  private schedulePresenceRenewTimer(client: Socket, state: SocketSessionState): void {
    this.clearPresenceRenewTimer(state);
    const timer = setInterval(() => {
      void this.renewPresenceSafe(client, state);
    }, PRESENCE_RENEW_INTERVAL_MS);
    timer.unref?.();
    state.presenceRenewTimer = timer;
  }

  private async renewPresenceSafe(
    client: Socket,
    state: SocketSessionState,
  ): Promise<void> {
    // Solo sesiones autenticadas vigentes: vivo + JWT no expirado.
    // Familias/sv revocados marcan `state.revoked` → isSocketAlive false.
    if (
      !this.isSocketAlive(client, state) ||
      !client.id ||
      !Number.isFinite(state.tokenExp) ||
      state.tokenExp * 1000 <= Date.now()
    ) {
      this.clearPresenceRenewTimer(state);
      return;
    }
    try {
      await renewSocketOnline(this.redis.client, state.userId, client.id);
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'ws_presence_redis_renew_failed',
          userIdHash: sessionAuditFingerprint(state.userId),
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
  }

  private clearExpiryTimer(state: SocketSessionState | undefined): void {
    if (state?.expiryTimer) {
      clearTimeout(state.expiryTimer);
      state.expiryTimer = undefined;
    }
  }

  private clearPresenceRenewTimer(state: SocketSessionState | undefined): void {
    if (state?.presenceRenewTimer) {
      clearInterval(state.presenceRenewTimer);
      state.presenceRenewTimer = undefined;
    }
  }

  private clearClientAuthData(client: Socket | undefined): void {
    if (!client) return;
    const state = this.socketStates.get(client);
    this.clearExpiryTimer(state);
    this.clearPresenceRenewTimer(state);
    this.socketStates.delete(client);
    leaveAllManagedRooms(client);
    if (client.id) {
      this.activeStatesBySocketId.delete(client.id);
      this.realtime.unregisterSocket(client.id);
    }
    if (client.data && typeof client.data === 'object') {
      client.data.userId = undefined;
      client.data.securityVersion = undefined;
      client.data.role = undefined;
      client.data.sessionRevoked = true;
      client.data.session = undefined;
    }
  }

  private resolveSocketState(client: Socket | undefined): SocketSessionState | undefined {
    if (!client) return undefined;
    const mapped = this.socketStates.get(client);
    if (mapped) return mapped;
    const fallbackUserId = canonicalSessionUserId(
      (client.data as { userId?: string } | undefined)?.userId ?? '',
    );
    if (!fallbackUserId) return undefined;
    return {
      userId: fallbackUserId,
      role: ((client.data as { role?: Role } | undefined)?.role ?? Role.USER) as Role,
      securityVersion:
        (client.data as { securityVersion?: number } | undefined)?.securityVersion ?? 0,
      tokenExp: 0,
      authenticatedAtMs: 0,
      revoked: true,
      presenceCleaned: false,
      pendingEvents: 0,
      eventTail: Promise.resolve(),
    };
  }

  private async evictRevokedSocket(client: Socket | undefined, reason: string): Promise<void> {
    if (!client) return;
    const state = this.socketStates.get(client);
    if (state) {
      state.revoked = true;
      this.clearExpiryTimer(state);
    }
    if (client.data && typeof client.data === 'object') {
      client.data.sessionRevoked = true;
    }
    leaveAllManagedRooms(client);
    if (client.id) {
      this.realtime.unregisterSocket(client.id);
      this.activeStatesBySocketId.delete(client.id);
    }
    this.socketStates.delete(client);

    if (state) {
      await this.cleanupSocketPresenceIdempotent(client, state);
    }

    const alreadyClosed = client.disconnected === true || client.connected === false;
    if (!alreadyClosed && typeof client.disconnect === 'function') {
      this.logger.warn(
        JSON.stringify({
          event: 'ws_socket_evicted',
          reason,
          userIdHash: state ? sessionAuditFingerprint(state.userId) : 'unauthenticated',
        }),
      );
      client.disconnect(true);
    }
  }

  private async handleDistributedDisconnect(
    rawUserId: string,
    options?: ForceDisconnectOptions,
  ): Promise<void> {
    const userId = canonicalSessionUserId(rawUserId);
    if (!userId) return;

    const minSv = options?.minSecurityVersion;
    const targetFamilyId =
      typeof options?.familyId === 'string' && options.familyId.trim()
        ? options.familyId.trim().toLowerCase()
        : undefined;
    const matchingEntries: Array<{ socket: Socket; state: SocketSessionState }> = [];

    for (const entry of this.activeStatesBySocketId.values()) {
      if (entry.state.userId !== userId) continue;
      if (minSv !== undefined && !(entry.state.securityVersion < minSv)) continue;
      if (!shouldDisconnectSocketForFamily(entry.state.familyId, targetFamilyId)) continue;
      entry.state.revoked = true;
      matchingEntries.push(entry);
    }

    const disconnectedIds = this.realtime.disconnectUser(userId, options);
    for (const socketId of disconnectedIds) {
      this.activeStatesBySocketId.delete(socketId);
    }

    if (minSv !== undefined || targetFamilyId !== undefined) {
      // Revocación acotada (securityVersion y/o familia): no tumba presencia de otras sesiones.
      for (const { socket, state } of matchingEntries) {
        this.activeStatesBySocketId.delete(socket.id);
        await this.cleanupSocketPresenceIdempotent(socket, state);
      }
      await this.sweepStaleSessions();
      if (matchingEntries.length === 0 && disconnectedIds.length > 0) {
        try {
          for (const socketId of disconnectedIds) {
            await removeSocketOnline(this.redis.client, userId, socketId);
          }
        } catch (err) {
          this.logger.warn(
            JSON.stringify({
              event: 'ws_presence_redis_srem_failed',
              userIdHash: sessionAuditFingerprint(userId),
              error: err instanceof Error ? err.message : 'unknown',
            }),
          );
        }
        await this.reconcileOfflineIfNoSocketsRemain(userId);
      }
      return;
    }

    // Revocación total (eliminación de cuenta / formato legacy sin versión).
    for (const { state } of matchingEntries) {
      state.presenceCleaned = true;
      this.clearPresenceRenewTimer(state);
    }
    try {
      await clearUserOnline(this.redis.client, userId);
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'ws_presence_redis_del_failed',
          userIdHash: sessionAuditFingerprint(userId),
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
    if (matchingEntries.length > 0 || disconnectedIds.length > 0) {
      await this.markUserOfflineSafe(userId);
    }
  }

  private startStaleSessionSweep(): void {
    if (this.staleSessionSweepTimer) return;
    this.staleSessionSweepTimer = setInterval(() => {
      void this.sweepStaleSessions();
    }, STALE_SESSION_SWEEP_MS);
    this.staleSessionSweepTimer.unref?.();
  }

  /**
   * Cierra sockets cuya sesión ya no es vigente aunque se haya perdido Pub/Sub.
   * Conserva sesiones cuya securityVersion y familia siguen válidas.
   */
  async sweepStaleSessions(): Promise<number> {
    if (this.staleSessionSweepStopped) return 0;
    if (this.staleSessionSweepInFlight) return this.staleSessionSweepInFlight;
    this.staleSessionSweepInFlight = this.runStaleSessionSweep().finally(() => {
      this.staleSessionSweepInFlight = null;
    });
    return this.staleSessionSweepInFlight;
  }

  private async runStaleSessionSweep(): Promise<number> {
    let evicted = 0;
    const refs = [...this.activeStatesBySocketId.entries()].map(([socketId, entry]) => ({
      socketId,
      userId: entry.state.userId,
      familyId: entry.state.familyId,
      securityVersion: entry.state.securityVersion,
      revoked: entry.state.revoked,
    }));
    const groups = groupSocketsForStaleSweep(refs);
    const revokedFamilies = new Set<string>();

    for (const familyId of groups.familyIds) {
      if (this.staleSessionSweepStopped) return evicted;
      try {
        if (await this.accessRevocation.isSessionRevoked(familyId)) {
          revokedFamilies.add(familyId);
        }
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: 'ws_stale_session_sweep_family_failed',
            familyIdHash: sessionAuditFingerprint(familyId),
            error: err instanceof Error ? err.message : 'unknown',
          }),
        );
      }
    }

    for (const familyId of revokedFamilies) {
      for (const ref of groups.byFamily.get(familyId) ?? []) {
        const live = this.activeStatesBySocketId.get(ref.socketId);
        if (!live) continue;
        await this.evictRevokedSocket(live.socket, 'sweep_session_family_revoked');
        evicted += 1;
      }
    }

    for (const userId of groups.userIds) {
      if (this.staleSessionSweepStopped) return evicted;
      let currentVersion: number | null;
      try {
        const dbUser = await this.users.findAuthSecurity(userId);
        currentVersion = dbUser ? dbUser.securityVersion : null;
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: 'ws_stale_session_sweep_failed',
            userIdHash: sessionAuditFingerprint(userId),
            error: err instanceof Error ? err.message : 'unknown',
          }),
        );
        continue;
      }
      for (const ref of groups.byUser.get(userId) ?? []) {
        const live = this.activeStatesBySocketId.get(ref.socketId);
        if (!live || live.state.revoked) continue;
        if (shouldEvictForSecurityVersion(live.state.securityVersion, currentVersion)) {
          await this.evictRevokedSocket(live.socket, 'sweep_security_version_mismatch');
          evicted += 1;
        }
      }
    }
    return evicted;
  }

  private async cleanupSocketPresenceIdempotent(
    client: Socket,
    state: SocketSessionState,
  ): Promise<void> {
    if (state.presenceCleaned) return;
    state.presenceCleaned = true;
    this.clearPresenceRenewTimer(state);

    const userId = state.userId;
    if (!userId) return;

    if (client?.id) {
      try {
        await removeSocketOnline(this.redis.client, userId, client.id);
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: 'ws_presence_redis_srem_failed',
            userIdHash: sessionAuditFingerprint(userId),
            error: err instanceof Error ? err.message : 'unknown',
          }),
        );
      }
    }

    await this.reconcileOfflineIfNoSocketsRemain(userId);
  }

  private async reconcileOfflineIfNoSocketsRemain(userId: string): Promise<void> {
    const localRemaining = this.realtime.countActiveSocketsForUser(userId);
    if (localRemaining > 0) {
      return;
    }

    try {
      const stillInRedis = await this.redis.client.scard(`online:${userId}`);
      if (Number(stillInRedis) === 0) {
        await this.markUserOfflineSafe(userId);
      }
    } catch (err) {
      // Fail-closed: sin Redis no afirmamos offline (evita tumbar sesión nueva en otra réplica).
      // Expiración de presencia ≠ revocación de sesión.
      this.logger.warn(
        JSON.stringify({
          event: 'ws_presence_redis_scard_failed',
          userIdHash: sessionAuditFingerprint(userId),
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
  }

  private async markUserOfflineSafe(userId: string): Promise<void> {
    // Revalidar: una sesión nueva puede haber ganado la carrera tras el scard.
    if (this.realtime.countActiveSocketsForUser(userId) > 0) {
      return;
    }
    try {
      const stillInRedis = await this.redis.client.scard(`online:${userId}`);
      if (Number(stillInRedis) > 0) {
        return;
      }
    } catch {
      return;
    }

    try {
      await this.users.setOnline(userId, false);
    } catch {
      // Si el usuario fue eliminado físicamente (hard-delete), setOnline puede lanzar P2025; se ignora de forma segura.
    }
    await this.emitAuthorizedPresence(userId, false);
  }

  /**
   * SEC-7A-10: presencia solo a amigos no bloqueados (+ multi-dispositivo del propio user).
   * Sin broadcast global. `emitToUser` revalida destinatarios (sv / revocación).
   */
  private async emitAuthorizedPresence(userId: string, online: boolean): Promise<void> {
    const payload = { userId, online };
    // Otras pestañas/dispositivos del mismo usuario.
    this.realtime.emitToUser(userId, 'presence', payload);
    try {
      const recipients = await this.friends.listPresenceRecipientIds(userId);
      for (const recipientId of recipients) {
        this.realtime.emitToUser(recipientId, 'presence', payload);
      }
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'ws_presence_recipients_failed',
          userIdHash: sessionAuditFingerprint(userId),
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
  }

  private resolveHandshakeOrigin(client: Socket): string | undefined {
    return normalizeRequestOriginHeader(client.handshake?.headers?.origin);
  }

  private requireNonEmptyString(value: unknown, field: string): string {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new BadRequestException(`El campo ${field} es obligatorio`);
    }
    return value.trim();
  }
}
