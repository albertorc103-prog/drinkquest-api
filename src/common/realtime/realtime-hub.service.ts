import { Injectable } from '@nestjs/common';
import type { Namespace, Server, Socket } from 'socket.io';
import {
  canonicalSessionUserId,
  ForceDisconnectOptions,
  shouldDisconnectSocketForFamily,
  shouldDisconnectSocketForVersion,
} from '../auth/session-security.util';

export interface TrackedSocketMeta {
  socket: Socket;
  userId: string;
  securityVersion: number;
  familyId?: string;
  tokenExp?: number;
}

export type RecipientValidationResult =
  | { valid: true; securityVersion: number }
  | { valid: false }
  | 'unavailable';

export type RecipientSessionValidator = (
  userId: string,
) => Promise<RecipientValidationResult>;

export type SocketEvictor = (socket: Socket, reason: string) => void | Promise<void>;

type SocketServerLike = Server | Namespace;

/**Abandona todas las salas de aplicación (`user:*`, `user_sv:*`, `room:*`) preservando solo el sid interno si aplica. */
export function leaveAllManagedRooms(socket: Socket | undefined): void {
  if (!socket || typeof socket.leave !== 'function') return;
  const rooms = (socket as { rooms?: Set<string> }).rooms;
  if (!rooms || !(rooms instanceof Set)) return;
  for (const room of [...rooms]) {
    if (room === socket.id) continue;
    try {
      void socket.leave(room);
    } catch {
      // ignore teardown errors
    }
  }
}

/** Puente para emitir eventos Socket.IO y revocar sockets desde servicios REST sin acoplar al gateway. */
@Injectable()
export class RealtimeHub {
  private server: SocketServerLike | null = null;
  private readonly trackedSockets = new Map<string, TrackedSocketMeta>();
  private recipientValidator: RecipientSessionValidator | null = null;
  private socketEvictor: SocketEvictor | null = null;
  private readonly inflightValidations = new Map<
    string,
    Promise<RecipientValidationResult>
  >();

  setServer(server: SocketServerLike) {
    this.server = server;
  }

  setRecipientSessionValidator(validator: RecipientSessionValidator | null): void {
    this.recipientValidator = validator;
  }

  setSocketEvictor(evictor: SocketEvictor | null): void {
    this.socketEvictor = evictor;
  }

  registerSocket(
    socket: Socket,
    meta: { userId: string; securityVersion: number; familyId?: string; tokenExp?: number },
  ): void {
    if (!socket?.id) return;
    const userId = canonicalSessionUserId(meta.userId);
    if (!userId) return;
    const familyId =
      typeof meta.familyId === 'string' && meta.familyId.trim()
        ? meta.familyId.trim().toLowerCase()
        : undefined;
    this.trackedSockets.set(socket.id, {
      socket,
      userId,
      securityVersion: meta.securityVersion,
      ...(familyId ? { familyId } : {}),
      tokenExp: meta.tokenExp,
    });
  }

  unregisterSocket(socketId: string): void {
    if (!socketId) return;
    this.trackedSockets.delete(socketId);
  }

  clearAllTrackedSockets(): void {
    this.trackedSockets.clear();
    this.inflightValidations.clear();
  }

  countActiveSocketsForUser(userId: string): number {
    const canonical = canonicalSessionUserId(userId);
    if (!canonical) return 0;
    let count = 0;
    const nowMs = Date.now();
    for (const [socketId, entry] of this.trackedSockets.entries()) {
      if (
        entry.socket.disconnected ||
        entry.socket.connected === false ||
        (entry.socket.data as { sessionRevoked?: boolean } | undefined)?.sessionRevoked === true
      ) {
        this.trackedSockets.delete(socketId);
        continue;
      }
      if (entry.tokenExp !== undefined && entry.tokenExp * 1000 <= nowMs) {
        this.evictEntry(socketId, entry, 'token_expired_sweep');
        continue;
      }
      if (entry.userId === canonical) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Emite un evento privado al usuario validando previamente expiración y vigencia
   * de `securityVersion` de los sockets receptores locales (protege ante pérdida de Pub/Sub
   * o expiración de JWT en sockets inactivos).
   */
  emitToUser(userId: string, event: string, payload: unknown) {
    const canonical = canonicalSessionUserId(userId);
    if (!canonical) return;

    // Compatibilidad con pruebas unitarias de servicios que inyectan un mock de Server sin ChatGateway.
    if (!this.recipientValidator && this.trackedSockets.size === 0) {
      this.server?.to(`user:${canonical}`).emit(event, payload);
      return;
    }

    const candidates = this.collectLiveUserEntries(canonical);
    if (candidates.length === 0) {
      return;
    }

    if (!this.recipientValidator) {
      for (const entry of candidates) {
        entry.socket.emit(event, payload);
      }
      return;
    }

    void this.deliverVerifiedToUser(canonical, candidates, event, payload);
  }

  /**
   * Emite un evento a los miembros activos de una sala tras purgar sockets expirados o revocados
   * (incluyendo validación en PostgreSQL ante posible pérdida previa de Redis Pub/Sub).
   */
  emitToRoom(roomId: string, event: string, payload: unknown) {
    if (!roomId) return;

    if (!this.recipientValidator && this.trackedSockets.size === 0) {
      this.server?.to(`room:${roomId}`).emit(event, payload);
      return;
    }

    void this.deliverVerifiedToRoom(roomId, event, payload);
  }

  /**
   * Purga de una sala todos los sockets locales cuyo JWT haya expirado o cuya sesión
   * haya sido revocada en PostgreSQL antes de difundir eventos efímeros (p. ej. `typing`).
   */
  async purgeStaleSocketsInRoom(roomId: string, excludeSocketId?: string): Promise<boolean> {
    const targetRoom = `room:${roomId}`;
    const entriesInRoom = this.collectLiveRoomEntries(targetRoom, excludeSocketId);
    if (entriesInRoom.length === 0) {
      return true;
    }
    if (!this.recipientValidator) {
      return true;
    }

    const byUser = new Map<string, TrackedSocketMeta[]>();
    for (const entry of entriesInRoom) {
      const list = byUser.get(entry.userId) ?? [];
      list.push(entry);
      byUser.set(entry.userId, list);
    }

    for (const [uid, entries] of byUser.entries()) {
      const check = await this.validateRecipientCoalesced(uid);
      if (check === 'unavailable') {
        // Fail-closed: si no podemos verificar destinatarios en PG, no difundimos a la sala.
        return false;
      }
      if (!check.valid) {
        for (const entry of entries) {
          this.evictEntry(entry.socket.id, entry, 'outbound_recipient_revoked');
        }
        continue;
      }
      for (const entry of entries) {
        if (entry.securityVersion !== check.securityVersion) {
          this.evictEntry(entry.socket.id, entry, 'outbound_recipient_sv_mismatch');
        }
      }
    }
    return true;
  }

  emitGlobal(event: string, payload: unknown) {
    this.server?.emit(event, payload);
  }

  /**
   * Desconecta sockets activos del usuario de manera idempotente y limpia sus salas.
   *
   * - Si `options.minSecurityVersion` está definido, desconecta únicamente sockets con
   *   `securityVersion < minSecurityVersion`, preservando intactas sesiones nuevas legítimas
   *   con `securityVersion >= minSecurityVersion`.
   * - Si `options.familyId` está definido, desconecta únicamente sockets de esa familia.
   * - Si ninguno está definido, desconecta todos los sockets del usuario.
   *
   * @returns IDs de los sockets efectivamente desconectados en esta llamada.
   */
  disconnectUser(userId: string, options?: ForceDisconnectOptions): string[] {
    const canonical = canonicalSessionUserId(userId);
    if (!canonical) return [];

    const minSv = options?.minSecurityVersion;
    const targetFamilyId =
      typeof options?.familyId === 'string' && options.familyId.trim()
        ? options.familyId.trim().toLowerCase()
        : undefined;
    const candidates = new Map<
      string,
      { socket: Socket; sv: number | undefined; familyId?: string }
    >();

    for (const [socketId, entry] of this.trackedSockets.entries()) {
      if (entry.userId === canonical) {
        candidates.set(socketId, {
          socket: entry.socket,
          sv: entry.securityVersion,
          familyId: entry.familyId,
        });
      }
    }

    const serverSockets = this.getServerSocketsMap();
    if (serverSockets) {
      for (const [socketId, socket] of serverSockets.entries()) {
        if (candidates.has(socketId)) continue;
        const dataUserId = canonicalSessionUserId(
          (socket.data as { userId?: string } | undefined)?.userId ?? '',
        );
        if (dataUserId === canonical) {
          const dataSv =
            (socket.data as { session?: { securityVersion?: number }; securityVersion?: number })
              ?.session?.securityVersion ??
            (socket.data as { securityVersion?: number })?.securityVersion;
          const dataFid =
            (socket.data as { session?: { familyId?: string }; familyId?: string })?.session
              ?.familyId ?? (socket.data as { familyId?: string })?.familyId;
          candidates.set(socketId, { socket, sv: dataSv, familyId: dataFid });
        }
      }
    }

    const disconnectedIds: string[] = [];

    for (const [socketId, { socket, sv, familyId }] of candidates.entries()) {
      if (!shouldDisconnectSocketForVersion(sv, minSv)) {
        continue;
      }
      if (!shouldDisconnectSocketForFamily(familyId, targetFamilyId)) {
        continue;
      }

      this.trackedSockets.delete(socketId);
      this.markSocketRevokedAndLeaveRooms(socket);

      const alreadyClosed = socket.disconnected === true || socket.connected === false;
      if (!alreadyClosed && typeof socket.disconnect === 'function') {
        socket.disconnect(true);
        disconnectedIds.push(socketId);
      }
    }

    // Revocación incondicional de toda la cuenta (sin filtro de versión ni familia).
    if (
      minSv === undefined &&
      targetFamilyId === undefined &&
      typeof this.server?.in === 'function'
    ) {
      this.server.in(`user:${canonical}`).disconnectSockets(true);
      if (userId !== canonical) {
        this.server.in(`user:${userId}`).disconnectSockets(true);
      }
    }

    return disconnectedIds;
  }

  /**
   * Expulsa sockets locales cuya `securityVersion` ya no coincide con la versión vigente.
   * Conserva sesiones cuya versión sigue siendo la actual.
   */
  disconnectStaleSecurityVersions(userId: string, currentSecurityVersion: number): string[] {
    const canonical = canonicalSessionUserId(userId);
    if (!canonical || !Number.isInteger(currentSecurityVersion) || currentSecurityVersion < 0) {
      return [];
    }
    const disconnectedIds: string[] = [];
    for (const [socketId, entry] of [...this.trackedSockets.entries()]) {
      if (entry.userId !== canonical) continue;
      if (entry.securityVersion === currentSecurityVersion) continue;
      this.evictEntry(socketId, entry, 'stale_security_version');
      disconnectedIds.push(socketId);
    }
    return disconnectedIds;
  }

  listTrackedUserIds(): string[] {
    return [...new Set([...this.trackedSockets.values()].map((entry) => entry.userId))];
  }

  private collectLiveUserEntries(canonicalUserId: string): TrackedSocketMeta[] {
    const nowMs = Date.now();
    const valid: TrackedSocketMeta[] = [];
    for (const [socketId, entry] of this.trackedSockets.entries()) {
      if (entry.userId !== canonicalUserId) continue;
      if (!this.isEntryLocallyUsable(socketId, entry, nowMs)) continue;
      valid.push(entry);
    }
    return valid;
  }

  private collectLiveRoomEntries(
    roomKey: string,
    excludeSocketId?: string,
  ): TrackedSocketMeta[] {
    const nowMs = Date.now();
    const valid: TrackedSocketMeta[] = [];
    for (const [socketId, entry] of this.trackedSockets.entries()) {
      if (excludeSocketId && socketId === excludeSocketId) continue;
      if (!this.isEntryLocallyUsable(socketId, entry, nowMs)) continue;
      const rooms = (entry.socket as { rooms?: Set<string> }).rooms;
      if (rooms instanceof Set && rooms.has(roomKey)) {
        valid.push(entry);
      }
    }
    return valid;
  }

  private isEntryLocallyUsable(
    socketId: string,
    entry: TrackedSocketMeta,
    nowMs: number,
  ): boolean {
    if (
      entry.socket.disconnected ||
      entry.socket.connected === false ||
      (entry.socket.data as { sessionRevoked?: boolean } | undefined)?.sessionRevoked === true
    ) {
      this.trackedSockets.delete(socketId);
      leaveAllManagedRooms(entry.socket);
      return false;
    }
    const tokenExp =
      (entry.socket.data as { session?: { tokenExp?: number } } | undefined)?.session?.tokenExp ??
      entry.tokenExp;
    if (tokenExp !== undefined && (!Number.isFinite(tokenExp) || tokenExp * 1000 <= nowMs)) {
      this.evictEntry(socketId, entry, 'outbound_token_expired');
      return false;
    }
    return true;
  }

  private async deliverVerifiedToUser(
    canonicalUserId: string,
    initialCandidates: TrackedSocketMeta[],
    event: string,
    payload: unknown,
  ): Promise<void> {
    const check = await this.validateRecipientCoalesced(canonicalUserId);
    if (check === 'unavailable') {
      return;
    }
    if (!check.valid) {
      for (const entry of initialCandidates) {
        this.evictEntry(entry.socket.id, entry, 'outbound_user_revoked');
      }
      return;
    }

    const nowMs = Date.now();
    for (const entry of initialCandidates) {
      if (!this.isEntryLocallyUsable(entry.socket.id, entry, nowMs)) {
        continue;
      }
      if (entry.securityVersion !== check.securityVersion) {
        this.evictEntry(entry.socket.id, entry, 'outbound_user_sv_mismatch');
        continue;
      }
      entry.socket.emit(event, payload);
    }
  }

  private async deliverVerifiedToRoom(
    roomId: string,
    event: string,
    payload: unknown,
  ): Promise<void> {
    const canBroadcast = await this.purgeStaleSocketsInRoom(roomId);
    if (!canBroadcast) return;

    const roomKey = `room:${roomId}`;
    const verifiedRecipients = this.collectLiveRoomEntries(roomKey);
    for (const entry of verifiedRecipients) {
      entry.socket.emit(event, payload);
    }
  }

  private validateRecipientCoalesced(
    canonicalUserId: string,
  ): Promise<RecipientValidationResult> {
    if (!this.recipientValidator) {
      return Promise.resolve('unavailable');
    }
    const existing = this.inflightValidations.get(canonicalUserId);
    if (existing) return existing;

    const promise = Promise.resolve()
      .then(() => this.recipientValidator!(canonicalUserId))
      .catch((): RecipientValidationResult => 'unavailable')
      .finally(() => {
        this.inflightValidations.delete(canonicalUserId);
      });

    this.inflightValidations.set(canonicalUserId, promise);
    return promise;
  }

  private evictEntry(socketId: string, entry: TrackedSocketMeta, reason: string): void {
    this.trackedSockets.delete(socketId);
    this.markSocketRevokedAndLeaveRooms(entry.socket);
    if (this.socketEvictor) {
      void Promise.resolve(this.socketEvictor(entry.socket, reason)).catch(() => {
        // ignore eviction callback errors
      });
      return;
    }
    const alreadyClosed = entry.socket.disconnected === true || entry.socket.connected === false;
    if (!alreadyClosed && typeof entry.socket.disconnect === 'function') {
      entry.socket.disconnect(true);
    }
  }

  private markSocketRevokedAndLeaveRooms(socket: Socket): void {
    if (socket.data && typeof socket.data === 'object') {
      (socket.data as Record<string, unknown>).sessionRevoked = true;
      const sessionObj = (socket.data as { session?: { revoked?: boolean } }).session;
      if (sessionObj && typeof sessionObj === 'object') {
        sessionObj.revoked = true;
      }
    }
    leaveAllManagedRooms(socket);
  }

  private getServerSocketsMap(): Map<string, Socket> | null {
    if (!this.server) return null;
    const maybeSockets = (this.server as unknown as { sockets?: unknown }).sockets;
    if (maybeSockets instanceof Map) {
      return maybeSockets as Map<string, Socket>;
    }
    if (
      maybeSockets &&
      typeof maybeSockets === 'object' &&
      (maybeSockets as { sockets?: unknown }).sockets instanceof Map
    ) {
      return (maybeSockets as { sockets: Map<string, Socket> }).sockets;
    }
    return null;
  }
}
