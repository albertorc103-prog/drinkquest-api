# FASE 6.3.7D.13 — Auditoría consolidada de cierre del hardening backend

**Fecha:** 2026-12-08  
**Fase:** `6.3.7D.13` — auditoría de cierre (solo lectura / planificación)  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD auditado:** `892e386c778c62f96a4d614ca0d1bf70813a5c38`  
**Baseline original 7A:** `01f49e0` (`docs/FASE6_3_7A_BACKEND_SECURITY_AUDIT.md`)  
**Android referencia:** `2.0.6` / `versionCode 16` — **sin modificaciones** en esta fase  
**Alcance:** respaldo + auditoría + pruebas aisladas + plan E. **Cero** cambios de código productivo, Render, migraciones reales, commit/merge/push/deploy.

---

## 0. Confirmación de recepción (prompt D.13)

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto + respaldo consolidado | Recibido / ejecutado |
| 2 | Auditoría consolidada SEC-7A-01..24 | Recibido / ejecutado |
| 3 | Migraciones y configuración | Recibido / ejecutado |
| 4 | Validaciones y entregables + plan E | Recibido / ejecutado |
| 5 | Restricciones (sin código/prod) | Recibido / respetado |

---

## 1. Contexto y respaldo

### 1.1 Estado Git (solo lectura)

| Propiedad | Valor |
|-----------|-------|
| `HEAD` | `892e386c778c62f96a4d614ca0d1bf70813a5c38` |
| Mensaje | `fix(security): prevent R2 storage deletion race conditions with persistent object lifecycle` |
| Commits hardening B/C/D (independientes desde `ec62849`) | **23** (21 `fix(security)` + `8667923` tests + `df129cd` ESLint) |
| Acta D.7.1 | **Dirty** fuera de commits: `docs/FASE6_3_7D7_DISTRIBUTED_RATE_LIMIT_SECURITY_FIX.md` |
| Untracked ajenos | Actas `FASE6_3_3H`…`5E6`, `FASE6_3_7A`, tools `fase6-3-5*` — **no versionados** (intactos) |
| Secretos en working tree / index | **Ninguno** detectado (`.env` / credentials / keys) |

### 1.2 Respaldo consolidado verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\Documents\vesper\backups\fase6-3-7d13-backend-20261208-120929\` |
| Contenido | Actas B.1–D.12.3 + 7A, `schema.prisma`, migraciones FCM + R2 lifecycle, `COMMITS.txt`, `HEAD.txt` |
| Manifest | `MANIFEST.sha256.txt` |
| Verificación SHA-256 | **OK** (archivos del manifest coinciden) |

### 1.3 Inventario de 23 commits (B → D.12.3)

| # | SHA | Mensaje corto | Bloque |
|---|-----|---------------|--------|
| 1 | `ec62849` | Stripe subscription ownership | B.1 / SEC-7A-01 |
| 2 | `31fc182` | Admin role hierarchy + session revocation | B.2 / SEC-7A-02 |
| 3 | `f86eabb` | Distributed session + WS revocation | B.3 / SEC-7A-05 |
| 4 | `e7aa3d0` | Atomic QR redemption + upload authz | B.4 / SEC-7A-11 |
| 5 | `3c60428` | Email verification + session revocation | B.5 / SEC-7A-08 (+ residual 19) |
| 6 | `7c678db` | Profile privacy + bilateral blocking | C.1 / SEC-7A-03 |
| 7 | `bb1acb9` | Health sanitize + bounded checks | C.2 / SEC-7A-07 |
| 8 | `3fbc612` | FCM tokens ↔ session families | C.3 / SEC-7A-09 (FCM) |
| 9 | `40325ae` | Enqueue owned storage on account deletion | C.4 / SEC-7A-09 (R2 orphans) |
| 10 | `820b540` | CORS / JWT prod / presence privacy | C.5 / SEC-7A-10 |
| 11 | `2681c9c` | Log + exception sanitization | C.6 / SEC-7A-12 |
| 12 | `c89162f` | Trusted proxy + rate-limit tracking | D.1 / SEC-7A-04 (+14 CORS) |
| 13 | `465cc88` | Strict HTTP/WS DTO validation | D.2 / SEC-7A-06 |
| 14 | `b80e67b` | Verified email for sensitive ops | D.3 / SEC-7A-13 |
| 15 | `4a854d4` | Endpoint + WS abuse protection | D.4 / SEC-7A-14 (+18 prep) |
| 16 | `fd88d1d` | Commercial lead idempotency + presence TTL | D.5 / SEC-7A-15 |
| 17 | `f80c545` | Residual session validation + live bar authz | D.6 / SEC-7A-19 |
| 18 | `db48ccc` | Distributed Redis rate limiting | D.7 / SEC-7A-20 |
| 19 | `b819bda` | Prevent duplicate Stripe subscriptions | D.8 / SEC-7A-21 |
| 20 | `ad5c7b6` | Stripe webhooks vs deleted bars | D.9 / SEC-7A-22 |
| 21 | `8667923` | Stabilize bar-missions time tests | D.10 / SEC-7A-23 |
| 22 | `df129cd` | ESLint 9 flat config + non-mutating lint | D.11 / SEC-7A-24 |
| 23 | `892e386` | R2 persistent object lifecycle (TOCTOU) | D.12.3 / SEC-7A-09 (extensión) |

> **Nota de ID:** `SEC-7A-09` en 7A original cubría FCM + huérfanos R2. D.12 reutilizó el mismo ID para el residual TOCTOU lifecycle. En esta matriz se trata como **09a FCM / 09b orphans / 09c lifecycle**.

---

## 2. Matriz consolidada SEC-7A-01 … SEC-7A-24

**Leyenda de estado**

| Código | Significado |
|--------|-------------|
| **CL** | Corregido localmente (código + tests unit en rama) |
| **VR** | Validado realmente en infra aislada / prod-like (bloque E/F) |
| **DEC** | Decisión de producto/ops pendiente (no es bug abierto sin remedio) |
| **PEND-E** | Pendiente de prueba real en bloque E |
| **REL** | Riesgo residual aceptado / documentado |

### 2.1 Tabla maestra

| ID | Hallazgo original (7A) | Corrección implementada | Commit | Pruebas locales | Riesgo residual | Validación real | Estado / criterio de cierre |
|----|------------------------|-------------------------|--------|-----------------|-----------------|-----------------|-----------------------------|
| **01** | IDOR Stripe `subscription/sync` | Ownership session/customer/metadata; DTO sync | `ec62849` | Unit Stripe ownership/checkout | Ninguno material post-fix | Stripe Test Mode E | **CL** — cierre código OK; **no VR** |
| **02** | ADMIN → SUPER_ADMIN + sin revocación | Jerarquía roles, DTO, bump SV / revoke | `31fc182` | Admin role specs | Ninguno material | HTTP admin E | **CL** |
| **03** | `GET /users/:id` email/coins + ignora block | Privacy mapper + UserBlock bilateral | `7c678db` | users-profile-privacy | Campos legacy clientes | Smoke privacy E | **CL** |
| **04** | `trust proxy: true` evasión throttle | `TRUST_PROXY_HOPS` acotado | `c89162f` | trust-proxy specs | Malconfig hops en Render | HTTP XFF E | **CL**; config prod **DEC** |
| **05** | WS pre-auth, sin revalidación, sin Redis forceDisconnect | Middleware/auth por evento + markRevoked/forceDisconnect | `f86eabb` | chat-gateway-security | Subscriber multi-nodo empírico | Redis+WS E (**16**) | **CL**; **PEND-E** cobertura |
| **06** | Body/WS inline sin ValidationPipe | DTOs HTTP/WS + forbidNonWhitelisted | `465cc88` | DTO specs | Cobertura HTTP runtime | Suite 400 E (**18**) | **CL**; **PEND-E** |
| **07** | Health público Brevo + mailDetail/missingEnv | Health sanitizado, checks acotados | `bb1acb9` | health specs | Dependencias reales | Health staging E | **CL** |
| **08** | verify-email OTP global sin bound | OTP acotado + intentos | `3c60428` | auth verify specs | Abuso rate empírico | Auth smoke E | **CL** |
| **09a** | changePassword/reset conservan FCM | Purge/bind `family_id` DeviceToken | `3fbc612` | FCM session specs | Filas legacy `family_id` NULL | FCM E | **CL**; migración **no aplicada** |
| **09b** | wipe sin encolar UploadAsset → huérfanos R2 | enqueue outbox en delete USER/BAR | `40325ae` | deletion + uploads specs | Jobs skipped históricos | R2 E (**17**) | **CL**; **PEND-E** físico |
| **09c** | TOCTOU attach vs DeleteObject | Lifecycle ACTIVE→…→DELETED, locks, DEFERRED, gates writers | `892e386` | lifecycle/deletion/adversarial | Legacy sin fila; sin migrate/backfill | R2+PG carreras E | **CL**; **PEND-E**; **no prod-ready** sin migrate |
| **10** | CORS localhost prod + JWT fallback + presence global | CORS prod estricto, JWT fail-closed, presence authz | `820b540` | cors/jwt/presence specs | Misconfig secrets Render | Config review E | **CL** |
| **11** | QR sin Roles(USER) + TOCTOU; uploads carpetas BAR | Roles + update atómico; folders gated | `e7aa3d0` | qr + uploads specs | — | QR smoke E | **CL** |
| **12** | Logs Brevo/email; err.message; filter WS crash | Sanitización logs/errors; filter tipado | `2681c9c` | mail-log + filter specs | Rotación logs archivos | Log review E | **CL**; deuda rotación **REL** |
| **13** | emailVerified=false permisos totales | Guard verified-email en ops sensibles | `b80e67b` | email-verification-access | Lista endpoints a ampliar? | 403 smoke E | **CL** |
| **14** | CORS 500; SkipThrottle Feed writes | CORS 4xx; throttle feed writes / abuse | `c89162f` + `4a854d4` | throttle/cors specs | 429 empírico | HTTP 429 E (**18**) | **CL**; **PEND-E** |
| **15** | Idempotency-Key global leads; online sin TTL | Payload bind + TTL presence | `fd88d1d` | commercial-leads + presence | Claves dedupe no persistidas (**DEC**) | Leads E | **CL** + **DEC** |
| **16** | Cobertura Redis pub/sub force_disconnect | N/A (cobertura) | — | Unit/partial | Sin prueba cloud dedicada | **PEND-E** | Criterio: 2 instancias + pub/sub PASS |
| **17** | Purga R2 física real | Mitigado por 09b+09c; falta bucket real | `40325ae`/`892e386` | Unit adversarial | Sin R2 aislado | **PEND-E** | Criterio: DeleteObject + tombstone PASS |
| **18** | Suite HTTP 429/400 pipeline | Throttle/DTO listos; falta harness | D.2/D.4/D.7 | Unit | Sin in-process HTTP full | **PEND-E** | Criterio: 400+429+503 PASS |
| **19** | logout sin invalidar access; claims BAR 15m | Residual session / live bar authz / fail-closed PG | `f80c545` (+B5) | session-residual specs | Ventana access sin jti (**REL** aceptado) | Auth E | **CL** con residual documentado |
| **20** | Throttler memoria; redis:// warning; promos null Mix/Legend | Redis throttler + ops flags | `db48ccc` | redis-throttler specs | Topes promo Mix/Legend **DEC**; TLS redis warning ops | Throttle E | **CL** + **DEC** |
| **21** | Duplicados / lifecycle Stripe (post-7A) | Prevención duplicate subscriptions | `b819bda` | Stripe lifecycle specs | Prorrateos/billing **DEC** | Stripe Test E | **CL** + **DEC** facturación |
| **22** | Webhooks reactivan bars eliminados (post-7A) | Guard closed-bar en webhooks | `ad5c7b6` | closed-bar webhook specs | — | Stripe webhook E | **CL** |
| **23** | Flakiness bar-missions clock (post-7A) | Reloj estable en tests | `8667923` | bar-missions suites | — | N/A | **CL** (calidad) |
| **24** | ESLint no operativo (post-7A) | Flat config ESLint 9; lint no mutante | `df129cd` | eslint exit inventariado | Deuda masiva prettier/unsafe (**REL**) | N/A | **CL** tooling; **no** deuda cero |

### 2.2 Resumen ejecutivo de cierre

| Categoría | IDs | Veredicto |
|-----------|-----|-----------|
| Vulnerabilidades 7A corregidas en código | 01–15, 19–20 (parcial), 09a–c | **CL** |
| Hallazgos post-auditoría corregidos | 21–24 | **CL** |
| Solo cobertura / E | 16–18, partes 09c/17 | **PEND-E** — **bloqueantes de “listo producción”** |
| Decisiones producto/ops | Promos Explorer/Mix/Legend, Stripe prorrateos, legacy fid, dedupe keys, jobs R2 históricos | **DEC** — no bloquean merge de rama, sí runbook deploy |

**No se declara listo para producción:** migraciones FCM+R2 **no aplicadas**, backfill lifecycle pendiente, validaciones E (R2/Redis multi/HTTP/Stripe/FCM/Brevo) pendientes, workers R2 antiguos incompatibles si coexisten.

---

## 3. Revisión `no-floating-promises` P0 (7 ubicaciones)

Fuente: acta D.11.1 / D.12 §9. **No corregidos en D.13** (restricción).

| # | Ubicación | Código observado | Clasificación | ¿Bloqueante seguridad? |
|---|-----------|------------------|---------------|------------------------|
| 1 | `src/main.ts:135` | `bootstrap();` sin `void`/await top-level | Fiabilidad arranque / lint | **No** CVE; manejo estándar Nest |
| 2 | `auth.service.ts:117` | `this.queueEmailVerification(...)` post-register sin await | Fire-and-forget email | **No** authz; riesgo “email no enviado” silencioso |
| 3–5 | `chat.gateway.ts:270–273` | `client.join(...)` (Promise Socket.IO) | WS room join no awaited | Fiabilidad rooms; **no** bypass auth (post-auth) |
| 6 | `chat.gateway.ts:298` | `client.join(\`room:${roomId}\`)` en loop | Idem | Idem |
| 7 | `chat.gateway.ts:344` | `client.join` en `join_room` | Idem | Idem |

**Veredicto:** 7 avisos = **deuda de fiabilidad P0 para fase dedicada**, no vulnerabilidades confirmadas nuevas. No bloquean cierre de auditoría D.13; sí checklist pre-deploy E.

---

## 4. Clasificación ESLint D.12.3 (401 hallazgos, no mutante)

Re-ejecutado sobre el mismo conjunto de **18 archivos** productivos tocados en D.12.3:

| Regla | Count | Clasificación | ¿Nuevo defecto hardening? | ¿Bloqueante? |
|-------|-------|---------------|---------------------------|--------------|
| `prettier/prettier` | **385** | Estilo/CRLF/indent por wrappers `runWithAttachGate` + deuda previa | Mayormente **formato** (incl. churn D.12.3) | **No** |
| `@typescript-eslint/no-unnecessary-type-assertion` | 7 | Tipado menor | Deuda / local | **No** |
| `@typescript-eslint/no-unused-vars` | 5 | Limpieza | Deuda | **No** |
| `@typescript-eslint/no-unsafe-assignment` | 2 | Tipado | Deuda | **No** |
| `@typescript-eslint/no-base-to-string` | 2 | Tipado | Deuda | **No** |
| **Total** | **401** | — | Sin CVE lint-demostrable | **Ningún bloqueante de seguridad** |

Inventario global post-D.11 (~5019) permanece como **deuda histórica visible**, no como 5019 regresiones del hardening.

---

## 5. Migraciones pendientes (no ejecutadas)

### 5.1 `20261207200000_device_token_session_family`

| Atributo | Valor |
|----------|-------|
| SQL | `ADD COLUMN family_id UUID` + índices — **aditivo** |
| Datos existentes | `family_id NULL` (sin backfill) — **compat** |
| Rollback | Drop column/indexes (ops); expand-only forward |
| Riesgo | Tokens legacy sin fid hasta re-registro |
| Orden | **Antes** de lifecycle R2 (fecha 20261207) |

### 5.2 `20261208120000_storage_object_lifecycle_r2`

| Atributo | Valor |
|----------|-------|
| SQL | Enum status + `DEFERRED` + tabla `storage_object_lifecycles` — **aditivo** |
| Históricas | Intactas (incl. FCM); no reescribe migraciones previas |
| Datos | Sin backfill automático; legacy attach fail-open hasta backfill |
| Rollback | Tabla/enum expand-only; no drop en hot path |
| Workers antiguos | **Incompatibles** si DeleteObject directo coexistente — deploy homogéneo obligatorio |
| Enforce | `STORAGE_LIFECYCLE_ENFORCE` (default 1); `0` no reabre DeleteObject inseguro ni attach DELETING/DELETED |

### 5.3 Compatibilidad despliegue

1. Deploy binario nuevo (todas las instancias).  
2. `migrate deploy` FCM → lifecycle (orden timestamps).  
3. Backfill ACTIVE desde `upload_assets` (script autorizado).  
4. `STORAGE_LIFECYCLE_ENFORCE=1` con flota homogénea.  
5. **Prohibido** rolling mixto worker viejo + writers nuevos.

---

## 6. Inventario de variables productivas (nombres, sin secretos)

### 6.1 Requeridas / críticas seguridad

| Variable | Rol |
|----------|-----|
| `NODE_ENV` | production gates (JWT/CORS/Redis) |
| `DATABASE_URL` | PostgreSQL |
| `REDIS_URL` | sesiones, throttle, presence, pub/sub (`rediss://` preferido) |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` (o keys config auth) | Firmas HS256 — **sin fallback prod** |
| `TRUST_PROXY_HOPS` | Hops proxy acotados (anti spoof XFF) |
| `CORS_ORIGINS` | Orígenes web permitidos |
| `THROTTLE_TTL_MS` / `THROTTLE_LIMIT` | Techo global |
| `THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE` | `1` → 503 si Redis throttle cae |
| `STORAGE_LIFECYCLE_ENFORCE` | Gate writers (`1` default) |
| `MINIO_*` / endpoint R2 S3-compatible | Storage uploads/delete |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` / price IDs | Pagos |
| `BREVO_API_KEY` / `SMTP_*` / `MAIL_ENABLED` | Correo |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | FCM |

### 6.2 Operativas / flags

| Variable | Rol |
|----------|-----|
| `APP_URL` / `API_BASE_URL` / `HOST` / `PORT` | Bind y URLs públicas |
| `SWAGGER_ENABLED` | Docs en prod (default off) |
| `BAR_HARD_DELETE_ALLOW_STRIPE_LINKED` / `STRIPE_CANCEL_IMPLEMENTED` | Hard-delete BAR |
| `COMMERCIAL_LEADS_*` | Notify / privacy version |
| `ACCOUNT_DELETION_IT` | Gate IT (solo no-prod) |
| `QR_SESSION_TTL_MINUTES` | QR |
| `BAR_TRIAL_DAYS` | Trial |

### 6.3 Decisiones pendientes (config/producto)

| Tema | Estado |
|------|--------|
| Facturación / prorrateos Stripe | **DEC** — fuera de hardenings 21/22 |
| Promociones Explorer vs topes Mix/Legend | **DEC** (SEC-7A-20) |
| Legacy `DeviceToken.family_id` NULL | Ops: re-bind en login; sin backfill forzado |
| Claves comerciales deduplicadas no persistidas | **DEC** telemetría/ops |
| Jobs R2 históricos `COMPLETED`+skipped | **No** reactivar masivamente; script selectivo futuro |

---

## 7. Validaciones ejecutadas en D.13

| Check | Resultado |
|-------|-----------|
| Suite completa Jest | **1005 PASS**, **0 FAIL**, **11 omitidas** |
| Regresión seguridad B/C/D (payments/auth/uploads/throttler/trust-proxy/sockets/leads/qr/privacy/deletion IT gate) | **402 PASS**, 11 skipped, 0 FAIL |
| Prisma validate | **PASS** |
| Prisma generate | **PASS** |
| TypeScript `tsc --noEmit` | **PASS** |
| ESLint no mutante (set D.12.3) | **401** errores inventariados (sin `--fix`) |
| Auditoría Git / secretos | HEAD correcto; D.7.1 dirty; untracked ajenos intactos; sin secretos |

---

## 8. Plan bloque E — infraestructura aislada en la nube

### 8.1 Principios

- **Aislamiento total** de producción (PG, Redis, R2, Stripe Test, Brevo sandbox/test sender).  
- **Sin** cargos reales, correos a usuarios reales, ni deletes en bucket prod.  
- Fixtures efímeras + limpieza obligatoria al final de cada corrida.  
- Criterio global: **FAIL** si cualquier prueba deja residuos irrecuperables o toca prod.

### 8.2 Componentes y criterios PASS/FAIL

| # | Componente | Pruebas | PASS | FAIL / bloqueante |
|---|------------|---------|------|-------------------|
| E1 | PostgreSQL + migraciones FCM+R2 | `migrate deploy` ordenado; schema validate | Enums/tablas presentes; FCM column; lifecycle table | Error migrate; drift histórico |
| E2 | Account-deletion IT (11) | `ACCOUNT_DELETION_IT=1` contra PG aislado | 11/11 PASS; auditoría COMPLETED coherente | Skip/fail; PII en audit |
| E3 | Redis multi-instancia | 2 API + pub/sub `force_disconnect` | Socket remoto cae &lt;2s | Socket zombie (**SEC-16**) |
| E4 | R2 + carreras | Writer vs worker; DEFERRED; DELETING timeout | Tombstone correcto; sin resurrección | Delete con ref viva; ACTIVE tras DELETING |
| E5 | HTTP 400/429/503 | forbidNonWhitelisted; throttle; fail-closed Redis | Códigos exactos | 500 en CORS/DTO; throttle bypass XFF |
| E6 | WebSocket + revocación | logout-all / changePassword / fid | Eventos rechazados post-revoke | Eventos aceptados (**05/16**) |
| E7 | FCM | Register bind fid; purge en password/logout | Token ausente post-purge | Push a token revocado |
| E8 | Stripe Test Mode | Ownership sync; duplicate sub; closed bar webhook | 403/guards; no reactiva deleted | IDOR / reactiva bar |
| E9 | Brevo | Health no filtra key; verify mail test sink | Sin prefijo key en logs/health | Leak metadata |

### 8.3 Fixtures y limpieza

- Usuarios/bars prefijo `e13_*` + UUID.  
- Object keys solo bajo prefijo `e2e/` en bucket **staging**.  
- Stripe customers/subscriptions Test Mode etiquetados y cancelados al teardown.  
- Redis `FLUSHDB` **prohibido** en shared; usar key prefix `dq:e13:`.  
- Checklist teardown firmado antes de PASS de suite E.

### 8.4 Bloqueantes para declarar producción

1. Migraciones FCM + lifecycle aplicadas en target.  
2. Backfill lifecycle ACTIVE.  
3. E3 + E4 + E5 + E6 PASS.  
4. Flota sin workers R2 legacy.  
5. Variables §6 revisadas (JWT/Redis TLS/TRUST_PROXY_HOPS/STRIPE/LIFECYCLE).  
6. Floating-promises P0 revisados o aceptados por escrito.  

**Estado actual:** bloqueantes **abiertos** → **no listo para producción**.

---

## 9. Checklist de cierre D.13

- [x] Recepción 5 apartados  
- [x] Respaldo consolidado verificado  
- [x] Matriz SEC-7A-01..24  
- [x] Floating-promises P0 inventariados (sin fix)  
- [x] ESLint D.12.3 clasificado (sin fix)  
- [x] Migraciones auditadas (sin execute)  
- [x] Inventario env sin secretos  
- [x] Suites + Prisma + tsc + ESLint no mutante  
- [x] Git/secretos / D.7.1 dirty confirmado  
- [x] Plan E con PASS/FAIL  
- [ ] Producción — **NO**  
- [ ] Commit D.13 — **no autorizado** (solo informe)

---

## 10. Diagnóstico final

El hardening B→D.12.3 en `feature/backend-security-hardening` **cierra en código** las vulnerabilidades confirmadas SEC-7A-01..15 y extensiones 21–24, con suite **1005 PASS**.  

Siguen abiertos como **bloqueantes de go-live**: validación real E (Redis multi, R2 físico/carreras, HTTP 429/400, FCM/Stripe/Brevo), aplicación de migraciones + backfill lifecycle, y coexistencia prohibida con workers R2 antiguos.  

ESLint 401 en archivos D.12.3 y 7 floating-promises son **deuda/fiabilidad**, no CVEs nuevas.  

**Detener aquí** — sin modificar código productivo ni publicar.
