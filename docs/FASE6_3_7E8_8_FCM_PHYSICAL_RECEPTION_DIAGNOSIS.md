# FASE 6.3.7E.8.8 — Diagnóstico recepción FCM física

Dispositivo: Motorola Moto G8 Play, Android 10 API 29, ADB `ZY2276QR9G`.
Package: `com.drinkquest.app.it`.
Firebase: `drinkquest-integration-fcm` / project number `757682768242`.

## Causa raíz confirmada

Firebase aceptó los envíos y el sistema Android **sí encoló** notificaciones FCM en el canal `drinkquest_push`.
La visualización falló porque el dispositivo tiene **Zen Mode / No molestar** activo en modo `ZEN_MODE_IMPORTANT_INTERRUPTIONS`, con `mIntercept=true` sobre los registros FCM y `suppressedVisualEffects` que incluyen `NOTIFICATION_LIST`.

HTTP 200 de Firebase no equivale a visualización física.

## Evidencia clave

- `notification_enqueue` para `com.drinkquest.app.it` / `FCM-Notification:*` / `drinkquest_push`.
- Tres registros activos con `seen=false`, `airtimeCount=0`, `mIntercept=true`.
- `settings get global zen_mode` = `1`.
- Token capturado = token vivo ADB: length `142`, sha12 `93fd47573330`.

## Corrección mínima

Desactivar manualmente No molestar / Zen en el Motorola y repetir una sola prueba física en segundo plano.
No requiere cambio de código ni redeploy.
