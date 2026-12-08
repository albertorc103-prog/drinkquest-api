# FASE 6.3.7D.10 / D.10.1 — Estabilidad de pruebas bar-missions (`SEC-7A-23`)

**Fecha:** 2026-12-08  
**Fases:** `6.3.7D.10` estabilización · `6.3.7D.10.1` cierre adversarial + commit local  
**Hallazgo:** `SEC-7A-23`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `ad5c7b679df57b41d79f2924d331fd51ac4d1d21`  
**Estado:** cierre local autorizado (sin merge / push / deploy).

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\Documents\vesper\backups\fase6-3-7d10-backend-20261208-104522\` |
| Contenido | módulo `bar-missions` + `package.json` / `package-lock.json` |
| Manifest | 57 archivos SHA-256 — **BACKUP_INTEGRITY=PASS** (D.10.1) |
| SHA-256 `package-lock.json` | `13D54F6C4684C7A59D1C3CC7ADEF5C9C740ED857F5E8312C7FCFDD67F9C00FD5` (match working tree) |
| Nota | Acta D.7.1 permanece dirty **fuera** del commit SEC-7A-23 |

---

## 2. Diagnóstico

### 2.1 Reproducción (baseline post-D.9.1)

| Suite | Resultado |
|-------|-----------|
| Focales D.9 | 119 PASS (referencia) |
| Regresión D.1–D.9 | 476 PASS (referencia) |
| Suite | 962 PASS, **13 FAIL**, 11 omitidas |
| bar-missions isolado | 2 suites FAIL / 13 tests FAIL / 161 PASS |

### 2.2 Causa raíz (única)

Fixtures de temporada fijos en **octubre 2026**:

- `startsAt = 2026-10-01T00:00:00Z`
- `endsAt = 2026-10-31T23:59:59Z`

La fecha de ejecución real es **2026-12-08**. El servicio productivo aplica correctamente:

```ts
isWithinSeasonWindow(season, now = new Date())
// ⇒ season.startsAt <= now && season.endsAt >= now
```

Con `now` en diciembre, la ventana está **expirada** → `eligibleToUnlock = false` aunque las condiciones de progreso estén completas → unlock no ocurre.

**Clasificación:** defecto de **pruebas/fixtures** (dependencia de calendario). **No** es defecto del servicio de misiones, XP, coins, recompensas, entitlements ni moderación.

Dependencias confirmadas:

| Factor | Hallazgo |
|--------|----------|
| Fechas fijas Oct-2026 | Sí (ambos specs fallidos) |
| `new Date()` / `Date.now` implícito | Sí (`isWithinSeasonWindow`, triggers con `occurredAt` default) |
| Vigencia / expiración | Sí — predicado de ventana |
| Zona horaria | Comparaciones en UTC vía `Date`; fallo no depende de TZ local |
| Contaminación entre pruebas | No observada como causa de los 13 FAIL |

Contraste con hardening: los 13 FAIL ya eran **preexistentes** en baseline D.9.1; no introducidos por SEC-7A-04…22. No se modificó `main`.

### 2.3 Matriz de los 13 fallos

| # | Spec | Test | Expected | Received | Causa |
|---|------|------|----------|----------|-------|
| 1 | `bar-mission-medal-progress.spec.ts` | TEST 7: 3/3 completa | `eligibleToUnlock=true` | `false` | ventana expirada |
| 2 | idem | TEST 19: completa = 1 | `eligibleToUnlock=true` | `false` | ventana expirada |
| 3 | idem | TEST 23/24: todas completas → eligible 100 | `eligibleToUnlock=true` | `false` | ventana expirada |
| 4 | idem | TEST 26/27: una completa → eligible | `eligibleToUnlock=true` | `false` | ventana expirada |
| 5 | `bar-mission-medal-fase5.spec.ts` | TEST 11-13: QR → unlock drinks | `medals.length=1` | `0` | no eligible → no unlock |
| 6 | idem | TEST 17: DRINKS-only | `medals.length=1` | `0` | idem |
| 7 | idem | TEST 18: drinks + misión ALL | `medals.length=1` | `0` | idem |
| 8 | idem | TEST 19: una notificación | `deliver` ×1 | ×0 | idem |
| 9 | idem | TEST 21-24: misión → unlock | `medals.length=1` | `0` | idem |
| 10 | idem | TEST 25: RESERVE_PARTY_OF_TWO | `medals.length=1` | `0` | idem |
| 11 | idem | TEST 28-30: ALL completo | `medals.length=1` | `0` | idem |
| 12 | idem | TEST 31/32: ANY unlock | `medals.length=1` | `0` | idem |
| 13 | idem | TEST legacy: 3× MISSION_COMPLETED | `medals.length=1` | `0` | idem |

Assertions de progreso (`current`/`progress`/`completed`) seguían pasando: solo fallaba el gate de ventana → elegibilidad/unlock.

---

## 3. Corrección (solo pruebas)

### 3.1 Archivos tocados

| Archivo | Cambio |
|---------|--------|
| `src/modules/bar-missions/bar-mission-medal-progress.spec.ts` | Reloj determinista + 5 tests de ventana |
| `src/modules/bar-missions/bar-mission-medal-fase5.spec.ts` | Reloj determinista + 2 tests futura/expirada |
| `docs/FASE6_3_7D10_BAR_MISSIONS_TEST_STABILITY_FIX.md` | Acta |

**Código productivo:** sin cambios (confirmado vía `git diff` — solo `*.spec.ts` + acta).

### 3.2 Mecánica

- `FIXED_NOW = 2026-10-15T12:00:00.000Z` (interior de la ventana del fixture).
- `beforeEach`: `jest.useFakeTimers({ advanceTimers: true })` + `setSystemTime(FIXED_NOW)`.
- `afterEach`: `jest.useRealTimers()` (sin contaminación entre suites).
- Assertions originales **preservadas** (ninguna eliminada, omitida ni debilitada).
- Cobertura nueva: vigente / futura / expirada / límites `startsAt` y `endsAt` inclusivos; unlock denegado fuera de ventana.

### 3.3 Confirmaciones de alcance

- Sin cambios a lógica de misiones, XP, coins, recompensas, entitlements ni moderación.
- Sin migraciones, sin reloj de SO, sin servicios reales, sin backend local.
- Hardenings D.1–D.9 y pendientes E/F preservados.

---

## 4. Resultados de validación

### 4.1 D.10 (inicial)

| Suite | Resultado |
|-------|-----------|
| Focales bar-missions (2 specs + ventana) | **47 PASS** |
| Suite bar-missions | **181 PASS** / 0 FAIL (20 suites; +7 ventana) |
| Regresión D.1–D.9 | **476 PASS** (42 suites) |
| Suite completa | **982 PASS**, **0 FAIL**, **11 omitidas** |
| Prisma / TypeScript | **PASS** |

### 4.2 D.10.1 (evidencia definitiva)

| Chequeo | Resultado |
|---------|-----------|
| Focales orden A (progress → fase5) | **47 PASS** |
| Focales orden B (fase5 → progress) | **47 PASS** |
| Focales repetición | **47 PASS** |
| bar-missions completo | **181 PASS** (20 suites); sin leaking / force-exit anómalo |
| Regresión D.1–D.9 | **476 PASS** (42 suites) |
| Suite completa | **982 PASS**, **0 FAIL**, **11 omitidas** |
| Prisma validate | **PASS** |
| TypeScript (`tsc --noEmit`) | **PASS** |
| Diff productivo `bar-missions/*.ts` | **0 archivos** |
| Secretos en diff | **ninguno** |

### Justificación vs objetivo 975

- Baseline: 962 PASS + 13 FAIL corregidos = **975**.
- +7 pruebas adversariales de ventana = **982 PASS**.

---

## 4.3 Revisión de estabilidad (D.10.1)

| Garantía | Evidencia |
|----------|-----------|
| 13 FAIL = defectos de prueba | Ventana Oct-2026 vs `Date.now` dic-2026; servicio correcto |
| Reloj determinista | `FIXED_NOW = 2026-10-15T12:00:00.000Z` vía `setSystemTime` |
| Restore ante fallo | `afterEach → jest.useRealTimers()` (Jest ejecuta hooks tras fail) |
| Sin contaminación | Orden A/B + suite completa; reloj real fuera de cada test |
| Sin dependencia TZ injustificada | Comparaciones `Date` UTC; fixture ISO-Z |
| Sin timers/handles huérfanos | `--forceExit` limpio; sin mensaje de leaking en D.10.1 |
| Assertions originales | Expects `eligibleToUnlock`/`medals.length`/`deliver` intactos |
| +7 ventanas | vigente, futura, expirada, startsAt/endsAt inclusivos, unlock denegado×2 |

---

## 5. Once pruebas omitidas (sin activar)

Suite: `src/modules/users/account-deletion.integration.spec.ts`  
Gate: `(enabled ? describe : describe.skip)(...)` donde `enabled = process.env.ACCOUNT_DELETION_IT === '1'`.  
Motivo: requieren PostgreSQL IT pinneado (`ACCOUNT_DELETION_IT=1` + `DATABASE_URL` host/DB autorizados). **No activadas** en esta fase (restricción: sin servicios reales / sin ampliar omitidas).

| # | Título |
|---|--------|
| 1 | identidad pinneada |
| 2 | fixtures de terceros presentes |
| 3 | ADMIN no puede hard-delete |
| 4 | USER hard-delete: tercero/chat/colección/report/QR; re-registro; storage outbox |
| 5 | BAR sin Stripe: cierra local, QR ACTIVE→EXPIRED, reserva tercero |
| 6 | BAR con Stripe: 409 + assistance idempotente |
| 7 | CommercialLead: persistencia, honeypot, idempotencia, dedupe, mail fail, sin BAR |
| 8 | permiso admin commercial leads |
| 9 | concurrencia: dos deletes USER concurrentes |
| 10 | concurrencia + dedupe CommercialLead |
| 11 | rollback: clearRevoked si falla tras markRevoked (USER) |

---

## 6. Limitaciones / pendientes

1. Acta D.7.1 sigue dirty **fuera** del commit SEC-7A-23.
2. Pendientes E/F Stripe Test Mode / concurrencia PG real **intactos**.
3. Otras fixtures de fecha fija en specs no fallidos (p. ej. Jul–Ago 2026 legacy) no tocadas: no ejercen `isWithinSeasonWindow` contra `Date.now` real.
4. IT account-deletion permanece omitida (gate `ACCOUNT_DELETION_IT` intacto).

---

## 7. Commit local SEC-7A-23 (D.10.1)

| Ítem | Valor |
|------|-------|
| Mensaje | `test(bar-missions): stabilize time-dependent mission and medal tests` |
| Archivos | 2 specs + `docs/FASE6_3_7D10_BAR_MISSIONS_TEST_STABILITY_FIX.md` |
| Excluido | acta D.7.1 + docs/tools de fases 6.3.3–6.3.7A |
| Productivo | **sin cambios** |
| Merge / push / deploy | **no** |
