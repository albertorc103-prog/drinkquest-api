import {
  WS_EVENT_RATE_LIMITS,
  consumeWsEventRateLimit,
  resetWsEventRateLimitStoreForTests,
} from './ws-event-rate-limit.util';

describe('ws-event-rate-limit.util (SEC-7A-14)', () => {
  beforeEach(() => {
    resetWsEventRateLimitStoreForTests();
  });

  it('rechaza ráfaga por encima del límite', () => {
    const limit = WS_EVENT_RATE_LIMITS.typing;
    const base = 1_700_000_000_000;
    for (let i = 0; i < limit; i += 1) {
      expect(consumeWsEventRateLimit('user-a', 'typing', base + i).allowed).toBe(true);
    }
    const blocked = consumeWsEventRateLimit('user-a', 'typing', base + limit);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
  });

  it('recupera cuota tras deslizar la ventana', () => {
    const limit = WS_EVENT_RATE_LIMITS.join_room;
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < limit; i += 1) {
      consumeWsEventRateLimit('user-a', 'join_room', t0 + i);
    }
    expect(consumeWsEventRateLimit('user-a', 'join_room', t0 + limit).allowed).toBe(false);
    const afterWindow = t0 + 60_001;
    expect(consumeWsEventRateLimit('user-a', 'join_room', afterWindow).allowed).toBe(true);
  });

  it('usuarios independientes no comparten bucket', () => {
    const limit = WS_EVENT_RATE_LIMITS.send_message;
    const t = 1_700_000_100_000;
    for (let i = 0; i < limit; i += 1) {
      consumeWsEventRateLimit('user-a', 'send_message', t + i);
    }
    expect(consumeWsEventRateLimit('user-a', 'send_message', t + limit).allowed).toBe(false);
    expect(consumeWsEventRateLimit('user-b', 'send_message', t + limit).allowed).toBe(true);
  });

  it('poda buckets vacíos en cada consumo aunque el mapa no supere MAX_MAP_ENTRIES', () => {
    const t0 = 1_700_000_300_000;
    consumeWsEventRateLimit('user-stale', 'typing', t0);
    const afterWindow = t0 + 60_001;
    expect(consumeWsEventRateLimit('user-fresh', 'typing', afterWindow).allowed).toBe(true);
    // Misma clave reutilizable tras ventana sin esperar a llenar el mapa.
    expect(consumeWsEventRateLimit('user-stale', 'typing', afterWindow).allowed).toBe(true);
  });

  it('poda entradas expiradas al superar el tamaño máximo del mapa', () => {
    const t = 1_700_000_200_000;
    for (let i = 0; i < 10_200; i += 1) {
      consumeWsEventRateLimit(`user-${i}`, 'read_message', t);
    }
    expect(consumeWsEventRateLimit('user-new', 'read_message', t + 1).allowed).toBe(true);
  });

  it('mismo userId en “sockets” distintos comparte contador (clave user:event)', () => {
    const limit = WS_EVENT_RATE_LIMITS.toggle_reaction;
    const t = 1_700_000_400_000;
    for (let i = 0; i < limit; i += 1) {
      // Simula N conexiones: misma clave de usuario
      expect(consumeWsEventRateLimit('shared-user', 'toggle_reaction', t + i).allowed).toBe(true);
    }
    expect(consumeWsEventRateLimit('shared-user', 'toggle_reaction', t + limit).allowed).toBe(
      false,
    );
  });

  it('alternar eventos no evade el límite del evento saturado', () => {
    const typingLimit = WS_EVENT_RATE_LIMITS.typing;
    const t = 1_700_000_500_000;
    for (let i = 0; i < typingLimit; i += 1) {
      consumeWsEventRateLimit('user-a', 'typing', t + i);
    }
    expect(consumeWsEventRateLimit('user-a', 'typing', t + typingLimit).allowed).toBe(false);
    // Otro evento sigue disponible
    expect(consumeWsEventRateLimit('user-a', 'join_room', t + typingLimit).allowed).toBe(true);
    // Typing sigue bloqueado
    expect(consumeWsEventRateLimit('user-a', 'typing', t + typingLimit + 1).allowed).toBe(false);
  });

  it('rechazo no consume hit adicional (sin side-effect de conteo)', () => {
    const limit = WS_EVENT_RATE_LIMITS.join_room;
    const t = 1_700_000_600_000;
    for (let i = 0; i < limit; i += 1) {
      consumeWsEventRateLimit('user-a', 'join_room', t + i);
    }
    const firstBlock = consumeWsEventRateLimit('user-a', 'join_room', t + limit);
    const secondBlock = consumeWsEventRateLimit('user-a', 'join_room', t + limit + 1);
    expect(firstBlock.allowed).toBe(false);
    expect(secondBlock.allowed).toBe(false);
    // Tras ventana, exactamente 1 permitido (hits no crecieron con rechazos)
    expect(consumeWsEventRateLimit('user-a', 'join_room', t + 60_001).allowed).toBe(true);
  });
});