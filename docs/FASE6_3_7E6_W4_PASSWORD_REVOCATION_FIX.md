# FASE 6.3.7E.6 — Corrección de revocación WSS tras cambio de contraseña

**Fecha:** 2026-12-14  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `integration/cloud-it`  
**Commit live:** `8fa981b3d120758528087c9aa75a9aed09b8533e`  
**Acta previa:** `docs/FASE6_3_7E5_E6_DISTRIBUTED_EXECUTION.md`

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto | Recibido |
| 2 | Diagnóstico | Completado con la evidencia disponible |
| 3 | Corrección autorizada | Aplicada en el árbol local |
| 4 | Validaciones | Suite, TypeScript y Prisma ejecutados |
| 5 | Restricciones | Respetadas |

## 1. Evidencia observada

E6-W4 en la corrida live:

- Fixture B registrado y conectado por WSS en IT-02.
- Cambio de contraseña en IT-01: HTTP 201, 3351 ms.
- Refresh anterior en IT-02: HTTP 401. La revocación de tokens cruzó instancias.
- El socket remoto no se observó cerrado durante 20 segundos.
- Logout individual y logout-all distribuidos sí cerraron el socket del peer.

La consulta de logs de esa ventana quedó preparada en `tools/fase6-3-7e6-w4-logs-ro.ps1` y no llegó a ejecutarse. La causa de publicación no queda demostrada por logs.

## 2. Comparación de flujos

| Flujo | securityVersion | Familias | Denylist | Desconexión |
|-------|-----------------|----------|----------|-------------|
| logout individual | no incrementa | revoca solo la familia del refresh | `auth:revoked_sid:<fid>` | por `familyId` |
| logout-all | incrementa | revoca todas | no usa denylist de cuenta | `minSecurityVersion` |
| change-password | incrementa | revoca todas y emite sesión nueva | no usa denylist de cuenta | `minSecurityVersion` posterior al commit |
| reset-password | incrementa | revoca todas | no usa denylist de cuenta | `minSecurityVersion` posterior al commit |

Los cuatro flujos publican después del commit. `forceDisconnect` ejecuta el handler local aunque falle Pub/Sub. El filtro de versión desconecta `securityVersion < minSecurityVersion` y conserva `securityVersion >= minSecurityVersion`. El filtro de familia conserva las demás familias.

Logout-all y cambio de contraseña usan el mismo aviso versionado. En la corrida live, logout-all cerró el peer y el cambio de contraseña no mostró ese cierre. La identidad del socket E6-W4 es la del fixture B conectado en IT-02 con el access emitido al registrarse.

## 3. Causa

La revocación de tokens del cambio de contraseña sí ocurrió. El cierre efectivo del socket inactivo no quedó garantizado cuando el cliente no observó la desconexión distribuida.

Un socket inactivo no vuelve a comparar `securityVersion` hasta el siguiente evento entrante, una emisión saliente o la expiración del access. La renovación de presencia no revalida la versión. Por eso un socket revocado puede permanecer abierto aunque los eventos posteriores queden bloqueados por la revalidación de sesión.

Eso es un defecto de cierre efectivo en el servidor, no un fallo de autenticación del refresh. El runner observó el estado del socket durante 20 segundos; un socket ya cerrado habría resuelto la espera como desconectado.

## 4. Corrección

- `src/sockets/chat.gateway.ts`: barrido de sesiones obsoletas cada 10 segundos fuera de tests. Expulsa sockets cuya `securityVersion` ya no coincide con PostgreSQL o cuya familia está revocada. Conserva sesiones vigentes. Si PostgreSQL no responde, el barrido no expulsa por esa indisponibilidad; los eventos siguen fallando cerrados.
- El mismo barrido se ejecuta al recibir una revocación versionada o por familia.
- `src/common/realtime/realtime-hub.service.ts`: expulsión de versiones obsoletas del usuario, conservando la versión vigente.
- Los eventos entrantes siguen revalidando sesión. Las emisiones salientes siguen comprobando `securityVersion` antes de entregar.
- Contratos HTTP y Android no cambian.

## 5. Archivos

- `src/sockets/chat.gateway.ts`
- `src/common/realtime/realtime-hub.service.ts`
- `src/common/realtime/realtime-hub-password-revocation.spec.ts`
- `tools/fase6-3-7e4-7-it-render-start.mjs`
- `tools/fase6-3-7e5-residual-startup-audit.mjs`
- `tools/fase6-3-7e5-e6-http-ws-runner.mjs`
- `tools/fase6-3-7e6-w4-logs-ro.ps1`

## 6. Validaciones

Regresiones focalizadas: 5 suites, 79 pruebas PASS.

Suite backend: 113 suites PASS, 2 skipped; 1032 pruebas PASS, 12 skipped.

TypeScript `tsc --noEmit -p tsconfig.build.json`: PASS.

Prisma `validate`: PASS. `prisma generate`: PASS. Sin conexión a PostgreSQL ni Redis reales.

Offline:

```text
OFFLINE_RESIDUAL_AUDIT=PASS
OFFLINE_E5_E6_RUNNER=PASS
OFFLINE_RESIDUAL_STARTUP=PASS
```

## 7. Revalidación real focalizada E6-W4

No ejecutada en esta fase.

Después de un despliegue IT autorizado del código corregido:

1. Autorizar solo `DRINKQUEST_IT_HTTP_E2E_AUTHORIZED=1` y `DRINKQUEST_IT_E5E6_EXECUTE=1` en el proceso local.
2. Ejecutar el caso E6-W4 contra las URL exactas de IT-01 e IT-02.
3. Esperado: cambio de contraseña HTTP 201, refresh anterior HTTP 401, socket remoto cerrado dentro de 20 segundos, sesión posterior legítima utilizable, sesión ajena intacta.
4. Limpiar solo fixtures `e5e6.*@it.drinkquest.invalid`.
5. Retirar las autorizaciones locales.

El commit live actual no contiene esta corrección. La revalidación real permanece pendiente de despliegue autorizado.

## 8. Auditoría residual en el siguiente despliegue IT

`tools/fase6-3-7e4-7-it-render-start.mjs` ejecuta la auditoría residual solo si `DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED=1`, la instancia es IT-01 y el harness permanece apagado. Por defecto registra `residual_audit_not_authorized_skip`. No repite R1–R8. No expone endpoint público. No se desplegó.

## 9. Riesgos

- El barrido consulta PostgreSQL por socket activo cada 10 segundos.
- Una sesión legítima se conserva solo si su `securityVersion` sigue coincidiendo con la base.
- La corrección no está en el commit live hasta un despliegue autorizado.
- Trust Proxy, HTTP 503 y npm audit siguen pendientes.
- La vigencia de PostgreSQL IT por API sigue sin confirmar.

## 10. GO / NO_GO

| Acción | Veredicto |
|--------|-----------|
| Corrección local y validación offline | GO |
| Revalidación live E6-W4 sobre el commit actual | NO_GO |
| Despliegue de la corrección | NO_GO en esta fase |
| Auditoría residual live | NO_GO hasta despliegue autorizado y autorización explícita |
| Repetir R1–R8 | NO_GO |

## 11. Restricciones respetadas

Sin backend local. Sin conexión a PostgreSQL ni Redis reales. Sin HTTP/WS reales. Sin cambios en Render ni en producción. Sin jobs PENDING. Sin actualización de dependencias. Sin commit, push, merge ni deploy. Sin secretos impresos.
