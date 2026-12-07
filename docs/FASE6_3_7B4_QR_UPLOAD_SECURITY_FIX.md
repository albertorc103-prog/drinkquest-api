# FASE 6.3.7B.4 / 6.3.7B.4.1 — Seguridad QR y Uploads (`SEC-7A-11`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7B.4` + `6.3.7B.4.1` — Implementación, revisión adversarial final y cierre local de `SEC-7A-11`  
**Backend oficial:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama activa:** `feature/backend-security-hardening`  
**Commit padre (`HEAD` previo):** `f86eabb118aa7c4ef919f0bf28e835aeefe4a603`  
**Cliente móvil de referencia (solo lectura):** Android `2.0.6` (`versionCode 16`)  
**Estado:** **CERRADO Y COMITEADO LOCALMENTE** — sin merge, push ni deploy.

---

## 1. Respaldo Previo Verificado

- **Directorio:** `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7b4-backend-20261207-131736\`
- **Árbol:** `571` archivos
- **Bundle:** `git bundle verify` OK — SHA-256 `682D924F39D21AFAC68791548409DB46EC17FF848516E9D8AD205DD938D892F5`
- **Baseline `HEAD`:** `f86eabb118aa7c4ef919f0bf28e835aeefe4a603`

---

## 2. Revisión Final QR (`6.3.7B.4.1`)

| # | Punto | Veredicto |
|---|-------|-----------|
| 1 | Reclamo atómico ante concurrencia | **CONFIRMADO.** `updateMany` con `status=ACTIVE` + `expiresAt > now` exige `count === 1`. |
| 2 | Carrera canje ↔ cancelación/expiración/cierre BAR | **CONFIRMADO.** Revalidación de bar activo, suscripción/`qrEnabled` y menú dentro de `$transaction`; si el reclamo falla → expirado/utilizado. |
| 3 | Autorización USER efectiva en servicio | **CONFIRMADO.** Controller `@Roles(USER)` + `actor.role !== USER` → `403`. |
| 4 | Rollback QR/unlock/XP | **CONFIRMADO.** Fallo intermedio revierte sesión a `ACTIVE` y no aplica XP/unlock. **Coins:** el canje QR no otorga coins en la TX (solo `xpReward`); no hay inflación de coins en el path transaccional. |
| 5 | Sin recompensas duplicadas (incl. QR distintos) | **CONFIRMADO.** Unlock único `@@unique([userId, drinkId])` + chequeo previo “Ya desbloqueaste esta bebida”. |
| 6 | Fallos post-COMMIT (misiones/notif/feed) | **CONFIRMADO Y REFORZADO.** Efectos externos en `runPostCommitSideEffects` best-effort: el HTTP de éxito refleja el COMMIT; el reintento no puede repetir el canje. |
| 7 | Compatibilidad Android `2.0.6` | **CONFIRMADO.** Contrato `QrRedeemResponse` preservado (`drinkId`, `legacyDrinkId`, `drinkName`, `businessId`, `businessName`, `xpEarned`, `rarity`, `totalXp`). |

**Distinción:** garantías transaccionales = sesión/unlock/historial/XP; efectos externos = best-effort post-COMMIT.

---

## 3. Revisión Final Uploads + RolesGuard

| # | Punto | Veredicto |
|---|-------|-----------|
| 1 | USER → `drinks` capturas, no catálogo global | **CONFIRMADO.** Upload solo crea `uploadAsset` propio bajo `{folder}/{ownerUserId}/…`. El catálogo global/especiales se asocia vía APIs BAR (`special-drinks`) con `requireOwnedDrink`. |
| 2 | BAR no modifica medios ajenos | **CONFIRMADO.** Object keys namespaced por `ownerUserId`; DELETE exige ownership; promotions/special-drinks resuelven bar por owner. |
| 3 | Medallas Legend | **CONFIRMADO.** `medals` solo ADMIN/SA con `MODERATE_CONTENT`/`MANAGE_BARS`/`*`; flujos admin de propuestas siguen exigiendo asset propio en `medals`. |
| 4 | Promociones comerciales | **CONFIRMADO.** `promotions` requiere `MANAGE_PROMOTIONS` (BAR lo tiene; USER no). APIs de promo usan `assertOwnerCanUsePromotions`. |
| 5 | ADMIN/SUPER_ADMIN efectivos | **CONFIRMADO.** Matriz por permisos efectivos; ADMIN limitado (`VIEW_ANALYTICS`) rechazado en medals/promotions. |
| 6 | objectKey / MIME / tamaño | **CONFIRMADO.** `objectKey`/`key` cliente → 400; `detectUploadContent` + `UPLOAD_SIZE_LIMITS`. |
| 7 | Cero escrituras ante rechazo | **CONFIRMADO.** Auth de carpeta antes de `uploadObject`. |
| 8 | Limpieza best-effort si falla `uploadAsset.create` | **CONFIRMADO.** `deleteObjectsBestEffort([key])`. |
| 9 | Rutas alternativas | **CONFIRMADO.** Única ingesta: `POST /uploads/direct`; DELETE solo propio. |
| 10 | RolesGuard sin regresiones | **CONFIRMADO.** Mensajes parametrizados: USER / BAR / ADMIN; endpoints BAR conservan mensaje de negocio (`5` tests). |

---

## 4. Archivos del commit `SEC-7A-11`

1. `src/modules/qr/qr.controller.ts`
2. `src/modules/qr/qr.service.ts`
3. `src/modules/qr/qr-redeem-security.spec.ts` *(nuevo)*
4. `src/modules/uploads/upload-folder-auth.util.ts` *(nuevo)*
5. `src/modules/uploads/uploads.controller.ts`
6. `src/modules/uploads/uploads.spec.ts`
7. `src/common/guards/roles.guard.ts`
8. `src/common/guards/roles.guard.spec.ts` *(nuevo)*
9. `docs/FASE6_3_7B4_QR_UPLOAD_SECURITY_FIX.md` *(nuevo)*

**Migraciones:** ninguna.

---

## 5. Resultados de Pruebas (`6.3.7B.4.1`)

| Suite | Resultado |
|-------|-----------|
| QR / Uploads / Roles | **43/43 PASS** (`5` suites) |
| Auth/WS/Chat | **109/109 PASS** |
| Admin | **67/67 PASS** |
| Stripe | **75/75 PASS** |
| Suite completa | **661 PASS**, **13 FAIL preexistentes**, **11 omitidas** (`+28` vs baseline `633`, `0` regresiones) |
| TypeScript (`tsc` + build) | **PASS** |

### Pendientes `6.3.7E`
1. Concurrencia física PostgreSQL del reclamo `qr_sessions`.
2. Verificación R2/MinIO real: rechazo sin PutObject + cleanup real tras fallo de metadata.

---

## 6. Estado Git

- Mensaje: `fix(security): enforce atomic QR redemption and upload authorization`
- Padre preservado: `f86eabb` (`SEC-7A-05`), `31fc182`, `ec62849`, `main` @ `01f49e0`
- Sin merge / push / deploy
