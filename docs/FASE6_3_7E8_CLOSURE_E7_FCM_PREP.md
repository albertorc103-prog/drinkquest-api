# FASE 6.3.7E.8 — Cierre E.7 y preparación Firebase FCM

**Fecha:** 2026-12-14  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `integration/cloud-it`  
**SHA live IT-01 e IT-02:** `eaca7e0896379997253c884729825cf13c6fe44a`  
**Evidencia live E.7:** `logs/e7-r2-live-results.json`

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto | Recibido |
| 2 | Firebase IT | Recibido; proyecto `drinkquest-integration-fcm` creado |
| 3 | Android QA | Recibido; variante independiente preparada |
| 4 | Automatización backend E.8 | Recibido; script único preparado |
| 5 | Restricciones | Recibido y respetado |

## 1. Cierre documental de E.7

Corrida `rmxnqbqdw`, terminada en `2026-12-14T20:33:19.847Z`.  
Resultado: **10 PASS, 0 FAIL, 0 BLOCKED**.  
`E7_LIVE_EXIT=0`, `E7_LOCAL_AUTH_CLEARED=1`, `E7_FINAL_SERVERS=PASS`, `E7_AUTOMATE_EXECUTE=DONE`.

| Caso | Evidencia | Veredicto |
|------|-----------|-----------|
| E7-UP | subida HTTP 201 en 1010 ms; objeto presente; lectura autenticada correcta; lifecycle `ACTIVE` | PASS |
| E7-LIFE | lifecycle `ACTIVE` | PASS |
| E7-ISO | eliminación ajena HTTP 403 | PASS |
| E7-REF | attach HTTP 200; delete HTTP 200; proceso HTTP 201; objeto referenciado conservado | PASS |
| E7-DEF | job `DEFERRED`; `still_referenced:user_avatar`; lifecycle `PENDING_DELETE` | PASS |
| E7-RETRY | requeue HTTP 201; proceso HTTP 201; solo el ID autorizado; lifecycle `DELETED`; objeto ausente | PASS |
| E7-RACE | attach y delete concurrentes HTTP 200; lifecycle `PENDING_DELETE`; objeto conservado | PASS |
| E7-PHYS | `ACTIVE` → `PENDING_DELETE` → `DELETED`; objeto ausente; job ajeno rechazado | PASS |
| E7-PEND | históricos `PENDING` antes 6 y después 6; jobs ajenos sin cambio | PASS |
| E7-CLEAN | 4 owners fixture; 2 jobs fixture limpiados | PASS |

Los seis jobs `PENDING` históricos se preservaron. Los jobs ajenos no cambiaron. La limpieza quedó limitada a fixtures de la corrida.

El bucket `drinkquest-integration-test` permanece privado. Las lecturas físicas usaron acceso autenticado. Los workers globales de storage deletion y subscription cancellation permanecen deshabilitados. La verificación final de ambos servidores terminó en `E7_FINAL_SERVERS=PASS`.

Las credenciales R2 IT permanecen configuradas en IT-01 e IT-02. La corrida correcta no restaura esas variables después del éxito.

Las pruebas físicas R2 no se repiten en esta fase.

### Rechazo del controlador E.7

Tras retirar `DRINKQUEST_IT_E7_PROCESS_TOKEN`, el controlador rechazó las cuatro comprobaciones con HTTP 403.

`E7_TOKEN_REJECT=PASS`

E.7 queda cerrado documentalmente.

## 2. Arquitectura actual de notificaciones

`POST /api/v1/notifications/device-tokens` registra `{ token, platform }` con JWT. La familia sale del claim `fid` del access token. Un access sin `fid` responde 400. Una familia revocada o expirada responde 401.

`device_tokens` guarda `userId`, `token` único, `platform` y `familyId`. El mismo token FCM se reasigna al usuario y familia actuales cuando cambia la cuenta del dispositivo.

`DELETE /api/v1/notifications/device-tokens` elimina solo el token del caller.

Logout individual borra tokens de esa familia. Logout-all, cambio de contraseña, restablecimiento y cambio de rol borran todos los tokens del usuario. La eliminación de cuenta también los borra.

`FcmService` usa `firebase-admin` (`firebase-admin` ^13.10.0). Se inicializa solo si existe `FIREBASE_SERVICE_ACCOUNT_JSON`. Sin esa variable, FCM queda desactivado y el inbox sigue funcionando.

El envío privado carga solo tokens con `familyId` y refresh activo de esa familia. Los registros legacy con `familyId` nulo no reciben contenido privado. Si PostgreSQL falla, no se envía. Los tokens `registration-token-not-registered` e `invalid-registration-token` se eliminan por id de fila.

## 3. Firebase IT

Proyecto creado: `drinkquest-integration-fcm`.  
Plan: Spark.  
Aplicación registrada: `com.drinkquest.app.it`.  
Nombre: DrinkQuest QA.

La validación posterior de credenciales comprueba `type=service_account`, `project_id=drinkquest-integration-fcm`, presencia y longitud de `client_email` y `private_key`, y el sufijo de la cuenta de servicio IT. El proyecto productivo `drinkquest-d400a` se rechaza.

La autenticación posterior usa el alcance `https://www.googleapis.com/auth/firebase.messaging`. El permiso mínimo se comprueba con `messages:send` y `validate_only=true`, sin entregar un mensaje.

`FIREBASE_SERVICE_ACCOUNT_JSON` se configurará solo en IT-01 e IT-02 cuando se autorice la ejecución. Esta fase no modifica Render y no imprime claves privadas.

## 4. Android QA

Se añadió la dimensión `environment` con flavors `prod` y `qa`.

| Elemento | prod | qa |
|----------|------|----|
| Application ID | `com.drinkquest.app` | `com.drinkquest.app.it` |
| Nombre visible | DrinkQuest | DrinkQuest QA |
| API | configuración productiva existente | `https://drinkquest-api-integration-test-01.onrender.com/api/v1` |
| WebSocket | origen derivado de la API productiva | `https://drinkquest-api-integration-test-01.onrender.com` |
| Firebase | `drinkquest-d400a` | `drinkquest-integration-fcm` |
| Almacenamiento | sandbox de `com.drinkquest.app` | sandbox independiente de `com.drinkquest.app.it` |

`google-services.json` QA se localizó en Descargas por `project_id=drinkquest-integration-fcm` y `package_name=com.drinkquest.app.it`. Quedó solo en `app/src/qa/google-services.json`. El archivo productivo no se sobrescribió y conserva `drinkquest-d400a` con paquete `com.drinkquest.app`. Ambos archivos están excluidos de git. Las credenciales Admin SDK no se copiaron a Android.

La variante debug sobrescribe `API_BASE_URL`. La variante QA usa `QA_ISOLATED=true` y `API_BASE_URL_QA`, y el resolutor exige el host de IT-01 y rechaza `drinkquest-api.onrender.com`. El WebSocket sigue esa misma base y debe coincidir con `WS_ORIGIN` de IT-01.

Compilación:

- `assembleQaDebug`: `BUILD SUCCESSFUL`
- `assembleProdDebug`: `BUILD SUCCESSFUL`

Evidencia generada de `qaDebug`: `APPLICATION_ID=com.drinkquest.app.it`, `QA_ISOLATED=true`, `API_BASE_URL_QA` apunta a IT-01, `WS_ORIGIN` apunta a IT-01, `FCM_ENABLED=true`, `project_id=drinkquest-integration-fcm`, `app_name=DrinkQuest QA`.

Evidencia generada de `prodDebug`: `APPLICATION_ID=com.drinkquest.app`, `QA_ISOLATED=false`, `API_BASE_URL` conserva el host productivo, `project_id=drinkquest-d400a`, `app_name=DrinkQuest`.

Variante de Android Studio: `qaDebug`.

## 5. Automatización backend E.8

El script único es `tools/fase6-3-7e8-fcm-automate.ps1`.

En modo `execute`, preparado para una corrida posterior autorizada, el script:

1. Valida identidad, autenticación y permisos mínimos de Firebase IT.
2. Configura `FIREBASE_SERVICE_ACCOUNT_JSON` en IT-01 e IT-02 mediante la API de Render.
3. Valida aislamiento del proyecto IT y mantiene deshabilitado el worker de storage deletion.
4. Prepara el despliegue controlado del SHA `eaca7e0896379997253c884729825cf13c6fe44a` solo en IT-01 e IT-02.
5. Ejecuta los casos backend E.8.
6. Prepara el envío FCM exclusivamente a tokens QA. El envío real permanece en `0` por defecto.
7. Prepara el protocolo de recepción física Android para la variante `qaDebug`.
8. Limpia fixtures `e8.<runId>.<slot>@it.drinkquest.invalid` y retira las autorizaciones temporales.

El restablecimiento de contraseña por correo no puede leer el token enviado al dominio fixture. El caso `E8-PWD` cubre el cambio de contraseña, la solicitud de recuperación y el rechazo de un token de restablecimiento inválido.

Esta fase no ejecutó el modo `execute`, no modificó Render y no envió notificaciones reales.

Validación offline:

```text
PARSE_AUTOMATE_OK
PARSE_PLACE_OK
OFFLINE_E8_FCM_PREP=PASS
mode=prepared live_not_executed=PASS
OFFLINE_E8_FCM_CREDENTIALS=PASS
OFFLINE_E7_TOKEN_REJECT=PASS
ANDROID_QA_ISOLATION=PASS
OFFLINE_E8_FCM_AUTOMATE=PASS
E8_AUTOMATE_OFFLINE=DONE
```

Comando posterior, desde el PowerShell autenticado:

```text
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e8-fcm-automate.ps1 -Mode execute
```

Tooling:

- `tools/fase6-3-7e8-fcm-prep.mjs`
- `tools/fase6-3-7e8-fcm-live-runner.mjs`
- `tools/fase6-3-7e8-fcm-credentials.mjs`
- `tools/fase6-3-7e8-fcm-automate.ps1`
- `tools/fase6-3-7e8-place-qa-google-services.ps1`
- `tools/fase6-3-7e8-e7-token-reject.ps1`

## 6. Preflight de publicación

El diff backend de esta fase se limita a tooling y documentación E.8. Los cambios locales previos de E.7 permanecen fuera de esta publicación.

El diff Android conserva `com.drinkquest.app` en `prod` y añade `com.drinkquest.app.it` en `qa`. El resolutor exige el host de IT-01 cuando `QA_ISOLATED` es verdadero.

`app-qa-debug.apk` declara `com.drinkquest.app.it` y `DrinkQuest QA`. `app-prod-debug.apk` declara `com.drinkquest.app` y `DrinkQuest`. Ninguno contiene `private_key`, `BEGIN PRIVATE KEY`, `service_account` ni `firebase-adminsdk`.

La validación de credenciales exige `project_id=drinkquest-integration-fcm` y rechaza `drinkquest-d400a`. El permiso mínimo usa el alcance `firebase.messaging` y `validate_only`.

El controlador temporal E.7 permanece detrás de `DRINKQUEST_IT_ENV=1`, del worker deshabilitado y de `DRINKQUEST_IT_E7_PROCESS_TOKEN`. La ejecución E.8 exige que ese token siga ausente. Los tokens sintéticos usan el prefijo `e8-fcm-`. Los fixtures usan `e8.<runId>.<slot>@it.drinkquest.invalid` y se limpian también ante error. Las autorizaciones temporales se retiran en el bloque `finally`, incluso si la ejecución falla.

Los cambios Android QA quedaron resguardados en `C:\Users\Beto\Documents\vesper-android-qa-backup-e8`, sin commit ni push de la rama Android.

Validación previa a la publicación:

- Jest: 115 suites PASS, 2 skipped; 1039 tests PASS, 12 skipped.
- TypeScript `tsc --noEmit`: PASS.
- Prisma validate: PASS.
- Migraciones: 60 archivos OK.
- Prisma generate: PASS.
- Offline E.8: `OFFLINE_E8_FCM_AUTOMATE=PASS`.

## 7. Publicación

- Commit funcional publicado: `5fd345f7a9ca824104ff528b72a5535d0086dea9`
- SHA autorizado para el despliegue posterior: `5fd345f7a9ca824104ff528b72a5535d0086dea9`
- Rama publicada: `integration/cloud-it`
- `main` y `origin/main` permanecen en `01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38`
- El script local queda fijado a ese SHA autorizado exacto
- Render no se modificó y no hubo deploy

Comando exacto para la ejecución posterior desde PowerShell autenticado:

```text
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e8-fcm-automate.ps1 -Mode execute
```

## 8. GO / NO_GO

| Acción | Veredicto |
|--------|-----------|
| Cierre documental de E.7 | GO |
| `E7_TOKEN_REJECT=PASS` con cuatro HTTP 403 | GO |
| Variante Android QA y aislamiento respecto de producción | GO |
| Validación offline E.8 | GO |
| Compilación `qaDebug` y `prodDebug` | GO |
| Ejecución posterior del script `execute` en PowerShell autenticado | GO |
| Modificar Render en esta fase | NO_GO |
| Envío real de notificaciones en esta fase | NO_GO |
| Usar Firebase productivo o notificar usuarios reales | NO_GO |
| Publicación backend en `integration/cloud-it` | GO |
| Producción, `main`, merge y deploy | Sin cambios |

**Veredicto de cierre E.7: GO.**  
**Veredicto de preparación E.8 y Android QA: GO.**  
**Veredicto de modificación de Render y envío real FCM en esta fase: NO_GO.**

## 9. Restricciones respetadas

Sin cambios en producción ni en `main`. Sin sobrescritura de `google-services.json` productivo. Sin credenciales Admin SDK en Android. Sin Firebase productivo. Sin backend local. Sin notificaciones reales. Sin modificación de Render. Sin actualización de dependencias. Sin secretos impresos ni guardados en Git. Commit y push limitados a `integration/cloud-it`. Sin merge ni deploy. Android QA permanece sin publicar.
