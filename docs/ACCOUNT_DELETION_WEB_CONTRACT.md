# Contrato API — futura página https://drinkquest.app/eliminar-cuenta

**Fase 2.3.** No modifica la web. Sin credenciales reales en ejemplos.

Base URL producción típica: `https://<api-host>/api/v1`  
CORS: el origen `https://drinkquest.app` debe estar en `CORS_ORIGINS` del backend.

---

## 1. Autenticación

### Login

`POST /auth/login`

```json
{
  "email": "usuario@ejemplo.com",
  "password": "********",
  "intent": "USER"
}
```

Para negocio: `"intent": "BAR"`.

**200** — tokens:

```json
{
  "accessToken": "<jwt>",
  "refreshToken": "<token>",
  "user": { "id": "<uuid>", "email": "...", "role": "USER" }
}
```

**401** — credenciales incorrectas.

### Refresh

`POST /auth/refresh` — body `{ "refreshToken": "..." }` → nuevo access.

### Recuperación de contraseña

1. `POST /auth/forgot-password` `{ "email": "..." }`
2. `POST /auth/reset-password` `{ "token": "...", "newPassword": "..." }`

---

## 2. Eliminación

`POST /users/me/delete`  
Headers: `Authorization: Bearer <accessToken>`  
Throttle: **5 solicitudes / 10 minutos**.

```json
{ "password": "********" }
```

El `userId` **nunca** va en el body: sale del JWT.

### Respuesta 200

```json
{
  "deleted": true,
  "purgeStatus": "completed"
}
```

| `purgeStatus` | Significado |
|---------------|-------------|
| `completed` | DB lista; sin outboxes pendientes conocidos |
| `storage_pending` | Archivos personales aún en cola |
| `subscription_pending` | Cancelación en proveedor de pagos pendiente/bloqueada (BAR) |
| `pending` | Storage + suscripción pendientes |

**No** comunicar al usuario que Stripe ya canceló si `purgeStatus` ≠ `completed` y hay componente de suscripción.

### Errores

| HTTP | Caso |
|------|------|
| 401 | Token inválido / contraseña incorrecta / sesión revocada |
| 403 | ADMIN u otro rol no admitido |
| 404 | Usuario (o bar BAR) no encontrado |
| 429 | Rate limit |

### Roles

| Rol | Efecto |
|-----|--------|
| USER | Hard delete personal |
| BAR | Cierre comercial + hard delete titular **solo si no hay suscripción Stripe vinculada** (o override ops). Si hay Stripe y la cancelación automática no está operativa → **409** `BAR_DELETION_REQUIRES_ASSISTANCE` |
| ADMIN | 403 |

### Solicitud asistida BAR (Fase 6.1)

`POST /users/me/bar-deletion-assistance-request`  
Headers: `Authorization: Bearer <accessToken>`  
Body: `{ "password": "********", "note": "opcional" }`

**200** — `{ "requested": true, "requestId": "<uuid>", "message": "..." }`  
No elimina la cuenta ni cancela Stripe. Notifica al correo operativo (best-effort).

---

## 3. Flujo web recomendado

1. Login con intent correcto.
2. Pantalla de confirmación (copy USER/BAR alineado a la app).
3. Reautenticación: pedir contraseña otra vez.
4. `POST /users/me/delete`.
5. Descartar tokens locales; no llamar refresh.
6. Mostrar mensaje según `purgeStatus`.
7. Enlace a forgot-password si no recuerda la clave (antes del delete).

---

## 4. Ejemplo cURL (placeholders)

```bash
# Login
curl -s -X POST "$API/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"user@example.com","password":"***","intent":"USER"}'

# Delete
curl -s -X POST "$API/users/me/delete" \
  -H "Authorization: Bearer $ACCESS" \
  -H "Content-Type: application/json" \
  -d '{"password":"***"}'
```
