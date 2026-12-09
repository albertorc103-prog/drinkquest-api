# FASE 6.3.7E.1 — Plan de infraestructura cloud de integración

**Fecha:** 2026-12-08  
**Fase:** `6.3.7E.1` — **solo** inventario, diseño y planificación  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD candidato:** `ce78b797970aedd85980c1366f9e29a11d094631`  
**Actas consultadas:** D.13 (cierre hardening + plan E), D.14/D.14.1 (fiabilidad)  
**Alcance:** cero conexiones, cero aprovisionamiento, cero migraciones, cero commit/push/deploy.

---

## 0. Recepción del prompt

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto + respaldo | Recibido / ejecutado |
| 2 | Inventario de infraestructura | Recibido / ejecutado |
| 3 | Diseño de aislamiento | Recibido / ejecutado |
| 4 | Entregables E.1 | Recibido / ejecutado |
| 5 | Restricciones | Recibido / respetado |

---

## 1. Respaldo consolidado verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\Documents\vesper\backups\fase6-3-7e1-backend-20261208-122615\` |
| Contenido | Actas D.13/D.14/7A + subset 6.3.3H–5E6, migraciones FCM+R2, `HEAD.txt`, `COMMITS.txt` |
| Manifest SHA-256 | **13/13 OK** |
| Conectividad | **No** comprobada (restricción E.1) |

---

## 2. Baseline de código (local, ya cerrado)

| Ítem | Valor |
|------|--------|
| Commits hardening B→D.14.1 | **24** (`ec62849`…`ce78b79`) |
| Suite | **1012 PASS** / 0 FAIL / 11 omitidas |
| Regresión B/C/D | **409 PASS** |
| Prisma / TypeScript | PASS |
| Android referencia | **2.0.6** / `versionCode` **16** — sin modificar |

---

## 3. Inventario actual (documental)

> **Leyenda:** **Confirmado (docs)** = aparece en actas/guías del repo. **Propuesto (prompt/ops)** = declarado para E.1 o pendiente de verificación en dashboard. **No verificado en E.1** = sin ping/login.

### 3.1 Resumen por servicio

| Servicio | Estado documental | Identidad conocida | ¿Reutilizar? | ¿Crear? | Notas |
|----------|-------------------|--------------------|--------------|---------|-------|
| **Render backend prod** | Confirmado | `drinkquest-api` / guía `docs/RENDER.md` | **No** para E | N/A | Producción — aislamiento estricto |
| **Render PG IT** | Confirmado (Fase 6.2) | DB `drinkquest_integration_test`; host Ohio documentado en `FASE6_2_POSTGRES_INTEGRATION.md`; user `drinkquest_test` | **Sí (candidato)** | Solo si expiró/destruido | **Expiración registrada: 2026-12-30** (contexto E.1; **no** revalidada en dashboard en esta fase) |
| **Redis** | Confirmado prod (Upstash / Render KV en `PRODUCTION_INFRA.md`) | Prod vía `REDIS_URL` | **No** prod | **Sí** instancia/DB lógica IT | Multi-instancia E.3 exige Redis dedicado |
| **Cloudflare R2** | Confirmado prod | Bucket prod vía `MINIO_*` | **No** prod | **Sí** bucket o prefijo exclusivo `e2e/` | Deletes reales solo en IT |
| **Firebase FCM** | Confirmado guía `FCM_SETUP.md` | Service account prod posible | **No** prod | **Sí** proyecto Firebase **test** o SA restringido | Push solo a dispositivos QA |
| **Stripe** | Confirmado | Test Mode keys en `.env.example` | **Sí Test Mode** | Webhook endpoint IT nuevo | **Prohibido** Live Mode |
| **Brevo** | Confirmado | API key prod posible | **Parcial** | Sender/QA + key IT preferible | Solo cuentas QA; no usuarios reales |
| **GitHub** | Confirmado | `drinkquest-api` remoto documentado | **Sí** | Branch/tag IT opcional | Push **no** autorizado en E.1 |
| **Android 2.0.6/16** | Confirmado 7A | APK referencia | **Sí** (cliente estable) | No | Sin cambios de contrato |

### 3.2 PostgreSQL IT — detalle

| Campo | Valor |
|-------|--------|
| Nombre canónico docs | `drinkquest_integration_test` |
| Alias prompt | `drinkquest-integration-test` (mismo recurso; naming underscore en guards) |
| Evidencia | Fase 6.2 cerrada (2026-12-01): 58 migs, 66 tablas, IT 11 casos definidos |
| Guard anti-prod | Nombre DB pinneado; bloquea `drinkquest-db` / `NODE_ENV=production` en runners IT |
| Migraciones FCM+R2 en IT | **Pendientes** (añadidas en rama hardening; **no** aplicadas en E.1) |
| Expiración | **2026-12-30** registrada para planificación — **acción usuario:** confirmar en Render antes de E.2 |
| Reutilización | Preferente si instancia viva y URL aislada; si expiró → recrear PG Render temporal |

### 3.3 Confirmado vs propuesto

| Categoría | Ítems |
|-----------|--------|
| **Confirmado (docs)** | Prod Render+PG+Redis+R2+Brevo patrones; IT PG histórico 6.2; 11 IT account-deletion; variables `.env.example`; plan E D.13 |
| **Propuesto E.1** | Web Service Render **IT** separado; Redis IT; bucket R2 IT; Firebase test; 2 réplicas API; JWT IT; secrets IT |
| **No verificado E.1** | Estado live de PG IT, cuota Redis/R2, keys Stripe/Brevo/Firebase, salud Render |

---

## 4. Arquitectura propuesta (aislamiento)

```
                    ┌─────────────────────────────────────────┐
                    │  PRODUCCIÓN (intocable en bloque E)     │
                    │  drinkquest-api + drinkquest-db +       │
                    │  Redis prod + R2 prod + Stripe Live?    │
                    └─────────────────────────────────────────┘
                                         ✕ sin rutas cruzadas

┌──────────────────┐   ┌──────────────────┐
│ Render Web IT-A  │───│ Render Web IT-B  │  ← mismo build ce78b79+
│ (réplica 1)      │   │ (réplica 2)      │  ← E.3 pub/sub + throttle
└────────┬─────────┘   └────────┬─────────┘
         │                      │
         └──────────┬───────────┘
                    │
     ┌──────────────┼──────────────┬──────────────┐
     ▼              ▼              ▼              ▼
 PostgreSQL IT   Redis IT     R2 bucket IT   Stripe TEST
 drinkquest_     rediss://    e2e-only       + webhook IT
 integration_    dedicado     prefix e2e/
 test
     │
     └─ Brevo QA + Firebase test (opc. same org, isolated keys)
```

### 4.1 Principios de aislamiento

1. **URLs y secretos distintos** de producción (JWT, DB, Redis, R2, Stripe, Brevo, Firebase).  
2. **Guards de nombre** en runners: DB debe contener `integration_test`; abort si host/DB prod.  
3. **`NODE_ENV=production`** permitido en IT solo con `DRINKQUEST_IT_ENV=1` + allowlist de hosts (definir en E.2).  
4. Prefijos de datos: users/bars `e13_*` / `e2e_*`; object keys `e2e/…`.  
5. Stripe **exclusivamente** `sk_test_` / `pk_test_` / webhook test.  
6. Correos solo a buzones QA controlados.  
7. **Prohibido** `FLUSHDB` Redis compartido; keys `dq:e13:`.  
8. Dos instancias API **mismo** release — **prohibido** worker R2 legacy coexistente.

---

## 5. Recursos reutilizables vs por crear

### 5.1 Reutilizables (si vivos)

| Recurso | Condición |
|---------|-----------|
| PG `drinkquest_integration_test` | No expirado antes de 2026-12-30; acceso ops; backup snapshot opcional |
| Cuenta Stripe (Test Mode) | Mismos price IDs test o clones IT |
| Cuenta Brevo | Sender QA verificado; **no** lista prod |
| Cuenta Cloudflare | Org existente → **nuevo** bucket IT |
| Cuenta Render | Org existente → **nuevo** Web Service + Redis/KV IT |
| Repo GitHub | Branch `feature/backend-security-hardening` @ `ce78b79` (push futuro, no E.1) |
| Android 2.0.6 | Solo validación contrato; sin rebuild obligatorio en E.1–E.2 |

### 5.2 Por crear (propuesto)

| Recurso | Motivo |
|---------|--------|
| Render Web Service `drinkquest-api-it` (×1 mínimo; ×2 para E.3) | Aislar de prod; 2 réplicas para Redis pub/sub |
| Redis IT (`rediss://`) | Throttle distribuido + `auth:force_disconnect` |
| R2 bucket `drinkquest-it` (o equivalente) | Deletes/carreras sin tocar prod |
| Firebase project test + SA JSON | FCM fid bind sin prod |
| Stripe webhook endpoint → URL IT | Eventos test aislados |
| JWT secrets IT (nuevos) | Fail-closed distinto de prod |
| Credenciales admin seed IT | No reutilizar passwords prod |

### 5.3 Costos potenciales (**estimaciones**, no cotizaciones)

| Recurso | Orden de magnitud (estimado) | Notas |
|---------|------------------------------|-------|
| Render Web Starter ×1–2 | ~US$7–14 / mes / servicio (est.) | Free duerme — **no** apto para E.3 multi-instancia fiable |
| Render PG temporal | Plan free/low-tier o ~US$7+ (est.) | IT existente puede seguir gratis hasta expiración |
| Upstash Redis free | US$0 hasta cuota cmds (est.) | Suficiente smoke; medir E.3 |
| Cloudflare R2 | Free tier storage/egress típico (est.) | Bucket IT pequeño |
| Firebase | Spark free (est.) | Solo push QA |
| Stripe Test | US$0 | Sin cargos reales |
| Brevo | Free 300/día (est.) | Limitar a QA |

> Cifras = **estimaciones de mercado/docs públicas**, no precios contractuales. El usuario debe confirmar en dashboards antes de contratar.

---

## 6. Matriz de variables por servicio (nombres, **sin secretos**)

### 6.1 Core API / aislamiento

| Variable | IT requerido | Notas |
|----------|--------------|-------|
| `NODE_ENV` | `production` o `test` acotado | Con flag IT |
| `DRINKQUEST_IT_ENV` | `1` | Propuesto: marca entorno IT |
| `HOST` / `PORT` | Render | |
| `APP_URL` / `API_BASE_URL` | URL IT | Distinta de prod |
| `CORS_ORIGINS` | QA web si aplica | Sin localhost en enforce prod-like |
| `TRUST_PROXY_HOPS` | `1` típico CF+Render | **No** `TRUST_PROXY=true` booleano |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | **Nuevos** IT | |
| `DATABASE_URL` | PG IT only | Guard nombre DB |
| `ACCOUNT_DELETION_IT` | `1` en runners IT | Gate suite 11 |

### 6.2 Redis / throttle / sesiones

| Variable | IT |
|----------|-----|
| `REDIS_URL` | `rediss://…` IT |
| `THROTTLE_TTL_MS` / `THROTTLE_LIMIT` | Ajustar para E.5 |
| `THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE` | `1` recomendado en E |

### 6.3 Storage R2 (S3-compatible)

| Variable | IT |
|----------|-----|
| `MINIO_ENDPOINT` / `MINIO_PORT` / `MINIO_USE_SSL` / `MINIO_REGION` | Endpoint R2 IT |
| `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | Token R2 IT |
| `MINIO_BUCKET` | Bucket IT |
| `MINIO_PUBLIC_URL` | URL pública IT |
| `STORAGE_LIFECYCLE_ENFORCE` | `1` tras migrate+backfill |

### 6.4 Stripe / mail / FCM

| Variable | IT |
|----------|-----|
| `STRIPE_SECRET_KEY` | Solo `sk_test_…` |
| `STRIPE_WEBHOOK_SECRET` | Webhook IT |
| `STRIPE_PRICE_*` | Prices test |
| `STRIPE_CHECKOUT_*_URL` | Deep links QA |
| `MAIL_ENABLED` | `true` solo con Brevo QA |
| `BREVO_API_KEY` | Key IT/QA |
| `SMTP_FROM` | Sender QA verificado |
| `COMMERCIAL_LEADS_NOTIFY_TO` | Buzón QA |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Proyecto test |

### 6.5 Protección migraciones / destructivo

| Mecanismo | Descripción |
|-----------|-------------|
| Allowlist DB name | Debe incluir `integration_test` |
| Deny host prod | Abort si hostname coincide con prod documentado |
| `SKIP_DB_SEED` | `1` en IT tras fixtures controlados (evitar seed prod-like) |
| Migrate dry-run | `prisma migrate status` antes de `deploy` |
| Backfill script | Flag `--dry-run` obligatorio primera pasada |
| R2 prefix enforce | Solo keys `e2e/` en jobs IT |
| Stripe Live deny | Script preflight rechaza `sk_live_` |

---

## 7. Orden de aprovisionamiento (para el usuario en E.2+)

1. **Confirmar** PG IT vivo vs recrear (antes de 2026-12-30).  
2. Crear **Redis IT** (`rediss://`).  
3. Crear **bucket R2 IT** + token lectura/escritura limitada.  
4. Crear **Firebase test** + SA.  
5. Preparar **Stripe Test** webhook → URL placeholder (actualizar tras deploy IT).  
6. Crear **Brevo** sender/QA o confirmar aislamiento.  
7. Generar **JWT IT** (64+ bytes).  
8. Crear **Render Web Service IT** (1 instancia) apuntando a commit candidato.  
9. Cargar env IT (sin copiar secretos prod).  
10. **E.2:** `migrate status` → `migrate deploy` FCM luego lifecycle.  
11. Backfill lifecycle `--dry-run` → apply.  
12. `STORAGE_LIFECYCLE_ENFORCE=1`.  
13. Escalar a **2 instancias** para E.3.  
14. Ejecutar suites E (D.13 §8) con teardown firmado.

**E.1 no ejecuta ninguno de estos pasos.**

---

## 8. Checklist de aislamiento (GO gate)

- [ ] `DATABASE_URL` ≠ prod; nombre DB contiene `integration_test`  
- [ ] `REDIS_URL` ≠ prod  
- [ ] `MINIO_BUCKET` / `MINIO_PUBLIC_URL` ≠ prod  
- [ ] `STRIPE_SECRET_KEY` empieza por `sk_test_`  
- [ ] `JWT_*` distintos de prod  
- [ ] `APP_URL` / health IT distintos de `drinkquest-api` prod  
- [ ] Firebase project_id ≠ prod  
- [ ] Brevo notify-to ∈ buzones QA  
- [ ] Dos instancias mismo release (para E.3)  
- [ ] Documento de teardown firmado  

---

## 9. Plan de migraciones FCM / R2 (IT)

| Orden | Migración | Acción E.2 | Riesgo |
|-------|-----------|------------|--------|
| 1 | Históricas ya en IT (58 @ 6.2) | `migrate status` | Drift si IT recreada |
| 2 | `20261207200000_device_token_session_family` | `migrate deploy` | Aditivo; `family_id` NULL legacy |
| 3 | `20261208120000_storage_object_lifecycle_r2` | `migrate deploy` | Aditivo; enum `DEFERRED` + tabla lifecycle |
| 4 | Verify | `\d` / Prisma introspect | FCM column + lifecycle table |

**Rollback:** expand-only; no drop en hot path. Si falla deploy → no activar enforce; no backfill.

---

## 10. Plan de backfill lifecycle

1. Script SQL/ops (comentado en migración) desde `upload_assets` → `ACTIVE`.  
2. Primera corrida: **`--dry-run`** + conteos.  
3. Apply en ventana IT.  
4. Sample assert: N filas ACTIVE = N assets.  
5. Solo entonces `STORAGE_LIFECYCLE_ENFORCE=1`.  
6. **No** reactivar masivamente jobs `COMPLETED`+skipped históricos.

---

## 11. Estrategia de dos instancias backend

| Objetivo | Diseño |
|----------|--------|
| E.3 Redis pub/sub | IT-A e IT-B con mismo `REDIS_URL`, mismo build |
| Throttle distribuido | `RedisThrottlerStorage` + fail-closed opcional |
| Storage worker | Ambas instancias pueden pollar; claims atómicos evitan doble DeleteObject |
| Deploy | Rolling **homogéneo**; prohibido binario sin lifecycle |
| Health | `/api/v1/health` sanitizado (SEC-7A-07) en ambas |

---

## 12. Limpieza y rollback

| Ámbito | Procedimiento |
|--------|----------------|
| PG fixtures | Prefijo `e2e_`/`e13_`; delete por `runId`; sin `TRUNCATE` global |
| Redis | Delete por prefijo `dq:e13:*`; sin `FLUSHDB` |
| R2 | List+delete solo `e2e/`; verificación vacía |
| Stripe Test | Cancelar subscriptions/customers etiquetados IT |
| Firebase | Ignorar tokens QA; opcional delete devices |
| Brevo | No requiere purge; revisar logs QA |
| Render rollback | Redeploy commit previo IT **no** revierte migraciones (doc 6.2) |
| Abort E | Apagar Web Services IT; conservar PG hasta expiración o destroy consciente |

---

## 13. Acciones que deberá realizar el usuario

1. Abrir Render → confirmar estado/expiración de PG IT (**2026-12-30**).  
2. Decidir recrear PG vs reutilizar.  
3. Crear Redis IT + R2 IT + (opc.) Firebase test.  
4. Generar secretos JWT IT; **no** reutilizar prod.  
5. Confirmar Stripe Test Mode + prices.  
6. Confirmar Brevo QA sender.  
7. Autorizar E.2 (aprovisionar Web Service + migrate) en prompt dedicado.  
8. Autorizar push de rama solo cuando se pida explícitamente.  
9. Consolidar docs dirty/untracked (ver §15) en commit documental aparte.

---

## 14. Criterios GO / NO-GO para E.2

### GO (todos requeridos)

1. Respaldo E.1 verificado.  
2. PG IT confirmado vivo **o** plan de recreación aprobado.  
3. Lista de secretos IT preparados (nombres OK; valores en gestor del usuario).  
4. Redis IT + R2 IT creados **o** tickets de creación listos para ejecución inmediata en E.2.  
5. Stripe Test Mode confirmado (sin Live).  
6. Commit candidato `ce78b79` (o sucesor autorizado) inalterado en alcance hardening.  
7. Checklist aislamiento §8 rellenado.  
8. Aceptación explícita: E.2 **sí** conectará servicios y podrá migrar.

### NO-GO

- Cualquier URL/secreto sospechoso de prod.  
- PG IT expirado sin reemplazo.  
- Intención de usar bucket/Redis/Firebase prod.  
- Stripe `sk_live_`.  
- Solicitud de migrate sobre `drinkquest-db` prod.  
- Coexistencia planeada con worker R2 sin lifecycle.

**Estado E.1:** planificación lista; **NO-GO automático a ejecución** hasta autorización E.2.

---

## 15. Inventario documental dirty / untracked → consolidación segura

| Estado | Ítems (grupo) | Propuesta |
|--------|---------------|-----------|
| **Dirty** | `docs/FASE6_3_7D7_DISTRIBUTED_RATE_LIMIT_SECURITY_FIX.md` | Commit documental **aparte** cuando se autorice; no mezclar con código |
| **Untracked hardening** | `FASE6_3_7A`, `FASE6_3_7D13`, (D.14 ya commit) | Commit `docs(security): archive 7A/D.13 closure audits` |
| **Untracked 6.3.3H–5E6** | ~28 actas prod smoke | Commit `docs(ops): archive fase6.3.3–5 validation actas` |
| **Untracked tools** | `tools/fase6-3-5*` RO | Commit `chore(tools): archive readonly validation scripts` |
| **Este informe** | `FASE6_3_7E1_…` | Commit con E.2 o `docs(fase6.3.7e1): integration env plan` cuando se autorice |

**Reglas:** sin secretos; sin `.env`; sin mezclar con fix de código; D.7.1 no forzar en commits de seguridad previos sin revisión.

---

## 16. Restricciones cumplidas (E.1)

- Sin modificar main/Android/web/código productivo.  
- Sin crear servicios Render ni conectar PG/Redis/R2/Stripe/Firebase/Brevo.  
- Sin variables reales, migraciones, backfill, Docker, backend local.  
- Sin credenciales productivas ni ops destructivas.  
- Sin commit/merge/push/deploy.

**Detener aquí** — siguiente paso solo con prompt **E.2** autorizado.
