# FASE 6.3.7D.3 / D.3.1 — Seguridad de cuentas no verificadas (`SEC-7A-13`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7D.3.1` — Revisión adversarial + commit local  
**Hallazgo:** `SEC-7A-13`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `465cc88aa49c05f9afbb86cd69f2a018606c7696`  
**Android:** `2.0.6` / `16` — sin cambios (403 → Forbidden; sesión intacta)  
**Estado:** **CERRADO EN LOCAL** — commit exclusivo `SEC-7A-13`; sin migrate / merge / push / deploy.

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7d3-backend-20261207-210938\` |
| Bundle SHA-256 | `23CD10B934C8E406FB4391646DEACAD2ED3B53A077E39E60DC3EC1BF5325CDD4` |
| HEAD baseline | `465cc88` |
| Extra | FCM migrate, TOCTOU R2, checklist `TRUST_PROXY_HOPS` preservados |

---

## 2. Revisión adversarial D.3.1

| Criterio | Resultado |
|----------|-----------|
| Orden `EmailVerifiedGuard` → JWT embebido si falta `req.user` | PASS |
| Identidad solo de auth válida | PASS |
| `emailVerified` vigente en PostgreSQL | PASS |
| Sin bypass por claim JWT ADMIN falso | PASS |
| Exención ADMIN/SUPER_ADMIN por rol BD | PASS |
| Opt-in en mutaciones sensibles | PASS |
| Sin rutas alternativas que evadan el gate | PASS |
| Paridad HTTP / WS escritura chat | PASS |
| PG caído → 503 fail-closed | PASS |
| Recién verificado sin re-login | PASS |
| Sin efectos secundarios al rechazo | PASS |
| Operaciones protectoras OPEN | PASS (tras fix D.3.1) |

### Fix D.3.1 — operaciones protectoras (OPEN)

| Operación | Antes D.3 | D.3.1 |
|-----------|-----------|-------|
| `POST/DELETE friends/block*` | RESTRICT | **OPEN** |
| `DELETE/POST feed posts delete propio` | RESTRICT | **OPEN** |
| `DELETE chat/rooms/:id` (hideRoom) | RESTRICT | **OPEN** |
| `POST /reports` | OPEN | OPEN (sin cambio) |

WS: `WsGatewayExceptionFilter` propaga `AUTH_EMAIL_NOT_VERIFIED` (no solo `HTTP_403`).

---

## 3. Matriz definitiva (resumen)

| Ámbito | Verificación | Notas |
|--------|--------------|-------|
| Auth / verify / resend / logout* / perfil GET-PATCH / delete account / BAR assistance | OPEN | Esenciales |
| Lecturas feed/home/contenido | OPEN | Navegación |
| Block / unblock / hide room / soft-delete propio / reports | OPEN | **Protectoras** |
| daily-login / gamification / claim / history XP | RESTRICT | Recompensas |
| Feed create/like/comment/share | RESTRICT | Social escritura |
| Friends requests accept/reject/cancel/remove | RESTRICT | Social (no block) |
| Chat rooms/groups/messages/reactions HTTP | RESTRICT | |
| WS typing / send_message / toggle_reaction | RESTRICT | |
| WS join_room / read_* | OPEN | |
| QR / check-in / reviews / uploads / reservas | RESTRICT | |
| BAR comercial mutaciones | RESTRICT | |
| Admin | EXEMPT | Rol BD |

### Códigos

| Código | HTTP |
|--------|------|
| `AUTH_EMAIL_NOT_VERIFIED` | 403 |
| `AUTH_EMAIL_VERIFICATION_UNAVAILABLE` | 503 |

---

## 4. Compatibilidad Android 2.0.6

- `SafeApiCaller`: **403 → Forbidden**; **no** marca `sessionRevoked` (solo 401).
- `daily-login` / `gamification` 403: Home sigue navegable (lecturas OPEN).
- Mensaje ES en body usable; parser puede ignorar `code` → **sin cambio Android requerido**.
- Tras verify-email, mismo JWT funciona (guard relee BD).

---

## 5. Archivos del commit

### Nuevos

- `auth-email-not-verified.exception.ts`
- `require-verified-email.decorator.ts`
- `email-verification-access.service.ts` (+ spec)
- `email-verified.guard.ts` (+ spec)
- `email-verified-access.security.spec.ts`
- `docs/FASE6_3_7D3_EMAIL_VERIFIED_ACCESS_SECURITY_FIX.md`

### Modificados

- `app.module.ts`, `auth.module.ts`
- Controllers RESTRICT + protectoras OPEN
- `chat.gateway.ts`, `sockets.module.ts`, `chat-gateway-security.spec.ts`
- `ws-gateway-exception.filter.ts` (código de negocio WS)

---

## 6. Resultados de prueba (D.3.1)

| Suite | Resultado |
|-------|-----------|
| Focales email-verified | **23/23 PASS** |
| Regresión seguridad amplia | **549 PASS**, **11 omitidas** |
| Suite completa | **868 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript | **PASS** |
| Prisma validate | **OK** |

---

## 7. Pendientes físicos E/F

1. Smoke HTTP 403 `AUTH_EMAIL_NOT_VERIFIED` en staging.  
2. Round-trip WS `exception.code === AUTH_EMAIL_NOT_VERIFIED`.  
3. Opcional Android: mapear `code` en `HttpErrorBodyParser` (fuera de alcance).  
4. FCM migrate / TOCTOU R2 / `TRUST_PROXY_HOPS` — intactos.

---

## 8. Estado Git

```
fix(security): require verified email for sensitive account operations
```

- Commit local exclusivo `SEC-7A-13`.  
- **No** merge / push / deploy / migrate / vars Render.
