# FASE 6.3.7E.8.9 — Validación final de privacidad FCM y cierre E.8

**Fecha de preparación:** 2026-12-15  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `integration/cloud-it`  
**SHA código probe (IT-01):** `9fe85e3d4889c23cf1f062013b7ca7dcc23557b6`  
**SHA autorizado IT-02 (sin deploy):** `5fd345f7a9ca824104ff528b72a5535d0086dea9`  
**Estado E.8:** **NO CERRADO** — pendiente evidencia real de E8-P1…E8-P6 + E8-CLEAN

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto | Recibido |
| 2 | Objetivo | Recibido |
| 3 | Implementación y preparación | Recibido |
| 4 | Matriz de pruebas y cierre | Recibido |
| 5 | Restricciones | Recibido y respetado |

## 1. Evidencia previa consolidada (no repetir)

| Ítem | Resultado |
|------|-----------|
| Dispositivo | Motorola Moto G8 Play, Android 10 |
| Firebase HTTP | 200 |
| `E8_FIREBASE_ACCEPTED` | 1 |
| `E8_PHYSICAL_RECEPTION` | PASS (tras Zen/DND OFF, E.8.8) |
| `E8_AUTOMATE_PHYSICAL_RETRY` | DONE |
| Token | longitud 142, SHA256 parcial `93fd47573330` |
| Fixtures | phya / phyb preservados (`runId=bf62938a`) |
| Sesión phya | activa al cierre de E.8.8 |
| No molestar | desactivado |
| IT-01 / IT-02 | operativos; Firebase efectivamente deshabilitado en ambos |
| 11 pruebas backend | aprobadas (no se repiten) |
| physical-retry | no se repite |

Causa raíz E.8.8: Zen Mode interceptaba visualización; Firebase ya había aceptado el envío.

## 2. Preparación E.8.9 (esta entrega)

### 2.1 Mecanismo protegido

- Controlador IT: `POST /api/v1/internal/e8/fcm-privacy/{verify-fixture,inspect,send}`
- Solo con `DRINKQUEST_IT_ENV=1` + `DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN` (≥32)
- Solo fixtures `e8.*.@it.drinkquest.invalid`
- Invoca `FcmService.sendToUserReported` / `inspectActiveBoundTokens` (misma selección que producción)
- No imprime tokens; reporta huellas, `selectedCount`, `sendInvoked`, `successCount`
- `selectedCount=0` + `sendInvoked=false` = exclusión real (no omisión del script)

### 2.2 Justificación de publicación adicional

El live actual (`AuthorizedSha` previo) **no** incluye el probe. Hace falta **una** publicación autorizada del código del probe en `integration/cloud-it` y actualizar `$AuthorizedSha`.

| Acción | Alcance | Motivo |
|--------|---------|--------|
| Publish código probe | app IT (alineación de SHA) | Única vía para invocar FcmService real desde IT |
| Env Firebase temporal | **solo IT-01** | Activación efectiva FCM |
| Env privacy token | **solo IT-01** | Autorización del probe |
| IT-02 env | sin cambio | Aislamiento |
| Producción | intacta | Restricción |

Redeploys durante `privacy-final` (tras SHA actualizado): enable (Firebase+token) + restore (retirada) en IT-01 con `deploy_only` y nuevo proceso (`FCM_*_NEW_BOOT`).

### 2.3 Artefactos

| Archivo | Rol |
|---------|-----|
| `src/modules/notifications/fcm-e8-privacy.controller.ts` | Probe IT |
| `src/modules/notifications/fcm-e8-privacy.util.ts` | Gate / fixtures |
| `src/modules/notifications/fcm.service.ts` | `sendToUserReported` + inspect |
| `tools/fase6-3-7e8-fcm-privacy.mjs` | Runner P1–P6 |
| `tools/fase6-3-7e8-fcm-automate.ps1` | Modo `privacy-final` + offline |

## 3. Matriz pendiente (evidencia real)

| Caso | Criterio | Estado |
|------|----------|--------|
| E8-P1 | phya recibe via FcmService; messageId único | PENDING |
| E8-P2 | logout phya; familia vacía; exclude sin envío | PENDING |
| E8-P3 | phyb login; token + familia asociados | PENDING |
| E8-P4 | phyb recepción física via FcmService | PENDING |
| E8-P5 | evento phya no llega a phyb | PENDING |
| E8-P6 | logout phyb; exclude efectivo | PENDING |
| E8-CLEAN | fixtures, secretos locales, Firebase IT-01, boot disabled, HTTP 200, IT-02 intacto, prod intacta | PENDING |

Separación de veredictos: aceptación Firebase ≠ recepción física ≠ exclusión de destinatarios ≠ ausencia confirmada. Notificaciones previas / en tránsito no cuentan como fallo de revocación posterior.

## 4. Comando único (PowerShell)

Validación offline (segura, sin live):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Beto\Documents\vesper\backend\tools\fase6-3-7e8-fcm-automate.ps1 -Mode offline
```

Ejecución interactiva privacy-final (**solo tras autorización de publish + flags**):

```powershell
$env:DRINKQUEST_IT_FCM_PRIVACY_AUTHORIZED='1'
$env:DRINKQUEST_IT_FCM_PRIVACY_EXECUTE='1'
$env:RENDER_API_KEY='…'
$env:DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON='…'
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Beto\Documents\vesper\backend\tools\fase6-3-7e8-fcm-automate.ps1 -Mode privacy-final
```

## 5. Procedimiento interactivo (Motorola)

1. DrinkQuest QA instalada; No molestar OFF; app en segundo plano cuando se pida recepción.
2. Credenciales: `backend\logs\e8-physical-fixtures.json` (no imprimir passwords).
3. Seguir prompts del script: P1…P6; responder `SI` solo con evidencia del **messageId** de ese paso.
4. Tras P6, el script ejecuta E8-CLEAN y restaura IT-01 aunque haya error (`finally`).
5. No declarar E.8 cerrado hasta acta con PASS reales.

## 6. Retiro del probe antes de producción

El controlador solo se registra con `DRINKQUEST_IT_ENV=1`. En producción ese flag no existe → ruta ausente (404).

Antes de integrar a `main`/producción: eliminar `FcmE8PrivacyController` + util, o mantener el gate IT y **nunca** fijar `DRINKQUEST_IT_ENV` / token / allowlist en prod. Preferible retirar el probe en el PR de merge a producción.

## 7. Cierre

`E8_CLOSED` permanece **no declarado** hasta evidencia live de la matriz §3.
