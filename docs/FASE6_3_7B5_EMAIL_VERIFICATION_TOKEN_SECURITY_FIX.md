# FASE 6.3.7B.5 / 6.3.7B.5.1 — Verificación de correo y seguridad de tokens

**Fecha:** 2026-12-07  
**Fase:** `6.3.7B.5` + `6.3.7B.5.1` — Implementación, revisión adversarial final y cierre local  
**Hallazgos:** `SEC-7A-08` + logout individual de `SEC-7A-19`  
**Backend oficial:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**Commit padre:** `e7aa3d09daa211e55691f40857b295a379afe997`  
**Cliente móvil de referencia (solo lectura):** Android `2.0.6` (`versionCode 16`)  
**Estado:** **CERRADO Y COMITEADO LOCALMENTE** — sin merge, push ni deploy.

---

## 1. Respaldo Previo Verificado

- **Directorio:** `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7b5-backend-20261207-134146\`
- **Árbol:** `789` archivos
- **Bundle:** `git bundle verify` OK — SHA-256 `DB1B59AA847B1FCA8AB27D58E24B9980B3E0C6C98481219520BBF9624C834D54`
- **HEAD empaquetado:** `e7aa3d09daa211e55691f40857b295a379afe997`

---

## 2. Revisión Final — Verificación de correo (`6.3.7B.5.1`)

| # | Punto | Veredicto |
|---|-------|-----------|
| 1 | Android 2.0.6 verify **sin** Bearer | **CONFIRMADO.** `PublicApiPaths` incluye `/auth/verify-email`; `AuthInterceptor` no inyecta JWT. Body `{ token }`. |
| 2 | Vinculación código ↔ destinatario | **CONFIRMADO.** Fila `userId`; claim atómico; con Bearer el `where` exige `userId=actor`. |
| 3 | Colisiones entre cuentas | **CONFIRMADO.** Emisión reintenta si hash activo ajeno; verify con `take:2` quema candidatos si colisionan. |
| 4 | Intentos con códigos distintos | **CONFIRMADO Y REFORZADO.** Presupuesto por **IP** (`ip:…`) o por **cuenta** (`user:…`), **no** por hash del candidato. |
| 5 | Límites independientes del hash | **CONFIRMADO.** Tras 5 fallos desde una IP, incluso el código correcto queda bloqueado para esa IP (otra IP puede usarlo). |
| 6 | Intentos distribuidos | **PARCIAL / DEFENSA EN PROFUNDIDAD.** Throttle HTTP 5/15m + contador Redis/local por IP. Botnets multi-IP siguen siendo riesgo residual de OTP 6 dígitos (limitación documentada; alargar OTP rompería Android). |
| 7 | Reenvío no reinicia límites | **CONFIRMADO.** `createVerificationToken` **no** limpia `user:`/`ip:`; solo invalida códigos previos. |
| 8 | Atomicidad verify ↔ resend | **CONFIRMADO.** Claim `updateMany` + burn en resend; carrera → un ganador. |
| 9 | Redis indisponible | **CONFIRMADO.** Contadores locales fail-closed de abuso en la instancia; mensaje uniforme. |
| 10 | Baja entropía en almacenamiento | **CONFIRMADO Y REFORZADO.** Nuevos códigos: `HMAC-SHA256(accessSecret, code)`; dual-read con `sha256` legacy ≤TTL. |
| 11 | Sin enumeración | **CONFIRMADO.** Mensaje único; resend no filtra errores Brevo al cliente. |

**Sin migración ni cambio de contrato Android.**

---

## 3. Revisión Final — Logout individual (`6.3.7B.5.1`)

| # | Punto | Veredicto |
|---|-------|-----------|
| 1 | `fid` pertenece al usuario | **CONFIRMADO.** JWT refresh debe coincidir `sub`+`fid` con fila PG; revoke acotado `familyId+userId`. |
| 2 | Access + refresh invalidados | **CONFIRMADO.** Familia `revokedAt` + Redis `auth:revoked_sid:{fid}` + JwtStrategy PG. |
| 3 | No revocar familia ajena | **CONFIRMADO.** Solo poseedor del refresh; assert JWT; tests A/B. |
| 4 | PG autoridad si Redis falla | **CONFIRMADO.** `refreshToken` activo por `familyId+userId` en cada request. |
| 5 | Rotación no reactiva familias muertas | **CONFIRMADO.** Lock + revoke familia; refresh del token cerrado falla. |
| 6 | WS entrante/saliente por familia | **CONFIRMADO.** Handshake + `revalidateSocketSession` consultan `isSessionRevoked(fid)`; disconnect filtra `familyId`. |
| 7 | Eventos Redis tardíos | **CONFIRMADO.** Predicado por familia; logout-all por `minSecurityVersion` monótono. |
| 8 | Otras sesiones activas | **CONFIRMADO.** Distinto `familyId`. |
| 9 | Compatibilidad logout-all / `sv` | **CONFIRMADO.** Sin `markRevoked` de cuenta. |
| 10 | Transición legacy sin `fid` | **CONFIRMADO.** Access sin `fid` sigue por `sv` (ventana residual ≤15m documentada). |
| 11 | Contrato logout Android 2.0.6 | **CONFIRMADO.** Body `{ refreshToken }` vía `RefreshRequest`; ruta autenticada por poseedor del refresh. |
| 12 | Rendimiento consulta familia | **CONFIRMADO.** `@@index([familyId])` en `RefreshToken`; `findFirst` selectivo `{ id }`. |

**FCM no modificado.**

---

## 4. Archivos del commit

1. `src/modules/auth/auth.service.ts`
2. `src/modules/auth/auth.controller.ts`
3. `src/modules/auth/strategies/jwt.strategy.ts`
4. `src/modules/auth/interfaces/jwt-payload.interface.ts`
5. `src/modules/auth/auth-email-logout-security.spec.ts` *(nuevo)*
6. `src/modules/auth/auth-fase51.spec.ts`
7. `src/modules/auth/auth-session-revocation-race.spec.ts`
8. `src/modules/auth/strategies/jwt.strategy.spec.ts`
9. `src/common/auth/access-revocation.service.ts`
10. `src/common/auth/access-revocation.service.spec.ts`
11. `src/common/auth/session-security.util.ts`
12. `src/common/realtime/realtime-hub.service.ts`
13. `src/common/utils/crypto.util.ts`
14. `src/sockets/chat.gateway.ts`
15. `src/modules/admin/admin-role-security.spec.ts`
16. `src/modules/admin/admin-role-security.mock.ts`
17. `docs/FASE6_3_7B5_EMAIL_VERIFICATION_TOKEN_SECURITY_FIX.md` *(nuevo)*

**Migraciones:** ninguna.

---

## 5. Resultados de pruebas (`6.3.7B.5.1`)

| Suite | Resultado |
|-------|-----------|
| Focal B.5/B.5.1 (`auth-email-logout-security` + access-revocation) | **38/38 PASS** |
| Regresión Auth/WS/Admin/Stripe/QR/Uploads/Roles | **219/219 PASS** |
| Suite completa | **686 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript | **PASS** |

---

## 6. Limitaciones

1. OTP de 6 dígitos: riesgo residual ante botnets multi-IP (contrato Android).
2. Access legacy sin `fid`: residual ≤15m tras logout individual.
3. Contadores locales ante Redis caído son por instancia (no compartidos entre réplicas).
4. FCM en logout individual pendiente (resto `SEC-7A-19`).
5. `EmailVerifiedGuard` (`SEC-7A-13`) no implementado.

---

## 7. Pendientes `6.3.7E`

1. Concurrencia física PostgreSQL (verify/resend/logout/refresh).
2. Redis real: `auth:revoked_sid:*`, `auth:email_verify_attempts:*`, Pub/Sub `familyId`.
3. Brevo smoke de reenvío sin filtrar secretos.
4. Smoke Android 2.0.6: verify sin Bearer + logout multi-dispositivo + WS una familia.
5. Ventana de códigos legacy `sha256` tras despliegue pepper HMAC.

---

## 8. Estado Git

- Mensaje: `fix(security): harden email verification and individual session revocation`
- Padre: `e7aa3d0` (`SEC-7A-11`)
- Sin merge / push / deploy
