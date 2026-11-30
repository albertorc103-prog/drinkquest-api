# Fase 4.1 — Cierre: backend de solicitudes comerciales

**Rama:** `feature/commercial-leads`  
**Base:** `integration/account-deletion` @ `489a462`  
**Alcance:** solo backend en `C:\Users\Beto\Documents\vesper\backend`. Sin web, Android, push, deploy ni migración a producción.

---

## 1. Rama y commit base

| Ítem | Valor |
|------|--------|
| Rama de trabajo | `feature/commercial-leads` |
| Commit base | `489a462` (`docs(fase3.2): add backend consolidation closure report`) |
| main | no modificado |

---

## 2. Archivos nuevos y modificados

### Nuevos

- `prisma/migrations/20261130160000_commercial_leads/migration.sql`
- `src/modules/commercial-leads/**` (módulo, controllers, service, DTOs, normalize, constants, specs)
- `src/config/commercial-leads.config.ts`
- `docs/COMMERCIAL_LEADS_WEB_CONTRACT.md`
- `docs/FASE4_1_CIERRE.md`

### Modificados

- `prisma/schema.prisma` — enums + modelo `CommercialLead`
- `src/app.module.ts` — importa `CommercialLeadsModule`
- `src/config/config.module.ts` — carga `commercialLeads` config
- `src/modules/notifications/mail.service.ts` — `sendOperationalEmail`

---

## 3. Modelo Prisma

`CommercialLead` con estados `NEW | CONTACTED | IN_NEGOTIATION | CONVERTED | REJECTED`, planes `EXPLORER | MIXOLOGIST | LEGEND | ADVISORY`, notify `PENDING | SENT | SKIPPED | FAILED`, claves únicas `idempotencyKey` / `dedupeKey`.

---

## 4. Migración preparada

`prisma/migrations/20261130160000_commercial_leads/` — **no aplicada a producción**.

---

## 5. Endpoint público

`POST /api/v1/commercial-leads` → `{ received: true }`

Honeypot `website`, consentimiento obligatorio, normalización email/teléfono, throttle 5/10 min, idempotencia + dedupe diario + `pg_advisory_xact_lock`.

---

## 6. Endpoints administrativos

Protegidos con `JwtAuthGuard` + `PermissionsGuard` + `MANAGE_BARS`:

- `GET /api/v1/admin/commercial-leads`
- `GET /api/v1/admin/commercial-leads/:id`
- `PATCH /api/v1/admin/commercial-leads/:id`

---

## 7. Protección contra spam

Honeypot, rate limit, dedupe diario, validación estricta. CAPTCHA/Turnstile documentado como pendiente (sin contratar).

---

## 8. Idempotencia y duplicados

Header `Idempotency-Key` o hash de contenido; dedupe `email|establishment|UTC-day`; carrera `P2002` → éxito silencioso.

---

## 9. Estado del servicio de correo

Reutiliza `MailService.sendOperationalEmail`. Persistencia independiente del envío. Sin correo real en esta fase; si mail off → `SKIPPED`; fallo → `FAILED`.

---

## 10. Pruebas

Suites `commercial-leads*` + regresión `account-deletion*`: **PASS** (sin regresiones en eliminación de cuentas unitarias).

Casos cubiertos: válida, inválidos, plan, consentimiento, longitudes, honeypot, throttle metadata, duplicados, idempotencia, concurrencia, persistencia, fallo mail, ADMIN, rechazo USER/BAR, update estado, filtros/paginación, no auto BAR/suscripción.

---

## 11. Compilación

`prisma validate` OK · `prisma generate` OK · `nest build` OK (exit 0).

---

## 12. Contrato API web

`docs/COMMERCIAL_LEADS_WEB_CONTRACT.md` — listo para Fase 4.2.

---

## 13. Variables de entorno

`CORS_ORIGINS`, `COMMERCIAL_LEADS_NOTIFY_TO`, `COMMERCIAL_LEADS_PRIVACY_VERSION`, `MAIL_ENABLED`, transporte Brevo/SMTP existente.

---

## 14. Commits locales (sin push)

| SHA | Mensaje |
|-----|---------|
| `f110e6a` | feat(commercial-leads): add CommercialLead Prisma model and migration |
| `8ac2aa4` | feat(commercial-leads): public submit and admin management API |
| `a0f068b` | test(commercial-leads): cover spam/auth flows and document web contract |
| `a4b0584` | docs(fase4.1): record commercial-leads local commit SHAs in closure report |

HEAD al cierre: `a4b0584`.

---

## 15. Riesgos pendientes

- Política de retención de leads sin plazos legales definidos.
- CAPTCHA/Turnstile no implementado.
- Migración no desplegada; tablas inexistentes en prod hasta autorización.
- Correo operativo requiere credenciales reales en el entorno destino.
- Listado admin aún sin UI Android.

---

## 16. Confirmaciones

- Android: no modificado.
- Página web / proyecto respaldo Pagina DrinkQuest: solo lectura; no modificado.
- Producción / Render / DNS / push: no ejecutados.
- `main` backend y Android: no tocados.
- Backend B1 / `backend/backend` anidado: no modificado.
