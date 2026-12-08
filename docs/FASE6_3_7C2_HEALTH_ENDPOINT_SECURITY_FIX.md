# FASE 6.3.7C.2 / 6.3.7C.2.1 — Seguridad del endpoint Health (`SEC-7A-07`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7C.2` implementación + `6.3.7C.2.1` cierre local  
**Hallazgo:** `SEC-7A-07` (exclusivo)  
**Backend oficial:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**Commit padre:** `7c678db9ec7d440f36a492f57c41be9ad896dfe3`  
**Cliente móvil de referencia (solo lectura):** Android `2.0.6` (`versionCode 16`)  
**Estado:** **CERRADO Y COMITEADO LOCALMENTE** — sin merge, push ni deploy.

---

## 1. Respaldo Previo Verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7c2-backend-20261207-183223\` |
| Árbol | `793` archivos (`backend-tree`) |
| Bundle | `backend-all-refs.bundle` — `git bundle verify` OK |
| SHA-256 bundle | `54BD653AEE4F66B681D868EDBE104708A883C64C8D2D73906B72D1BFB30B6938` |
| HEAD empaquetado | `7c678db9ec7d440f36a492f57c41be9ad896dfe3` |

---

## 2. Revisión final (`6.3.7C.2.1`)

| # | Punto | Veredicto |
|---|-------|-----------|
| 1 | Health público sin secretos / metadatos sensibles | **CONFIRMADO.** Sin `mailDetail`, `missingEnv`, prefijos, `len`, remitentes, hosts, stacks. |
| 2 | Diagnóstico admin con permisos efectivos | **CONFIRMADO.** `JwtAuthGuard` + `PermissionsGuard` + `MANAGE_USERS`. |
| 3 | USER/BAR no consultan diagnóstico admin | **CONFIRMADO.** Metadata + `PermissionsGuard` → `AUTH_FORBIDDEN` / 401. |
| 4 | Admin sin claves, prefijos, credenciales ni connection strings | **CONFIRMADO.** Tests de payload; `getMailStatusDetail` → `brevo_configured`/`disabled`/… |
| 5 | Caché acotada (1 slot) + expiración | **CONFIRMADO.** TTL público 5 s; mail verify 10 min. |
| 6 | Coalescencia bajo concurrencia | **CONFIRMADO.** Un solo `db`/`redis` ping por oleada. |
| 7 | Timeouts sin acumulación ilimitada de inflight | **CONFIRMADO.** Inflight null tras settle; late promises absorbidas; TTL evita stampede. |
| 8 | Críticos caídos → 503 | **CONFIRMADO.** `database` / `auth` → `status: error`. |
| 9 | Opcionales no provocan reinicio Render | **CONFIRMADO.** Redis/mail/storage degradados → **200**. |
| 10 | Rate limit compatible Render | **CONFIRMADO.** `@Throttle(120/min)`; sin `@SkipThrottle`. |
| 11 | Health disponible si Redis falla y DB/auth OK | **CONFIRMADO.** |
| 12 | Mail configurado ≠ Brevo verificado en público | **CONFIRMADO.** Público: config local; verify solo admin. |
| 13 | Sin caché saludable indefinida | **CONFIRMADO.** Errores también cacheados con TTL corto. |
| 14 | Android 2.0.6 | **CONFIRMADO.** `Map<String, Any?>` + HTTP 200 en wake-up. |

### Impacto smoke / monitoreo (sin tocar Render)

| Artefacto | Ajuste |
|-----------|--------|
| `tools/runtime-smoke.mjs` | Actualizado: exige `services.auth`; **prohíbe** `mailDetail`/`missingEnv`; sigue aceptando `ok`\|`degraded` + 200 |
| Docs históricas (`FASE6_1_PREDEPLOY`, smokes 6.3.5*) | Siguen mencionando `mailDetail` como hallazgo previo — **no reescritas**; contrato vigente = este acta |
| Render Health Check Path | Sigue `/api/v1/health` (sin cambio de infra en esta fase) |

### Ajustes futuros (documentados, no aplicados)

1. Configurar/verificar en Render el path `/api/v1/health` tras deploy del commit.
2. Actualizar runbooks internos que parseaban `mailDetail` / `missingEnv` / `services.jwt|env|prisma`.
3. Opcional: liveness `/health/live` 200 sin deps — **no** añadido (evitar superficie pública extra).
4. Reducir logs de bootstrap de Mail (`brevoKeyPrefix`/`brevoKeyLen`) en fase de hardening de logging.

---

## 3. Contratos

### Público `GET /api/v1/health`

```json
{
  "status": "ok|degraded|error",
  "services": {
    "database": "ok|error",
    "redis": "ok|degraded|error",
    "mail": "ok|degraded",
    "storage": "ok|degraded",
    "auth": "ok|error"
  },
  "timestamp": "…"
}
```

- **200** si `ok`\|`degraded`; **503** si `error` (críticos).
- Sin Brevo en vivo por request.

### Admin `GET /api/v1/admin/system/health`

Diagnóstico con `mail.state` / `mail.verify` (cache ≥10 min), `critical`/`optional`/`cache`. Sin secretos. No usar como healthcheck Render.

---

## 4. Archivos del commit

1. `src/common/health/health.service.ts` *(nuevo)*
2. `src/common/health/health.controller.ts`
3. `src/common/health/health.module.ts`
4. `src/common/health/health-endpoint-security.spec.ts` *(nuevo)*
5. `src/modules/notifications/mail.service.ts`
6. `src/modules/admin/admin.controller.ts`
7. `src/modules/admin/admin.module.ts`
8. `src/modules/admin/admin-role-security.spec.ts`
9. `tools/runtime-smoke.mjs`
10. `docs/FASE6_3_7C2_HEALTH_ENDPOINT_SECURITY_FIX.md` *(este acta)*

**Migraciones:** ninguna.

---

## 5. Resultados de pruebas (`6.3.7C.2.1`)

| Suite | Resultado |
|-------|-----------|
| Focal Health | **16/16 PASS** |
| Focal + privacidad + B.5.1 + admin-role | **95/95 PASS** |
| Regresión seguridad amplia | **336/336 PASS** |
| Suite completa | **718 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript (`tsc --noEmit`) | **PASS** |

(Conteo omitidas confirmado: **11 skipped**. PASS total 702→713 en C.2 → **718** tras +5 tests de C.2.1.)

---

## 6. Limitaciones

1. TTL 5 s puede retrasar detección de caída DB hasta ~5 s.
2. Redis degradado no provoca 503 (diseño Render).
3. Logs de bootstrap Mail aún pueden imprimir prefijo/len en servidor (fuera de HTTP).
4. `onModuleInit` de Mail puede verificar Brevo una vez al arranque.
5. Sin smoke contra servicios reales ni backend local en esta fase.

---

## 7. Validaciones reales pendientes (`6.3.7E` / `F`)

1. Render: `/api/v1/health` → 200; cuerpo sin `mailDetail`/`missingEnv`.
2. Martilleo público: cero tráfico a `api.brevo.com`.
3. DB down staging → 503 sanitizado.
4. Redis down → 200 degraded; servicio no reiniciado por health.
5. `GET /admin/system/health` con USER/BAR → 403; con ADMIN → verify cacheado.
6. Android 2.0.6 login wake-up vía `health()`.
7. Ejecutar `tools/runtime-smoke.mjs` contra staging tras deploy.

---

## 8. Estado Git

- Mensaje: `fix(security): sanitize health endpoints and bound dependency checks`
- Padre: `7c678db` (`SEC-7A-03`)
- Commits previos de hardening preservados
- Sin merge / push / deploy
