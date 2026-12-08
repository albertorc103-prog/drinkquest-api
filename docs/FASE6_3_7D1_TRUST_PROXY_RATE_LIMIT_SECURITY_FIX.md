# FASE 6.3.7D.1 / D.1.1 — Trust proxy y rate limiting (`SEC-7A-04`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7D.1.1` — Revisión adversarial + commit local  
**Hallazgo:** `SEC-7A-04`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `2681c9ca3e0b10d07fc9e8b19e50efe10d1394dd`  
**Android:** `2.0.6` / `16` — transparente  
**Estado:** **CERRADO EN LOCAL** — commit exclusivo `SEC-7A-04`; sin migrate / merge / push / deploy.

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7d1-backend-20261207-202022\` |
| Bundle SHA-256 | `EE961FC8D0763A4BE17E17DD533808E5A9400B1F0D03AF30DA06F6F648A851CD` |
| HEAD | `2681c9c` |
| Extra | FCM migrate no ejecutada; TOCTOU R2 pre-deploy preservado |

---

## 2. Política final de confianza

| Regla | Valor |
|-------|-------|
| `trust proxy = true` | **Prohibido** (error de arranque) |
| `TRUST_PROXY_HOPS` | Entero estricto **0..5** |
| Production sin hops / hops inválido | **Fail-closed** |
| Development/test sin hops | Default **0** (socket) |
| X-Forwarded-For | Solo vía cadena hop / Express `req.ip` cuando hops>0 |
| X-Real-IP / Forwarded | **Ignorados** (fuera de política) |
| Cabeceras malformadas | Filtradas (`looksLikeIp`); sin crash |
| IPv4 / IPv6 / IPv4-mapped | Normalizados |

**Despliegue bloqueado** hasta verificar topología real Render/Cloudflare y fijar `TRUST_PROXY_HOPS` en el panel. Los candidatos `1` o `2` son hipótesis de E/F, **no** defaults de código. Un hops fijo **no** es garantía suficiente sin esa validación.

### Checklist obligatorio pre-deploy Render

1. Capturar (sin PII) cadena XFF + peer en staging/`api.drinkquest.app` y `drinkquest-api.onrender.com`.  
2. Contar saltos de proxies **propios** (CDN + plataforma).  
3. Set `TRUST_PROXY_HOPS=<N>` (0..5) en Render.  
4. Confirmar que `TRUST_PROXY` no es `true`.  
5. Smoke: spoof XFF izquierdo **no** cambia tracker; clientes distintos siguen independientes.  
6. Solo entonces autorizar deploy.

---

## 3. Rate limiting — límites **independientes** (no clave combinada)

| Dimensión | Tracker | Efecto |
|-----------|---------|--------|
| IP confiable | `ip:<normalized>` | Siempre; cambiar email **no** evade |
| Cuenta (body email auth) | `acct:<sha256[0:24]>` | Independiente; cambiar IP **no** evade |
| Sesión (JWT access validado) | `user:<sub>` | Independiente; rotación con mismo `sub` **no** evade |

`AppThrottlerGuard` incrementa **ambas** claves cuando aplica (misma cuota de ruta).  
Email normalizado como Auth (`trim` + lower). Hash solo en clave interna (generateKey la re-hashea); **no** se loguea email.

**Orden de guards:** `APP_GUARD` (throttle) corre antes que `JwtAuthGuard` de ruta → el guard valida Bearer HS256 solo para la clave `user:` (sin sustituir auth). `req.user` del body **no** se usa.

Cuotas `@Throttle` de login/register/verify/forgot/leads/health: **preservadas**.  
Límites B.5 OTP por IP (`verify-email` → `resolveClientIp`): preservados.

### Limitaciones

- Storage Throttler **en memoria** del proceso (`SEC-7A-20`) — no Redis aún.  
- HTTP **429** real in-process / staging pendiente (`SEC-7A-18` / E/F).  
- Hops productivos **no** asumidos en código.

---

## 4. Archivos del commit

1. `src/common/http/client-ip.util.ts` (+ spec)  
2. `src/common/http/trust-proxy-throttle.security.spec.ts`  
3. `src/common/guards/app-throttler.guard.ts` (+ spec)  
4. `src/config/app.config.ts`  
5. `src/main.ts`  
6. `src/app.module.ts`  
7. `src/modules/auth/auth.controller.ts`  
8. `src/modules/auth/auth.service.ts`  
9. `docs/FASE6_3_7D1_TRUST_PROXY_RATE_LIMIT_SECURITY_FIX.md`

---

## 5. Resultados de prueba (D.1.1)

| Suite | Resultado |
|-------|-----------|
| Focales IP/trust/AppThrottler | **22/22 PASS** |
| Regresión seguridad | **493 PASS**, 11 omitidas |
| Suite completa | **801 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript | **PASS** |
| Prisma validate | **OK** |

---

## 6. Pendientes `6.3.7E` / `F`

1. Validar topología Render → set `TRUST_PROXY_HOPS` (checklist arriba).  
2. HTTP 429 real.  
3. Storage Redis Throttler multi-instancia.  
4. Migración FCM.  
5. TOCTOU R2 pre-deploy.

---

## 7. Estado Git

```
fix(security): harden trusted proxy configuration and rate limit tracking
```

- Commit local exclusivo `SEC-7A-04`.  
- **No** merge / push / deploy / migrate / vars Render.
