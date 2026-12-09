# FASE 6.3.7E.4.12 — Corrección R8 y protección anti-reinicio

**Fecha:** 2026-12-09  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `integration/cloud-it`  
**Baseline previo remoto:** `aa5842bbd7d4d64ede10ffcab9c39e1c8c2776d9`  
**Publicación E.4.13:** ver §9 (commit exclusivo tooling IT + docs).  
**Alcance fix:** Solo tooling IT + documentación. Sin código productivo Nest.

---

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto (R1–R7 PASS, R8 FAIL, reinicio) | Recibido |
| 2 | Diagnóstico R8 | Completado |
| 3 | Anti-reinicio | Corregido en tooling |
| 4 | Validaciones + acta | Este documento |
| 5 | Restricciones | Respetado |

---

## 1. Causa verificable R8 (`r8_sub_exit_3` / `harness_exit_1`)

### 1.1 Evidencia del run real

| Hecho | Valor |
|-------|--------|
| R1–R7 | **PASS** (alcance real conservado) |
| R4 | 40 ops, 10 allowed, 30 blocked, hits=11, eval_errors=0; 2 clientes mismo PID |
| R8 | harness PID 80, worker PID 92; worker ready + subscribed; **timeout subscriber**; cleanup 11 keys |
| FAIL | `r8_sub_exit_3` → worker exit 3 = **timeout** |
| FAIL arranque | `harness_exit_1` → start abortaba API |
| Reinicio | Mismo harness autorizado re-ejecutado |
| RUN_ID env | `e44-cloud-20261209-01` → logs `run_id=e44-clou` (**truncado a 8**) |

### 1.2 Causa raíz (código pre-fix)

1. **Carrera subscribe/publish**  
   - Harness hacía `sleep(500ms)` fijo y luego `PUBLISH`, sin esperar confirmación de SUBSCRIBE.  
   - Worker registraba `message` **después** de `await subscribe()` → ventana donde el primer mensaje se pierde.  
   - En Render Free + Redis privado, connect/subscribe suele superar 500ms; incluso con log “subscribed”, el publish pudo ocurrir en la ventana o sin receivers efectivos.  
   - Worker timeout → `done(3)` → `r8_sub_exit_3`.

2. **Sin verificación de `PUBLISH` receivers**  
   - No se comprobaba el entero devuelto por `PUBLISH` (≥1).

3. **Anti-reinicio insuficiente**  
   - Marcador solo en `/tmp` **tras PASS**.  
   - En FAIL, `runHarnessOnce` hacía `process.exit` → Render reinicia → **re-ejecuta** el mismo RUN_ID.  
   - `run-id` truncado a 8 chars (`e44-clou`) → colisiones / logs confusos.

**No** se sustituyó Redis/pub-sub real por simulación para fabricar PASS en live; el fix alinea el protocolo ioredis (handler → subscribe → señal → publish → receivers).

### 1.3 Denylist

R8 valida semántica Redis real de clave `auth:revoked_sid:<runId>` + TTL/GET (patrón denylist). **No** ejecuta Auth Nest productivo (fuera de alcance tooling).

---

## 2. Cambios (solo tooling IT)

| Archivo | Cambio |
|---------|--------|
| `tools/fase6-3-7e4-3-redis-worker.mjs` | `message` **antes** de `subscribe`; JSON `event:subscribed` |
| `tools/fase6-3-7e4-3-redis-it-harness.mjs` | Espera `subscribed`; chequea `receivers≥1`; captura `received`; claim Redis NX; cleanup excluye claim; exit **2** si FAIL tras claim; RUN_ID completo |
| `tools/fase6-3-7e4-7-harness-run-marker.mjs` | **Nuevo** — SHA-256 completo + SET NX + suite offline |
| `tools/fase6-3-7e4-7-it-render-start.mjs` | Sin truncar RUN_ID; marcador local por hash 64; FAIL pruebas no bloquea `startApi`; log `harness_R1_R8=FAIL` |
| `tools/fase6-3-7e4-7-run-redis-it-cloud.sh` | RUN_ID completo |
| `tools/fase6-3-7e4-12-r8-offline.mjs` | **Nuevo** — suite offline R8/anti-reinicio |
| `tools/fase6-3-7e4-7-cloud-it-offline.mjs` | Marker hash completo + suite claim |

### 2.1 Anti-reinicio

| Mecanismo | Comportamiento |
|-----------|----------------|
| Redis `SET dq:e4it:harness:claimed:<sha256> NX EX 7d` | Atómico **antes** de R2–R8 (tras R1 connect) |
| Si NX falla | `RUN_REDIS_R1_R8=SKIP_CLAIMED` exit 0 |
| Cleanup | **No** borra clave claim |
| FAIL tras claim | exit **2** + marcador local; API arranca |
| `/tmp` marker | Secundario; hash completo; efímero en Free |
| Redis Free sin persistencia | Si el plan pierde datos al reiniciar instancia Redis, el claim puede desaparecer → **limitación documentada**; mitigar con nuevo RUN_ID solo cuando se autorice re-corrida |

### 2.2 Separación FAIL harness / API

- Guards IT siguen fail-closed (bloquean API si env inválido).  
- Harness tests FAIL → log `harness_tests_failed` / `harness_R1_R8=FAIL` → **igual** `startApi()`.  
- No se oculta el FAIL ni se relajan guards.

---

## 3. Validaciones offline

```text
node tools/fase6-3-7e4-12-r8-offline.mjs   → OFFLINE_E412_R8=PASS
node tools/fase6-3-7e4-3-redis-it-harness.mjs --offline → OFFLINE_HARNESS=PASS
node tools/fase6-3-7e4-7-cloud-it-offline.mjs → OFFLINE_CLOUD_IT=PASS
```

| Caso | Resultado |
|------|-----------|
| Carrera subscribe/publish (modelo) | PASS (drop demostrado + protocolo correcto) |
| Mensaje recibido / no recibido | PASS |
| PID independientes | PASS (harness≠worker) |
| Timeout exit 3 contrato | PASS |
| Reinicio tras PASS/FAIL (claim NX) | PASS |
| Authz concurrente SET NX | PASS (1 ganador) |
| Colisiones RUN_ID (hash completo) | PASS |
| Cleanup excluye claim | PASS |
| Arranque API tras FAIL harness (contrato start) | PASS (source) |
| R1–R7 semántica offline previa | Conservada (R4 suite intacta) |

---

## 4. Residuales `e44-clou` (sin conexión real)

| Patrón esperado (run truncado) | Acción pendiente |
|--------------------------------|------------------|
| `dq:e4it:e44-clou:*` | SCAN/DEL selectivo IT cuando se autorice |
| `dq:thrtl:v1:*` / `dq:wsrl:v1:*` (digests del run) | Idem |
| `online:u:e44-clou` / `online_sock:u:e44-clou:*` | Idem |
| `auth:revoked_sid:e44-clou` | Idem |
| Claim E.4.12 | Solo existe tras redeploy con fix + nueva corrida |

**No** se ejecutó limpieza global ni conexión Redis en este prompt.

Hash completo de `e44-cloud-20261209-01` (fp): `83cf4fd75397…` (SHA-256 64 hex).

---

## 5. Conservación R1–R7

Los resultados del run Render (R1–R7 PASS, R4 10/30/hits=11) se conservan como evidencia de alcance real. E.4.12 **no** invalida R1–R7; corrige R8 + anti-reinicio para la **siguiente** corrida autorizada.

---

## 6. Comando / config para repetir R1–R8

### 6.1 Nuevo RUN_ID obligatorio

El claim de `e44-cloud-20261209-01` puede existir o no según estado Redis Free. Para una corrida limpia autorizada:

```text
DRINKQUEST_IT_RUN_REDIS_HARNESS=1
DRINKQUEST_IT_REDIS_TEST_AUTHORIZED=1
DRINKQUEST_IT_REDIS_HARNESS_RUN_ID=e44-cloud-20261209-02
DRINKQUEST_IT_REDIS_HARNESS_TIMEOUT_MS=120000
```

(Solo it-01; Auto-Deploy off; Manual Deploy **una** vez.)

### 6.2 Tras PASS

Quitar/poner `DRINKQUEST_IT_RUN_REDIS_HARNESS=0` y redeploy.

### 6.3 Shell (si se autoriza sin redeploy de flags)

```bash
bash tools/fase6-3-7e4-7-run-redis-it-cloud.sh
```

Requiere los mismos env + `DRINKQUEST_REDIS_IT_URL`/`REDIS_URL` IT.

### 6.4 Requisitos previos redeploy tooling

- Tooling E.4.12 publicado en `integration/cloud-it` (E.4.13).  
- Mantener `TRUST_PROXY_HOPS` y env E.4.11.  
- **No** deploy automático en este prompt — Manual Deploy cuando ops lo autorice.

---

## 7. GO / NO_GO

### GO — Manual Deploy IT-01 (fase posterior; no en E.4.13)

1. SHA remoto E.4.13 en el servicio.  
2. Nuevo `DRINKQUEST_IT_REDIS_HARNESS_RUN_ID` (p. ej. `e44-cloud-20261209-02`).  
3. Flags solo it-01; harness off en it-02.  
4. Logs: `R8_subscribe_confirmed=PASS`, `receivers≥1`, `RUN_REDIS_R1_R8=PASS` **o** FAIL + `api_start` sin loop.  
5. Anti-reinicio: reinicio con mismo RUN_ID → `SKIP_CLAIMED` / local marker.

### NO_GO

- Deploy con **aa5842b** sin fix.  
- Reutilizar RUN_ID con claim activo.  
- Truncar RUN_ID a 8 chars.  
- Limpieza global Redis / tocar prod / merge a main.

---

## 8. Limitación marcador Redis Free

El claim `dq:e4it:harness:claimed:<sha256>` vive en Redis IT. En **Redis Free sin persistencia**, un reinicio/evicción del servicio Key Value puede **borrar** el marcador; en ese caso un nuevo arranque con el mismo RUN_ID podría re-reclamar. Mitigaciones: (1) nuevo RUN_ID solo cuando se autorice re-corrida; (2) marcador local `/tmp` (efímero entre contenedores); (3) retirar flags de harness tras la corrida.

---

## 9. Publicación E.4.13

### 9.1 Preflight

| Check | Resultado |
|-------|-----------|
| Diff limitado tooling IT + docs E.4.12 | **PASS** (sin `src/` / prisma / lockfile) |
| Handler `message` antes de SUBSCRIBE | **PASS** |
| Confirmación subscribed antes de PUBLISH | **PASS** |
| Payload + PID recepción | **PASS** |
| Claim NX antes de escrituras R2+ | **PASS** |
| Namespace sin truncar a 8 chars | **PASS** |
| Claim preservado PASS/FAIL | **PASS** |
| Guards identidad bloquean arranque | **PASS** |
| FAIL harness no bloquea API | **PASS** |
| Offline E.4.12 / harness / cloud-it | **PASS** |

### 9.2 Archivos del commit

- `tools/fase6-3-7e4-3-redis-worker.mjs`
- `tools/fase6-3-7e4-3-redis-it-harness.mjs`
- `tools/fase6-3-7e4-7-harness-run-marker.mjs` *(nuevo)*
- `tools/fase6-3-7e4-7-it-render-start.mjs`
- `tools/fase6-3-7e4-7-run-redis-it-cloud.sh`
- `tools/fase6-3-7e4-7-cloud-it-offline.mjs`
- `tools/fase6-3-7e4-12-r8-offline.mjs` *(nuevo)*
- `docs/FASE6_3_7E4_12_R8_ANTI_RESTART_FIX.md`

### 9.3 Git

| Campo | Valor |
|-------|--------|
| Rama publicada | `integration/cloud-it` únicamente |
| Commit | `f5f3540362d242747e6bdb6bcfbe680694ce4006` |
| Mensaje | `fix(it): harden Redis R8 pub/sub sync and anti-restart claim` |
| `origin/integration/cloud-it` | `f5f3540362d242747e6bdb6bcfbe680694ce4006` |
| `origin/main` | Intacta `01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38` |
| `origin/feature/backend-security-hardening` | Intacta `75d73e35b9b434ad873b70832caeba9ba7476911` |
| Force push | No |

### 9.4 Reejecución R1–R8 (config exacta)

```text
DRINKQUEST_IT_RUN_REDIS_HARNESS=1
DRINKQUEST_IT_REDIS_TEST_AUTHORIZED=1
DRINKQUEST_IT_REDIS_HARNESS_RUN_ID=e44-cloud-20261209-02
DRINKQUEST_IT_REDIS_HARNESS_TIMEOUT_MS=120000
```

Solo `DRINKQUEST_IT_INSTANCE_ID=it-01`. Tras PASS: `DRINKQUEST_IT_RUN_REDIS_HARNESS=0`.

### 9.5 Marcadores de log esperados

```text
harness_claim_ok
R8_subscribe_confirmed=PASS
R8_publish ... receivers=<N>=1+
R8_message_captured
R8_denylist_pubsub_two_processes=PASS
RUN_REDIS_R1_R8=PASS
harness_phase_done_starting_api
api_start
```

Anti-reinicio (mismo RUN_ID):

```text
harness_skip_already_claimed
# o
harness_skip already_completed
RUN_REDIS_R1_R8=SKIP_CLAIMED
```

FAIL controlado:

```text
harness_tests_failed
harness_R1_R8=FAIL
harness_phase_done_starting_api
api_start
```

### 9.6 Comprobación anti-reinicio

1. Tras una corrida (PASS o FAIL post-claim), reiniciar el Web Service **sin** cambiar RUN_ID.  
2. Esperar `SKIP_CLAIMED` o skip por marcador local — **no** repetir R2–R8.  
3. API debe seguir arrancando.

### 9.7 Auditoría residual limitada

Solo claves del namespace de corridas propias (`dq:e4it:<runId>:*`, digests throttle/ws del run, `online:*` del run, `auth:revoked_sid:<runId>`, `dq:e4it:harness:claimed:<hash>`). **Sin** DEL global ni claves ajenas. Sin conexión en E.4.13.

### 9.8 Restricciones E.4.13

Sin push main/hardening · sin merge · sin deploy · sin Redis/PG · sin Render · sin jobs · sin secretos.
