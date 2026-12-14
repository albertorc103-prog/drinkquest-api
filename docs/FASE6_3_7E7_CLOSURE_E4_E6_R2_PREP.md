# FASE 6.3.7E.7 — Cierre E.4/E.6 y preparación Cloudflare R2

**Fecha:** 2026-12-14  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `integration/cloud-it`  
**SHA live IT-01 e IT-02:** `d456474757232239e99674010c9240994d2fe187`  
**Evidencia live:** `logs/e5e6-e6-w4-live-results.json`, `logs/fase6-3-7e6-continue-it.log`

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto | Recibido |
| 2 | Cierre documental | Registrado con la evidencia disponible |
| 3 | Preparación Cloudflare R2 | Preparada, sin crear recursos |
| 4 | Tooling y casos E.7 | Preparados y validados offline |
| 5 | Restricciones | Respetadas |

## 1. Despliegue observado

`logs/fase6-3-7e6-continue-it.log` registra:

- IT-01 deploy `dep-dcg1m7l9fdbs73c4aidg`, live, commit `d456474757232239e99674010c9240994d2fe187`
- IT-02 deploy `dep-dcg1m7pksfps73f5bt5g`, live, el mismo commit
- Tras la auditoría residual, IT-01 quedó live en `dep-dcg1nt4s728c73bsvudg`, mismo SHA
- Health HTTP 200 en ambas instancias
- Harness `harness_run=0`, `harness_auth=0`, `harness_begin` = 0, `harness_not_authorized_skip`
- Workers de storage deletion y subscription cancellation deshabilitados
- `CONTINUE_IT=DONE` y autorizaciones locales de la suite retiradas

Health público a las 16:46 UTC: IT-01 e IT-02 HTTP 200, database/redis/auth `ok`, storage `degraded`.

## 2. E6-W4 live

Ventana: `2026-12-14T16:42:23.293Z` → `2026-12-14T16:42:52.220Z`.  
Resultado: **13 PASS, 0 FAIL, 0 SKIP, 0 BLOCKED**. `CONTINUE_LIVE_EXIT=0`.

| Caso | Evidencia | Latencia | Veredicto |
|------|-----------|----------|-----------|
| E6-W4-REG | registro HTTP 201 | — | PASS |
| E6-W4-WS | WSS en IT-02 conectado | — | PASS |
| E6-W4 | cambio de contraseña HTTP 201; peer desconectado | cambio 3276 ms; desconexión observada 3274 ms; `pubsub_inmediato_compatible` | PASS |
| E6-W4-EVT | sin eventos protegidos; socket cerrado | — | PASS |
| E6-W4-ACCESS | access anterior HTTP 401 | 475 ms | PASS |
| E6-W4-REFRESH | refresh anterior HTTP 401 | 431 ms | PASS |
| E6-W4-HS | handshake revocado: `engine_open`, `chat_connect_error` | — | PASS |
| E6-W4-NEW | sesión posterior legítima HTTP 200; login 201 | 437 ms | PASS |
| E6-LO1 | logout individual HTTP 200; peer desconectado; refresh 401 | desconexión 845 ms; `pubsub_inmediato_compatible` | PASS |
| E6-KEEP | sesión legítima HTTP 200; socket de la otra sesión abierto | — | PASS |
| E6-W3 | logout-all HTTP 201; peer desconectado; `/users/me` posterior 401 | desconexión 111 ms; `pubsub_inmediato_compatible` | PASS |
| E6-CLEAN | `e5e6.w4-mxni3g73.w4@it.drinkquest.invalid` eliminado, HTTP 201 | — | PASS |
| E6-CLEAN | `e5e6.w4-mxni3g73.lo@it.drinkquest.invalid` eliminado, HTTP 201 | — | PASS |

La desconexión de 3274 ms queda por debajo de 8000 ms, por lo que la evidencia es compatible con Pub/Sub inmediato y no con el barrido periódico de 10 segundos. El FAIL anterior, con el socket remoto abierto durante 20 segundos sobre `8fa981b3d120758528087c9aa75a9aed09b8533e`, queda cerrado por esta revalidación sobre `d456474757232239e99674010c9240994d2fe187`.

La comprobación de eventos protegidos ante fallo de PostgreSQL permanece cubierta por código: `revalidateSocketSession` rechaza el evento con `SERVICE_UNAVAILABLE` si `findAuthSecurity` falla. Esa caída no se provocó.

**Defecto E6-W4: cerrado.**

## 3. Auditoría residual E.4

Ejecutada una sola vez, en el arranque controlado de IT-01:

- `2026-12-14T16:39:43.654492417Z` `[e4.7-it-start] residual_audit_startup_begin`
- `2026-12-14T16:39:44.559927235Z` `[e4-residual] LIVE_RESIDUAL_AUDIT=DONE readonly=1 claims_preserved=1`
- `2026-12-14T16:39:44.565553569Z` `[e4.7-it-start] residual_audit_startup_exit=0`

IT-02 no ejecutó la auditoría: `residual_audit_not_authorized_skip` y `LIVE_RESIDUAL_AUDIT` = 0.

El inventario detallado se recuperó después, en modo de solo lectura, sin repetir la auditoría E.4 ni E.6. Evidencia reportada:

- 15 patrones auditados.
- 0 residuos de ejecuciones E.4.
- 0 claves clasificadas como ajenas.
- 1 claim preservado.
- 2 contadores HTTP throttle.
- 0 contadores WS throttle.
- `RESIDUAL_LOGS_RO=DONE`.

La auditoría residual no se repitió en esta continuación.

Autorización residual retirada en IT-01:

- `RESIDUAL_FLAG deleted=True`
- deploy de desactivación `dep-dcg1nt4s728c73bsvudg`, live, mismo SHA
- `RESIDUAL_FLAG present=False enabled=False`
- comprobación final: IT-01 `residual_present=False residual_enabled=False`
- IT-02 `residual_present=False residual_enabled=False`
- arranque posterior de IT-01: `residual_audit_not_authorized_skip` a las `2026-12-14T16:41:43.654109964Z`

No se eliminaron claims. No se repitió R1–R8.

## 4. Cierre E.4 / E.6

| Elemento | Estado |
|----------|--------|
| E6-W4 y regresiones focalizadas live | Cerrado: 13 PASS |
| Auditoría residual E.4 | Ejecutada; claims preservados; autorización retirada |
| Inventario residual por patrón | Recuperado: 15 patrones, 0 residuos E.4, 0 claves ajenas, 1 claim preservado, 2 contadores HTTP throttle, 0 contadores WS throttle, `RESIDUAL_LOGS_RO=DONE` |
| Trust Proxy / rate limit por IP | Pendiente. `TRUST_PROXY_HOPS=0` |
| HTTP 503 | Pendiente. No se provocó caída de Redis ni PostgreSQL |
| npm audit | Pendiente antes de producción |
| Vigencia PostgreSQL IT | Pendiente. El listado por API devolvió 403 en el preflight |
| Storage IT | `degraded` en health hasta configurar el bucket IT aislado. El bucket ya existe; la configuración Render de R2 no se aplicó en esta fase |

E.6 queda cerrado para E6-W4. E.4 queda cerrado en ejecución residual, inventario recuperado y retiro de autorización, con los pendientes operativos anteriores intactos.

## 5. Arquitectura de almacenamiento

`StorageService` usa el cliente S3 compatible (`@aws-sdk/client-s3`) con `forcePathStyle`. La configuración sale de `src/config/minio.config.ts`.

| Variable | Uso |
|----------|-----|
| `MINIO_ENDPOINT` | Host del endpoint. Para R2: `<account_id>.r2.cloudflarestorage.com` |
| `MINIO_PORT` | `443` con TLS |
| `MINIO_USE_SSL` | `true` |
| `MINIO_REGION` | `auto` |
| `MINIO_BUCKET` | Bucket. Default de código: `drinkquest`. IT debe usar solo `drinkquest-integration-test` |
| `MINIO_PUBLIC_URL` | Base pública HTTPS del bucket IT |
| `MINIO_ROOT_USER` | Access Key ID del token R2 |
| `MINIO_ROOT_PASSWORD` | Secret Access Key del token R2 |
| `STORAGE_LIFECYCLE_ENFORCE` | `1` |
| `DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER` | `1` mientras los jobs históricos deban preservarse |

`POST /api/v1/uploads/direct` genera la object key en el servidor, sube el objeto y registra `UploadAsset` junto con lifecycle `ACTIVE`. `DELETE /api/v1/uploads/:uploadId` no borra el objeto de inmediato: encola el outbox y marca `PENDING_DELETE`.

Lifecycle: `ACTIVE` → `PENDING_DELETE` → `DELETING` → `DELETED`. `DELETING` y `DELETED` no vuelven a `ACTIVE`. El worker es el único que hace `DeleteObject`, fuera de la transacción PostgreSQL. Si el objeto sigue referenciado bajo el advisory lock, el job pasa a `DEFERRED` con `still_referenced:<motivo>` y no hay borrado físico.

El poller global reclama `PENDING`, `FAILED` y `DEFERRED` por `createdAt`. Encenderlo procesaría primero los seis jobs `PENDING` históricos. Por eso el worker global permanece apagado. Las pruebas posteriores deben procesar solo jobs de fixtures creados en la corrida.

Health `storage=degraded` es coherente con un almacenamiento IT todavía no aislado en el bucket preparado.

## 6. Bucket IT y estado R2 actual

Estado confirmado por el operador, sin crear otro bucket ni otro token en esta continuación:

- Bucket `drinkquest-integration-test` creado.
- Storage Standard.
- Public Access Disabled.
- Token `Object Read & Write` restringido al bucket IT.

Las lecturas posteriores usan `HeadObject` y `GetObject` autenticados. El acceso público permanece deshabilitado.

Credenciales de la corrida posterior, ya cargadas por el operador y no persistidas aquí: `RENDER_API_KEY`, `DQ_IT_R2_ENDPOINT`, `DQ_IT_R2_ACCESS_KEY`, `DQ_IT_R2_SECRET_KEY`, `DQ_IT_R2_BUCKET`. El mapeo previsto hacia la configuración real del backend es:

| Origen | Destino |
|--------|---------|
| host de `DQ_IT_R2_ENDPOINT` | `MINIO_ENDPOINT` |
| constante | `MINIO_PORT=443` |
| constante | `MINIO_USE_SSL=true` |
| constante | `MINIO_REGION=auto` |
| `DQ_IT_R2_BUCKET` | `MINIO_BUCKET=drinkquest-integration-test` |
| host y bucket | `MINIO_PUBLIC_URL=https://{host}/{bucket}` |
| `DQ_IT_R2_ACCESS_KEY` | `MINIO_ROOT_USER` |
| `DQ_IT_R2_SECRET_KEY` | `MINIO_ROOT_PASSWORD` |
| constante | `STORAGE_LIFECYCLE_ENFORCE=1` |
| constante | `DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER=1` |
| constante | `DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER=1` |

El endpoint debe terminar en `.r2.cloudflarestorage.com`. El bucket `drinkquest` se rechaza.

## 6.1 Bucket IT preparado

Nombre exclusivo: `drinkquest-integration-test`.

No se reutiliza el bucket ni las credenciales de producción. El guard rechaza cualquier nombre distinto, incluido `drinkquest`.

### Credenciales mínimas

1. Token de cuenta, solo para crear el bucket, con permiso `Workers R2 Storage Write`. No se carga en Render.
2. Token de objetos `Object Read & Write`, grupo `Workers R2 Storage Bucket Item Write`, limitado al recurso:

```text
com.cloudflare.edge.r2.bucket.<ACCOUNT_ID>_default_drinkquest-integration-test
```

Ese token entrega Access Key ID y Secret Access Key. Esas dos valores son los únicos secretos que deben llegar a `MINIO_ROOT_USER` y `MINIO_ROOT_PASSWORD` de IT-01 e IT-02. Un token `Admin Read & Write` no se usa en el runtime IT porque alcanza todos los buckets de la cuenta.

Los tokens de objeto solo operan por la API S3. No sirven para crear el bucket por la API REST.

### Creación automatizada, no ejecutada

Cloudflare permite crear el bucket con:

```text
POST https://api.cloudflare.com/client/v4/accounts/{account_id}/r2/buckets
Authorization: Bearer <token de cuenta con Workers R2 Storage Write>
Content-Type: application/json

{"name":"drinkquest-integration-test","storageClass":"Standard"}
```

Jurisdicción por defecto, salvo decisión posterior. El token de creación no se imprime ni se solicita en el chat.

El token restringido puede crearse después por API de tokens, con la política de bucket anterior, o desde el panel R2 con `Object Read & Write` y alcance solo a `drinkquest-integration-test`.

La cuenta debe tener R2 ya disponible. Esta preparación no contrata el servicio ni crea el bucket.

## 7. Casos E.7 preparados

| Caso | Comprobación posterior |
|------|------------------------|
| E7-UP | Subida y lectura de objetos del fixture |
| E7-LIFE | Lifecycle `ACTIVE`, `PENDING_DELETE`, `DELETING`, `DELETED` |
| E7-PHYS | Eliminación física solo tras `DELETING` y sin referencias vivas |
| E7-REF | Objeto referenciado no se borra |
| E7-DEF | Referencia viva produce `DEFERRED` y `still_referenced` |
| E7-RACE | Adjuntar y eliminar concurrentes no resucitan ni borran un objeto protegido |
| E7-RETRY | Fallo del worker deja `FAILED` o conserva `DELETING`; el reintento no toca jobs ajenos |
| E7-ISO | Un usuario fixture no lee ni elimina uploads de otro |
| E7-CLEAN | Limpieza solo de objetos cuyo owner es fixture de la corrida |
| E7-PEND | Los seis jobs `PENDING` históricos, prefijo `avatars/it-`, conservan id y estado |

Fixtures: emails `e7.<runId>.<slot>@it.drinkquest.invalid`. No se limpia `avatars/it-%` ni objetos de owners ajenos.

Tooling:

- `tools/fase6-3-7e7-r2-prep.mjs`
- `tools/fase6-3-7e7-r2-live-runner.mjs`
- `tools/fase6-3-7e7-residual-logs-ro.ps1`

Validación offline ejecutada:

```text
bucket_identity=PASS
fixture_guards=PASS
historical_pending_preserve=PASS
cleanup_isolation=PASS
worker_stays_disabled=PASS
create_blocked=PASS
OFFLINE_E7_R2_PREP=PASS
mode=prepared live_not_executed=PASS
OFFLINE_RESIDUAL_STARTUP=PASS
OFFLINE_RESIDUAL_AUDIT=PASS
```

## 8. Procedimiento agrupado de ejecución posterior

1. Confirmar que la cuenta Cloudflare ya tiene R2. No contratar un plan nuevo desde esta fase.
2. Crear únicamente el bucket `drinkquest-integration-test`.
3. Crear el token `Object Read & Write` limitado a ese bucket. No reutilizar credenciales productivas.
4. Cargar en IT-01 e IT-02 solo las variables de la sección 5, con `MINIO_BUCKET=drinkquest-integration-test` y el worker de storage todavía en `1`.
5. Verificar identidad del bucket antes de cualquier escritura. Abortar si el nombre no coincide.
6. Autorizar la corrida live solo en ese momento con `DRINKQUEST_IT_R2_E7_AUTHORIZED=1` y `DRINKQUEST_IT_R2_E7_EXECUTE=1`.
7. Ejecutar los casos E7-UP a E7-PEND contra IT, procesando únicamente jobs de fixtures.
8. Confirmar que los seis jobs `PENDING` históricos siguen `PENDING`.
9. Limpiar solo fixtures de la corrida.
10. Retirar las autorizaciones locales. No activar el worker global.

La ejecución live permanece diferida hasta que existan el bucket y el token.

## 9. Costos previstos

Tarifa pública de R2 Standard consultada para esta preparación:

- Almacenamiento: 10 GB-mes incluidos al mes; después, USD 0.015 por GB-mes en la tarifa vigente de diciembre de 2026 para suscripciones anteriores a 2027.
- Class A: 1 millón de operaciones incluidas; después, USD 4.50 por millón.
- Class B: 10 millones de operaciones incluidas; después, USD 0.36 por millón.
- Egress: sin cargo.
- Buckets: los primeros 100000 incluidos.

La suite E.7 usa objetos pequeños y un número bajo de operaciones, dentro de la franquicia mensual si la cuenta todavía la conserva. Si la franquicia ya estuviera consumida, el costo de esta suite seguiría siendo de centavos. No se usa la clase Infrequent Access.

## 10. GO / NO_GO

| Acción | Veredicto |
|--------|-----------|
| Cierre documental de E6-W4 | GO |
| Cierre de ejecución residual E.4 y retiro de autorización | GO |
| Inventario residual detallado por patrón | GO. Recuperado sin repetir la auditoría |
| Preparación E.7 y validación offline | GO |
| Automatización E.7 preparada y validada offline | GO |
| Crear otro bucket o token R2 | NO_GO |
| Ejecución live E.7, conexiones reales y deploy | NO_GO en esta fase |
| Publicar el procesador selectivo | NO_GO hasta autorización posterior de commit y push |
| Activar worker global o procesar jobs históricos | NO_GO |
| Producción, `main`, commit, push, merge y deploy | Sin cambios |

**Veredicto de preparación y automatización offline E.7: GO.**  
**Veredicto de ejecución live R2: NO_GO.** El procesador selectivo está solo en el árbol local. El SHA publicado `d456474757232239e99674010c9240994d2fe187` no contiene `processAuthorizedJobIds`. El modo `execute` aborta con `selective_processor_not_published` mientras ese código no esté en `origin/integration/cloud-it`.

## 11. Restricciones respetadas

Sin cambios en producción ni en `main`. Sin backend local. Sin conexión a R2 productivo. Sin buckets ni tokens creados. Sin workers globales activados. Sin jobs históricos procesados. Sin repetición de E.5/E.6. Sin contratación de servicios. Sin secretos impresos. Sin commit, push, merge ni deploy. Sin repetición de la auditoría residual ni de R1–R8.

## 12. Continuación y automatización R2

La preparación anterior no se repitió. No se creó otro bucket ni otro token. No se ejecutaron conexiones reales, commit, push ni deploy.

Archivos de esta continuación:

- `tools/fase6-3-7e7-r2-automate.ps1`
- `tools/fase6-3-7e7-r2-auth-check.mjs`
- `tools/fase6-3-7e7-r2-live-runner.mjs`
- `src/modules/uploads/storage-e7-job-select.util.ts`
- `src/modules/uploads/storage-e7-job-select.util.spec.ts`
- `src/modules/uploads/storage-e7-jobs.controller.ts`
- `src/modules/uploads/storage-deletion.service.ts`
- `src/modules/uploads/uploads.module.ts`

El worker global permanece deshabilitado. El procesamiento posterior usa solo IDs autorizados de fixtures E.7. Se rechazan claves históricas con prefijo `avatars/it-`, jobs ajenos y estados no reclamables. `processAuthorizedJobIds` no llama a `claimJobs` ni a `requeueStaleProcessing`. Los seis jobs `PENDING` históricos y cualquier otro job ajeno quedan fuera de esa selección. El endpoint interno exige `DRINKQUEST_IT_ENV=1`, worker global apagado y el token `DRINKQUEST_IT_E7_PROCESS_TOKEN`.

El modo `execute`, reservado para después, comprueba presencia de credenciales sin imprimir valores, mapea `DQ_IT_R2_*` a `MINIO_*`, valida autenticación e identidad del bucket con `ListObjectsV2` de una clave, prechequea IT-01 e IT-02, exige el procesador selectivo publicado, configura solo esas variables IT, despliega el SHA de `origin/integration/cloud-it`, ejecuta los casos físicos y retira el token de proceso.

Validación offline de esta continuación:

```text
PARSE_OK
bucket_identity=PASS
fixture_guards=PASS
historical_pending_preserve=PASS
cleanup_isolation=PASS
worker_stays_disabled=PASS
create_blocked=PASS
OFFLINE_E7_R2_PREP=PASS
mode=prepared live_not_executed=PASS
MAP_MINIO=MINIO_ENDPOINT,MINIO_PORT,MINIO_USE_SSL,MINIO_REGION,MINIO_BUCKET,MINIO_PUBLIC_URL,MINIO_ROOT_USER,MINIO_ROOT_PASSWORD
WORKER_SELECTION=explicit_authorized_job_ids
HISTORICAL_PENDING_PRESERVE=6
OFFLINE_E7_AUTOMATE=PASS
E7_AUTOMATE_OFFLINE=DONE
storage-e7-job-select.util.spec.ts: 4 passed
storage-deletion.service.spec.ts: PASS
Tests: 21 passed
TSC_OK
HEAD d456474757232239e99674010c9240994d2fe187
main 01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38
origin/main 01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38
```

Comando exacto para la ejecución posterior, desde PowerShell autenticado, después de publicar el procesador selectivo en `integration/cloud-it`:

```text
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e7-r2-automate.ps1 -Mode execute
```

Ese comando no se ejecutó en esta fase.

## 13. Preflight de publicación E.7

Revisión previa a publicar:

- El controlador interno se registra solo si `DRINKQUEST_IT_ENV=1`. Fuera de IT responde como ruta ausente.
- El acceso exige entorno IT, worker global deshabilitado, token de proceso de al menos 32 caracteres, bucket `drinkquest-integration-test` y cabecera `x-drinkquest-e7-process`.
- Las solicitudes sin token o con token distinto se rechazan.
- Los IDs de owner deben ser UUID y pertenecer a fixtures E.7 acreditados por email `e7.<run>.<slot>@it.drinkquest.invalid`, nombre `E7 Fixture` y rol `USER`.
- Los jobs históricos, ajenos, marcadores de fixture y estados no reclamables se rechazan.
- La reclamación incluye id, objectKey, formerUserId y estado. Tras reclamar se relee la fila y, si la identidad cambió, se restaura el estado previo sin procesar.
- `MINIO_PUBLIC_URL` solo construye la URL almacenada del objeto. No habilita acceso público. Las lecturas físicas usan `HeadObject` y `GetObject` autenticados.
- Si el script falla después de tocar configuración, restaura los valores previos, retira el token temporal y deja el worker global deshabilitado.

Validación previa:

- Suite completa: 115 suites PASS, 2 skipped; 1039 pruebas PASS, 12 skipped.
- TypeScript: PASS.
- Prisma validate: PASS.
- Migraciones: 60 archivos OK.
- Offline E.7: `OFFLINE_E7_AUTOMATE=PASS`.
