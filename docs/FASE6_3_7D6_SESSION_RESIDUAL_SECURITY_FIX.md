# FASE 6.3.7D.6 / D.6.1 — Seguridad residual de sesiones (`SEC-7A-19`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7D.6.1` — Cierre adversarial + commit local  
**Hallazgo:** `SEC-7A-19`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `fd88d1d204d4bcd2a4b1c003e7627e5ed37e7dd2`  
**Android:** `2.0.6` / `16` — solo lectura  
**Estado:** **CIERRE LOCAL AUTORIZADO** — commit exclusivo SEC-7A-19; sin migrate / merge / push / deploy.

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7d6-backend-20261207-225650\` |
| Bundle SHA-256 | `07D774F79337CF60C44C39DFF7047F4EC7CDBB61B50C7E2EA4DE1B4017C92BCC` |
| HEAD | `fd88d1d` |

---

## 2. Revisión adversarial — sesiones

| Control | Resultado |
|---------|-----------|
| Revocación individual por `fid` | **PASS** — `markSessionRevoked` + PG refresh activo + WS family disconnect |
| Revocación global por `sv` | **PASS** — `securityVersion++` + `forceDisconnect(minSecurityVersion)` |
| Rotación refresh + denylist | **PASS** — preservadas (B.3); reuse revoca familia |
| Familia revocada no recupera acceso | **PASS** — refresh/access con ese `fid` → 401 |
| Otras sesiones legítimas activas | **PASS** — logout solo scope `familyId` |
| HTTP / WS / FCM | **PASS** — sin regresión; FCM por familia (C.3) |
| Bypass tokens legacy sin `fid` | **Mitigado / documentado** — ver §3 |

---

## 3. Política legacy sin `fid`

| Aspecto | Política |
|---------|----------|
| Emisión actual | `issueTokens` **siempre** firma `fid` |
| Validación | Access sin `fid` se acepta solo con `sv` + usuario activo (transición) |
| Logout individual | **No** corta access legacy (no hay familia que denylistear) |
| Logout all / password / rol | **Sí** corta (`sv++`) |
| Exposición máxima | TTL del access (`JWT_ACCESS_EXPIRES`, default **15 m**) desde el último token emitido sin `fid` |
| Exigir `fid` post-despliegue sin Android | **Viable**: tras gracia ≤15 m, rechazar sin `fid` con 401 → Android 2.0.6 refresca y obtiene access con `fid`. **No activado** en D.6.1 (sin cambio de contrato no autorizado) |
| Estrategia de transición | Mantener aceptación legacy hasta ventana natural; opcional endurecer en fase posterior autorizada |

---

## 4. Disponibilidad e códigos HTTP

| Caso | HTTP | Android 2.0.6 |
|------|------|----------------|
| Sesión inválida / revocada / sv mismatch | **401** | `Unauthorized` (refresh / posible logout) |
| Permisos insuficientes | **403** | `Forbidden` (`AUTH_FORBIDDEN`) |
| PostgreSQL / infra temporal en `JwtStrategy` | **503** | `Server` retryable — **no** logout |

D.6.1: `ServiceUnavailableException` desde validate + `JwtAuthGuard.handleRequest` preserva 503 (evita wrapping a 401).

Fail-closed: no se afirma sesión si no se puede verificar; distinto de afirmar revocación.

---

## 5. Autorización BAR (cliente vs servidor)

| Superficie | Comportamiento |
|------------|----------------|
| `/auth/me` | `barId` **vivo** desde `jwtBarClaims.buildForUser` (BD) |
| Claims plan/promo/qr en access JWT | Caché UX del cliente; **no** reinyectados en request user |
| Ops comerciales (QR, reservas, promos…) | `BarAccessService` / suscripción en **PostgreSQL** |
| Cambio plan / cancelación / cierre | Respetados en lecturas BD; `me` deja de exponer `barId` si no hay local |

No se modificaron precios, planes ni reglas comerciales.

---

## 6. Archivos del commit

### Nuevos

- `src/modules/auth/session-residual.security.spec.ts`
- `src/common/guards/jwt-auth.guard.spec.ts`
- `docs/FASE6_3_7D6_SESSION_RESIDUAL_SECURITY_FIX.md`

### Modificados

- `src/modules/auth/auth.service.ts` (`getMe` live barId)
- `src/modules/auth/strategies/jwt.strategy.ts` (sin claims SaaS; PG → 503)
- `src/common/guards/jwt-auth.guard.ts` (preserva 503)
- `src/modules/auth/auth-session-revocation-race.spec.ts`

---

## 7. Resultados de prueba (D.6.1)

| Suite | Resultado |
|-------|-----------|
| Focales | **234 PASS** |
| Regresión D.1–D.6 | **319 PASS** |
| Suite completa | **915 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript | **PASS** |
| Prisma validate | **OK** |

Omitidas confirmadas: **11** (sin cambio respecto a baseline D.5/D.6).  
Delta vs D.6 (**909 PASS**): **+6** ≈ cobertura 503/guard/adversarial.

---

## 8. Pendientes E/F

1. Smoke: logout individual → access `fid` 401 inmediato; otro dispositivo intacto.  
2. Smoke: PG/proxy caído → **503** (no wipe sesión Android).  
3. `/auth/me` tras cancelación/cierre BAR sin `barId`.  
4. Opcional futuro (autorizar): exigir `fid` tras gracia post-deploy.  
5. SEC-7A-21/22 y throttling distribuido — fuera.

---

## 9. Estado Git (post-commit)

Mensaje:

`fix(security): harden residual session validation and live bar authorization`

Sin merge / push / deploy.
