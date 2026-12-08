# FASE 6.3.7D.5 / D.5.1 — Idempotencia comercial y presencia Redis (`SEC-7A-15`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7D.5.1` — Cierre adversarial + commit local  
**Hallazgo:** `SEC-7A-15`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `4a854d44b0d94c4ab12ecac20fa114ef0d880c10`  
**Android:** `2.0.6` / `16` — sin cambios  
**Estado:** **CIERRE LOCAL AUTORIZADO** — commit exclusivo SEC-7A-15; sin migrate / merge / push / deploy.

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7d5-backend-20261207-224135\` |
| Bundle SHA-256 | `4B8B3C0B41994A0DDBFAD7C20D86719B6E305412D145B12BE9114C0F003127ED` |
| HEAD | `4a854d4` |
| Extra | FCM migrate, TOCTOU R2, `TRUST_PROXY_HOPS`, D.1–D.4 preservados |

---

## 2. Revisión adversarial — idempotencia

| Control | Resultado |
|---------|-----------|
| Fingerprint campos relevantes | **PASS** — email, establishment, contact, phone, cityState, plan, type, social, comments |
| Serialización/normalización determinista | **PASS** — trim/lower + `\u001f`; plan enum/string lower |
| Legacy sin columna fingerprint | **PASS** — `fingerprintFromStoredLead` |
| Campos fingerprint inmutables vía admin | **PASS** — `updateAdmin` solo status/`lastContactedAt` |
| Misma clave + mismo contenido → `received` | **PASS** |
| Misma clave + contenido distinto → 409 genérico | **PASS** — sin PII |
| Sin overwrite / sin correo duplicado | **PASS** |
| Advisory locks ordenados | **PASS** — `min`/`max` de `idem:` + `dedupe:` |
| Dedupe diario + honeypot | **PASS** |
| Segunda clave deduplicada no persistida | **Documentado** — sin garantía de idempotencia al reutilizar esa clave después (no migración) |

**Sin migración:** vincular claves efímeras de dedupe requeriría tabla/columna de aliases → fuera de alcance; se documenta la limitación en lugar de afirmar garantías falsas.

---

## 3. Revisión adversarial — presencia Redis

| Control | Resultado |
|---------|-----------|
| TTL 120 s / renew 40 s | **PASS** |
| Renovación solo sesión autenticada vigente | **PASS** — `isSocketAlive` + `tokenExp` |
| JWT expirado / `revoked` (sv/fid) no renuevan | **PASS** |
| Marcadores por socket | **PASS** — `online_sock:{userId}:{socketId}` |
| Activo no conserva muertos (formato nuevo) | **PASS** — poda con marcadores |
| Disconnect tardío no tumba sesión nueva | **PASS** |
| Caída instancia → expiración | **PASS** — TTL + marcadores |
| Redis down → sin afirmar presencia | **PASS** — fail-closed offline en lectura |
| Sin broadcast; C.5 / sv/fid | **PASS** |
| Timers `unref` + clear en cleanup | **PASS** |
| Deploy/rollback SET legacy | **PASS** — si 0 marcadores: no SREM masivo; solo `EXPIRE` |

---

## 4. Diseño (sin migración Prisma)

Fingerprint recomputable; sin columna nueva.  
Claves `Idempotency-Key` solo garantizan binding fingerprint **si quedaron persistidas** como `idempotencyKey` de una fila.

### Presencia — compatibilidad Redis

| Formato | Comportamiento |
|---------|----------------|
| Legacy (`online:{user}` SET sin marcadores) | Poda no borra miembros; aplica `EXPIRE` |
| Nuevo (SET + `online_sock:*`) | Poda huérfanos sin marcador |
| Rollback | Marcadores huérfanos caducan solos; SET sigue usable por código antiguo |

---

## 5. Archivos del commit SEC-7A-15

### Nuevos

- `src/common/realtime/online-presence.util.ts` (+ spec)
- `src/common/realtime/presence.service.spec.ts`
- `src/modules/commercial-leads/commercial-leads-idempotency.security.spec.ts`
- `docs/FASE6_3_7D5_IDEMPOTENCY_PRESENCE_SECURITY_FIX.md`

### Modificados

- `commercial-lead.normalize.ts` / specs / `commercial-leads.service.ts`
- `presence.service.ts`, `chat.gateway.ts`, `chat-gateway-security.spec.ts`
- `docs/COMMERCIAL_LEADS_WEB_CONTRACT.md` (`409`)

---

## 6. Resultados de prueba (D.5.1)

| Suite | Resultado |
|-------|-----------|
| Focales ampliadas D.1–D.5 | **163 PASS** |
| Regresión seguridad (patrón amplio) | **290 PASS** |
| Suite completa | **903 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript | **PASS** |
| Prisma validate | **OK** (schema sin cambios) |

Delta vs D.5 baseline (**896 PASS**): **+7** ≈ cobertura adversaria D.5.1.

### Alcance de las 290 pruebas de regresión (antes ~283)

Patrón Jest:

`security.spec|guards|throttler|cors.util|ws-event|feed-throttle|dto-validation|email-verified|trust-proxy|access-revocation|auth.service.spec|chat.service|commercial-lead|online-presence|presence.service`

Incluye D.1–D.5 (throttle, DTO, email verified, abuse Feed/WS, CORS, revocation, chat service, leads, presencia).  
**No** es la suite completa (~900); **no** incluye bar-missions ni módulos ajenos al hardening de seguridad reciente. El +7 vs 283 corresponde a tests adversariales añadidos en D.5.1 (legacy Redis, JWT no-renew, clave dedupe efímera, admin inmutable, etc.).

---

## 7. Limitaciones / E/F

1. Smoke real Redis/PostgreSQL: 409 idempotencia + TTL presencia multi-instancia.  
2. No se crearon leads ni correos reales.  
3. Claves solo-dedupe no persistidas: sin garantía de 409/replay.  
4. Throttling distribuido → D.7.  
5. `privacyPolicyVersion` fuera del fingerprint (metadato de consentimiento; no identidad comercial de conflicto).

---

## 8. Estado Git (post-commit D.5.1)

Mensaje:

`fix(security): harden commercial lead idempotency and redis presence expiry`

Sin merge / push / deploy.
