# FASE 6.3.7D.4 / D.4.1 — Protección contra abuso de endpoints (`SEC-7A-14`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7D.4.1` — Cierre adversarial + commit local  
**Hallazgo:** `SEC-7A-14`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `b80e67b34175172018cf1c9defd6a57acd79cbd8`  
**Android:** `2.0.6` / `16` — revisión solo lectura; sin cambios de cliente  
**Estado:** **CIERRE LOCAL AUTORIZADO** — commit exclusivo SEC-7A-14; sin migrate / merge / push / deploy.

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7d4-backend-20261207-214710\` |
| Bundle SHA-256 | `6C317E6C95700E12542E456E9F7D2D42BA7C590C8B45654A3079F13BECE1EFAA` |
| HEAD | `b80e67b` |
| Extra | FCM migrate, TOCTOU R2, `TRUST_PROXY_HOPS`, D.1/D.2/D.3 preservados |

---

## 2. Revisión adversarial HTTP (D.4.1)

| Control | Resultado |
|---------|-----------|
| Sin `@SkipThrottle` injustificado en escrituras Feed | **PASS** — Skip solo en GET; writes sin skip |
| Límites efectivos vía `AppThrottlerGuard` | **PASS** — APP_GUARD global; trackers IP + `user:<sub>` |
| Identidad de cuota desde JWT autenticado | **PASS** — `tryValidatedAccessUserId` (Bearer HS256 / `req.user.sub`) |
| Rotación de sesión no reinicia límites | **PASS** — misma `sub` → mismo tracker cuenta (D.1) |
| Múltiples dispositivos comparten límite por usuario | **PASS** — tracker `user:<sub>` compartido |
| HTTP 429 sin efectos secundarios (no mata sesión) | **PASS** — ThrottlerException → 429; Android `ApiException.RateLimited` |
| Límites independientes D.1 preservados | **PASS** — sin cambios a guard/storage |
| DTO D.2 y verificación D.3 preservados | **PASS** — `@RequireVerifiedEmail` intacto en writes sociales |
| Exenciones GET justificadas; lecturas costosas acotadas | **PASS** — list/trending/likes/comments Skip; home concurrente Android |
| Health / webhooks Stripe compatibles | **PASS** — Health `120/min`; Stripe firmado bajo global `300/min` |
| Operaciones protectoras no bloqueadas innecesariamente | **PASS** — delete propio `20/min`; block/reports sin endurecer de más |
| Bypass rutas alternativas Feed | **PASS** — `remove` y `removeViaPost` ambos throttled `20/min` |

---

## 3. Revisión adversarial WebSocket (D.4.1)

| Control | Resultado |
|---------|-----------|
| Rate limit por usuario y evento | **PASS** — clave `userId:eventName`, ventana 60 s |
| Reconexión / cambio de socket no reinicia | **PASS** — store in-memory por userId, no por socket id |
| Sesiones simultáneas comparten límites | **PASS** — mismo userId satura juntos |
| Limpieza de contadores expirados | **PASS** — prune por ventana + cap `MAX_MAP_ENTRIES=10_000` |
| Sin crecimiento ilimitado de memoria | **PASS** — poda LRU al exceder mapa; buckets vacíos eliminados |
| Protección antes de operaciones costosas | **PASS** — `consumeWsEventRateLimit` antes de revalidate/handler |
| Sin side-effects al exceder | **PASS** — rechazo no hace push; no consume hit extra |
| Rechazo efectivo en handshake | **PASS** — `CORS_ORIGIN_DENIED` si Origin no allowlist |
| Polling / WS / upgrade | **PASS** — middleware `server.use` + origin en handshake |
| Android sin Origin compatible | **PASS** — Origin ausente/vacío → permitido |
| Revocación `sv` / `fid` intacta | **PASS** — sin cambios al camino de eviction |
| Evasión HTTP↔WS / eventos distintos | **Mitigado** — canales independientes (esperado); por evento no evade el saturado; dual-channel residual → D.7 |

**Corrección en alcance:** prune no debe borrar el bucket activo vacío antes del `push` (`retainEmptyKey` + prune post-allow).

---

## 4. Matriz límites definitivos

### HTTP Feed

| Endpoint | Límite (60 s) | Notas |
|----------|---------------|-------|
| GET list/trending/likes/comments | Skip | Exención justificada (home) |
| POST posts | **8** | |
| POST comments | **25** | |
| POST like / likeComment | **60** c/u | |
| POST share | **15** | |
| DELETE / POST delete propio | **20** | Protectora usable |

### HTTP Chat / otros

| Endpoint | Límite |
|----------|--------|
| POST messages | 60/min (sin cambio) |
| POST reactions | **60/min** (alineado) |
| Friends block / reports | 30 / 10 (sin cambio) |
| Health | 120/min |
| Stripe webhook | global 300/min + firma |

### WebSocket `/chat`

| Evento | Límite / userId / 60 s |
|--------|-------------------------|
| Concurrencia | ≤32/socket (preservado) |
| `typing` | **30** |
| `send_message` / `toggle_reaction` | **60** |
| `join_room` | **20** |
| `read_message` / `read_room` | **120** |
| Handshake Origin | allowlist; sin Origin → OK (Android) |

---

## 5. Archivos del commit SEC-7A-14

### Nuevos

- `src/sockets/ws-event-rate-limit.util.ts` (+ spec adversaria)
- `src/modules/feed/feed-throttle.security.spec.ts`
- `docs/FASE6_3_7D4_ENDPOINT_ABUSE_SECURITY_FIX.md`

### Modificados

- `src/modules/feed/feed.controller.ts`
- `src/modules/chat/chat.controller.ts` (reactions 60/min)
- `src/common/utils/cors.util.ts` (+ `isAllowedRequestOrigin`)
- `src/common/utils/cors.util.spec.ts`
- `src/sockets/chat.gateway.ts` (origin handshake + rate limit)
- `src/sockets/chat-gateway-security.spec.ts`

**No modificados:** `main.ts`, Android, web, auth throttle D.1, Redis throttler, reglas comerciales, bar-missions, FCM migrate, TOCTOU R2, `TRUST_PROXY_HOPS`.

---

## 6. Android 2.0.6 — manejo 429 / WS (solo lectura)

| Canal | Comportamiento observado | Conclusión |
|-------|--------------------------|------------|
| HTTP 429 | `SafeApiCaller` → `ApiException.RateLimited` (mensaje amigable; no trata 429 como 401) | Compatible; **no fuerza logout** |
| Feed UI | `FeedViewModel` detecta “Demasiadas peticiones” y ajusta paginación | Soft-fail, sin side-effect de sesión |
| WS connect error | `ChatRealtimeClient` log + `completeExceptionally`; sin mapeo fino de `RATE_LIMITED` / `CORS_ORIGIN_DENIED` | Aceptable en 2.0.6; mejora UX residual fuera de alcance backend |
| WS event ack errors | Sin handler dedicado a `RATE_LIMITED` en cliente | Backend rechaza; cliente no rompe sesión |

---

## 7. Resultados de prueba (D.4.1)

| Suite | Resultado |
|-------|-----------|
| Focales SEC-7A-14 (+ D.1–D.3 relacionados) | **110 PASS** |
| Regresión seguridad (patrón amplio guards/security/auth/chat) | **237 PASS** |
| Suite completa | **882 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript | **PASS** |
| Prisma validate | **OK** |

Delta vs D.4 (**876 PASS**): **+6** ≈ cobertura adversaria WS/Feed.

---

## 8. Pendiente E/F y D.7

1. Smoke **HTTP 429** real (Nest in-process / staging) en escrituras feed — registrar en E/F.  
2. Round-trip **WS** `RATE_LIMITED` y `CORS_ORIGIN_DENIED` en gateway vivo — E/F.  
3. **D.7 / SEC-7A-20:** throttling **distribuido Redis** (HTTP storage + WS buckets multi-instancia). **No** implementado aquí.  
4. Otras escrituras costosas residuales (QR redeem, promo analytics) bajo global 300 — fuera del núcleo Feed/WS.  
5. Mejora UX Android para códigos WS `RATE_LIMITED` — fuera de alcance (no modificar Android).

---

## 9. Estado Git (post-commit D.4.1)

Commit local exclusivo SEC-7A-14; mensaje:

`fix(security): enforce endpoint and websocket abuse protection`

Sin merge / push / deploy. Working tree puede conservar docs/tools ajenos sin stage.
