# FASE 6.3.7C.6 / C.6.1 — Sanitización de logs y errores (`SEC-7A-12`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7C.6.1` — Revisión adversarial + pruebas + commit local  
**Hallazgo:** `SEC-7A-12`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `820b54063f972ca3e7bd8ded01917bda8840322e`  
**Android:** `2.0.6` / `16` — contratos HTTP/WS de error preservados  
**Estado:** **CERRADO EN LOCAL** — commit exclusivo `SEC-7A-12`; sin migrate / merge / push / deploy.

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7c6-backend-20261207-200132\` |
| Bundle SHA-256 | `D28C38A63C795443565B0F1CB82718F818C8740FEB699EAD8D2CA1E8410BF748` |
| HEAD | `820b540` |
| Extra | FCM migrate no ejecutada; TOCTOU R2 pre-deploy preservado |

---

## 2. Revisión adversarial de logs (C.6.1)

| Control | Resultado |
|---------|-----------|
| Winston todos los niveles | `sanitizeFormat` en Console (+ File non-prod) |
| Nest Logger vía Winston | `app.useLogger(WINSTON_MODULE_NEST_PROVIDER)` |
| `console.*` pre-bootstrap | `installConsoleLogSanitizer()` en `main.ts` |
| Secretos directos / anidados / URLs | Claves sensibles, JWT, Bearer, Stripe, Brevo, conn URLs |
| Authorization / cookies / FCM keys | Redactados por clave y por patrón de cabecera |
| Proveedores / SDK | `sanitizeErrorForLog` (mensaje + `cause`, sin `stack`) |
| Prefijos/fragmentos | Sin `brevoKeyPrefix` / sin fragmentos de API key |
| `Error.message` / `stack` / `cause` | message+cause sanitizados; stack omitido/`[REDACTED]` |
| Log injection (CR/LF) | Colapsados a espacio + asignación `password=` redactada |
| Límites profundidad/tamaño/elementos | `MAX_DEPTH=6`, `MAX_STRING=4k`, `MAX_ARRAY=50`, `MAX_KEYS=60` |
| Circulares / fail-safe | `[Circular]` / `[log_sanitize_failed]` |
| Production | **solo stdout** Console JSON |
| Non-prod | File `maxsize`/`maxFiles` acotados |
| Email hash | **No** usado en logs nuevos: no es anonimización irreversible; emails → `[REDACTED_EMAIL]`; correlación con `userIdHash` de sesión |

---

## 3. Revisión de errores y compatibilidad

| Control | Resultado |
|---------|-----------|
| HTTP vs WS | `host.getType()`; WS no llama `switchToHttp()` |
| Sin TypeError / crash WS | Cubierto por filtro + tests |
| Inesperados | Mensaje genérico; detalle solo en log sanitizado |
| Prisma / proveedores | No expuestos al cliente |
| HTTP status legítimos | Conservados (`HttpException` / `AppException`) |
| Validación / details | `sanitizeClientDetails` oculta claves sensibles |
| Negocio USER/BAR/Stripe/Auth/delete | Códigos (`QR_INVALID`, `SESSION_REVOKED`, ownership, etc.) intactos |
| Android 2.0.6 / web | Shape `{ code, message, details, timestamp, requestId }` y WS `exception` |
| Correlación | `requestId` + `userIdHash` (fingerprint), sin UUID/email en claro |

---

## 4. Archivos del commit `SEC-7A-12`

1. `src/common/logging/log-sanitize.util.ts` (+ spec)  
2. `src/common/filters/global-exception.filter.ts` (+ spec)  
3. `src/common/logger/logger.module.ts` (+ spec)  
4. `src/sockets/ws-gateway-exception.filter.ts`  
5. `src/main.ts`  
6. `src/modules/notifications/mail.service.ts` (+ mail-log-security.spec)  
7. `src/modules/auth/auth.service.ts`  
8. `src/modules/notifications/fcm.service.ts`  
9. `src/modules/payments/stripe-webhook.controller.ts`  
10. `src/modules/payments/bar-stripe-checkout.service.ts`  
11. `src/common/redis/redis-url.util.ts`  
12. `src/modules/uploads/storage.service.ts`  
13. `docs/FASE6_3_7C6_LOG_ERROR_SANITIZATION_SECURITY_FIX.md`

---

## 5. Resultados de prueba (C.6.1)

| Suite | Resultado |
|-------|-----------|
| Focales sanitize/filter/logger/mail/auth/stripe/WS | **76/76 PASS** |
| Regresión seguridad | **443 PASS**, 11 omitidas |
| Suite completa | **779 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript | **PASS** |
| Prisma validate | **OK** |

---

## 6. Pendientes reales `6.3.7E` / `F`

1. Logs reales en Render (stdout JSON sin secretos en agregador).  
2. Política de **retención cloud** del proveedor de logs.  
3. **Android Release Logcat** — sin tokens/Authorization en builds release.  
4. Migración FCM `device_token_session_family` — ejecución autorizada pendiente.  
5. TOCTOU residual R2 (C.4.1) — revisión pre-deploy.

---

## 7. Estado Git

```
fix(security): sanitize sensitive logs and exception responses
```

- Commit local exclusivo `SEC-7A-12`.  
- **No** merge / push / deploy / migrate / rotación de secretos.
