# FASE 6.3.7D.9 / D.9.1 — Protección Stripe de establecimientos eliminados (`SEC-7A-22`)

**Fecha:** 2026-12-08  
**Fases:** `6.3.7D.9` implementación · `6.3.7D.9.1` cierre adversarial + commit local  
**Hallazgo:** `SEC-7A-22`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `b819bda00520858f599e884918b8b55ed6ca2851`  
**Estado:** cierre local autorizado (sin merge / push / deploy).

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7d9-backend-20261208-102304\` |
| Bundle SHA-256 | `1A9EA8E863A95E0369386B99AC921BB5806B30FAFD4B38747A82A7B6ACF14DA6` |
| HEAD baseline | `b819bda` |
| Nota | Acta D.7.1 post-commit **excluida** del commit SEC-7A-22 |

---

## 2. Diagnóstico

Webhooks post hard-delete podían `mutate` → `ACTIVE` + QR/promo sobre BAR con `deletedAt` / sin titular.

---

## 3. Garantías definitivas (D.9.1)

| Garantía | Comportamiento |
|----------|----------------|
| Cierre definitivo | `deletedAt != null` **o** `ownerUserId` ausente |
| Suspensión temporal | `isActive === false` **solo** → **NO** cerrado; Stripe puede recuperar |
| FOR UPDATE | Bloqueo de fila BAR; estado reevaluado **después** del lock |
| Misma TX | Check cierre + `mutate` en `$transaction` |
| Locks | Webhook: row lock BAR. Hard-delete: advisory `userId` luego UPDATE BAR. Sin lock cruzado user↔bar → sin deadlock nuevo |
| Side-effects | `notifyAfterPersisted` solo **post-commit** (no reactiva funciones) |
| BAR cerrado + webhook | Log `stripe_closed_bar_skip` → HTTP **200** (sin reintentos inútiles) |
| Fallo PG | Excepción → Stripe reintenta |
| Checkout tardío | Skip; no QR/promo |
| B.1 / pin D.8.1 | Preservados |
| Refs históricas | Intactas |
| `STRIPE_CANCEL_*` / asistencia | Intactos |

**No** se cancelan suscripciones Stripe ni se cambian políticas financieras.

---

## 4. Archivos SEC-7A-22

- `src/modules/payments/bar-commercial-state.util.ts` (+ spec)
- `src/modules/payments/stripe-subscription-sync.service.ts` (+ spec)
- `src/modules/payments/stripe-ownership.mock.ts`
- `src/modules/subscriptions/bar-subscription.service.ts` (`mutate`+`tx`, `notifyAfterPersisted`)
- Specs webhook/checkout (notify mock)
- `docs/FASE6_3_7D9_CLOSED_BAR_WEBHOOK_SECURITY_FIX.md`

---

## 5. Resultados de prueba

| Suite | Resultado |
|-------|-----------|
| Focales Stripe/B.1/D.8/D.9 + hard-delete | **119 PASS** (7 suites) |
| Regresión D.1–D.9 | **476 PASS** (42 suites) |
| Suite completa | **962 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| Prisma validate | **PASS** |
| TypeScript (`tsc --noEmit`) | **PASS** |

**E/F:** Stripe Test Mode real + carrera eliminación↔webhook en PostgreSQL real — pendientes.

---

## 6. Limitaciones

1. Concurrencia real PG no ejecutada aquí (solo mocks + diseño de locks).  
2. Skip no escribe ledger financiero extra (solo log + refs existentes).  
3. Cobros fantasma en Stripe fuera de alcance.

---

## 7. Estado Git

Commit local exclusivo SEC-7A-22. Acta D.7.1 modificada **fuera** del commit. Sin merge/push/deploy.
