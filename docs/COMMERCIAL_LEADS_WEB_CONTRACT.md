# Contrato API — solicitudes comerciales (Fase 4.1 → consumo web en 4.2)

**Alcance:** backend DrinkQuest únicamente. Este documento es la fuente de verdad para integrar el formulario de la página oficial en la Fase 4.2.

**No hace:** crear usuarios BAR, establecimientos, suscripciones, cargos, QR ni privilegios comerciales. La contratación permanece bajo control administrativo.

Base URL típica: `https://<api-host>/api/v1`  
Prefijo global existente: `API_PREFIX` (por defecto `api/v1`).

---

## 1. Endpoint público definitivo

| Campo | Valor |
|-------|--------|
| Método | `POST` |
| Ruta | `/api/v1/commercial-leads` |
| Auth | Ninguna (público) |
| Content-Type | `application/json` |

### Headers opcionales

| Header | Descripción |
|--------|-------------|
| `Idempotency-Key` | Clave opaca del cliente (máx. 128 caracteres). Si se omite, el servidor deriva una clave diaria del contenido. |

---

## 2. Campos del body

### Requeridos

| Campo | Tipo | Límites / reglas |
|-------|------|------------------|
| `establishmentName` | string | 1–120 |
| `contactName` | string | 1–100 |
| `email` | string | 3–160; se normaliza a minúsculas |
| `phone` | string | 7–30; se normalizan dígitos / `+` inicial |
| `cityState` | string | 1–120 (ciudad y estado en un solo campo, como el formulario web) |
| `planInterest` | string | Ver §3 |
| `privacyAccepted` | boolean | Debe ser `true` |

### Opcionales

| Campo | Tipo | Límites / reglas |
|-------|------|------------------|
| `establishmentType` | string | máx. 80 |
| `socialLinks` | string | máx. 300 |
| `message` | string | máx. 1000 (comentarios) |
| `privacyPolicyVersion` | string | máx. 64; si se omite, usa `COMMERCIAL_LEADS_PRIVACY_VERSION` del servidor |
| `website` | string | **Honeypot.** Clientes legítimos: omitir o enviar vacío. Si tiene contenido → `200` sin persistir |

El cliente **no** puede enviar estado comercial, IDs ni flags administrativos.

---

## 3. Valores permitidos de `planInterest`

Valores de entrada (minúsculas, alineados al formulario web):

| Valor web | Enum interno |
|-----------|--------------|
| `explorer` | `EXPLORER` |
| `mixologist` | `MIXOLOGIST` |
| `legend` | `LEGEND` |
| `asesoria` | `ADVISORY` |

Cualquier otro valor → `400`.

---

## 4. Ejemplo de solicitud JSON

```json
{
  "establishmentName": "Bar Neon",
  "contactName": "Carlos Ruiz",
  "email": "carlos@ejemplo.com",
  "phone": "+52 55 9988 7766",
  "cityState": "Guadalajara, Jalisco",
  "planInterest": "mixologist",
  "establishmentType": "Rooftop",
  "socialLinks": "instagram.com/barneon",
  "message": "Nos interesa una demo la próxima semana.",
  "privacyAccepted": true,
  "privacyPolicyVersion": "2026-11-web",
  "website": ""
}
```

Header recomendado en reintentos del cliente:

```http
Idempotency-Key: web-2026-11-30-a1b2c3d4
```

---

## 5. Respuesta exitosa

**HTTP 201 o 200** (el controlador Nest no fuerza código; el cliente debe tratar `2xx` + cuerpo mínimo como éxito):

```json
{
  "received": true
}
```

La respuesta pública **nunca** incluye: id de lead, email, teléfono, estado comercial ni mensajes que revelen si el lead ya existía.

---

## 6. Códigos HTTP

| HTTP | Caso |
|------|------|
| `200` / `201` | Recibido (incluye honeypot silencioso e idempotencia/dedupe) |
| `400` | Validación: campos, plan, consentimiento, longitudes, Idempotency-Key inválido |
| `409` | Misma `Idempotency-Key` con contenido normalizado distinto (SEC-7A-15); mensaje genérico sin PII |
| `429` | Rate limit superado |
| `500` | Error interno (sin filtrar PII en cuerpo) |

---

## 7. Respuestas de error (forma típica Nest)

```json
{
  "statusCode": 400,
  "message": "Debes aceptar el aviso de privacidad.",
  "error": "Bad Request"
}
```

`message` puede ser string o arreglo de mensajes de `class-validator`.

---

## 8. Idempotencia

1. Si el cliente envía `Idempotency-Key` y ya existe un lead con esa clave **y el mismo fingerprint de contenido normalizado** → `{ received: true }` sin crear otro ni reenviar correo (SEC-7A-15).
2. Misma clave con contenido normalizado distinto → `409` genérico (`Conflicto de idempotencia.`); no expone la solicitud original ni permite sobrescritura.
3. Si no hay header, el servidor usa hash diario del contenido (email + establecimiento + contacto + teléfono + plan + ciudad).
4. Además, dedupe diario por `email + establishmentName` (UTC day): un segundo envío el mismo día con distinta clave no crea un segundo registro.
5. Fingerprint recomputable desde campos persistidos (compatible con registros legacy; sin columna extra).

Carreras concurrentes (`P2002` / advisory lock ordenado idem+dedupe) revalidan fingerprint; mismo contenido → `{ received: true }`; distinto → `409`.

---

## 9. Rate limiting

En el endpoint público: **5 solicitudes / 10 minutos** por cliente (Throttler Nest, tracking por IP detrás de `trust proxy` en producción).

Ante `429`, el cliente web debe mostrar mensaje genérico y no reintentar en bucle inmediato.

---

## 10. CORS

- Variable: `CORS_ORIGINS` (lista separada por comas).
- En producción, incluir el origen de la página oficial (p. ej. `https://drinkquest.app`).
- Peticiones sin `Origin` (apps nativas / curl) se permiten según la política existente del backend.
- No usar secretos compartidos en el frontend estático.

---

## 11. Variables de entorno relevantes

| Variable | Uso |
|----------|-----|
| `CORS_ORIGINS` | Orígenes web permitidos |
| `COMMERCIAL_LEADS_NOTIFY_TO` | Destinatario de aviso interno (default `drinkquestapp@gmail.com`) |
| `COMMERCIAL_LEADS_PRIVACY_VERSION` | Versión por defecto del aviso si el cliente no envía una |
| `MAIL_ENABLED` | Debe ser `true` para intentar correo |
| `BREVO_API_KEY` / `SMTP_*` | Transporte de correo existente |

La persistencia del lead **no** depende del éxito del correo. Si el mail está deshabilitado/no configurado, `notifyStatus` queda `SKIPPED`; si falla el envío, `FAILED` (reintento operativo futuro).

**No enviar correos reales en esta fase de desarrollo** salvo entorno controlado y autorización explícita.

---

## 12. Comportamiento ante fallos de red (cliente web)

1. Si no hay respuesta / timeout: reintentar **una** vez con el **mismo** `Idempotency-Key`.
2. Si `2xx` + `{ received: true }`: mostrar confirmación al usuario; no reenviar.
3. Si `400`: mostrar errores de validación; no reintentar el mismo payload inválido.
4. Si `429`: esperar y mostrar mensaje de “demasiados intentos”.
5. Si `5xx`: mensaje genérico; reintento opcional con la misma clave de idempotencia.

---

## 13. Tratamiento de duplicados

| Situación | Comportamiento API |
|-----------|-------------------|
| Mismo `Idempotency-Key` | Éxito sin nuevo registro |
| Mismo email + establecimiento el mismo día UTC | Éxito sin nuevo registro |
| Honeypot relleno | Éxito sin persistir |
| Día UTC distinto | Puede crear un nuevo lead (dedupe diario) |

La respuesta es idéntica en todos los casos de éxito públicos.

---

## 14. CAPTCHA / Turnstile (pendiente)

No hay CAPTCHA ni Cloudflare Turnstile contratado ni configurado en Fase 4.1.

**Necesidad futura recomendada:** evaluar Turnstile (o equivalente) en el formulario web si el honeypot + rate limit resultan insuficientes ante bots. Requiere claves de sitio (pública en web) y secreta (solo backend), y un campo de token validado en el endpoint. Queda fuera de 4.1/4.2 hasta decisión de producto.

---

## 15. Retención de datos personales (pendiente de política)

Las solicitudes contienen datos personales (nombre, email, teléfono). DrinkQuest debe definir formalmente plazos de retención, bloqueo y borrado alineados a su aviso de privacidad y obligaciones aplicables.

**Esta fase no fija plazos legales arbitrarios.** Hasta que exista política aprobada: tratar los leads como datos de contacto comercial con acceso restringido a roles administrativos (`MANAGE_BARS` / ADMIN).

---

## 16. Endpoints administrativos (referencia; no para la web pública)

Requieren `Authorization: Bearer <accessToken>` y permiso `manage_bars` (roles ADMIN / SUPER_ADMIN). USER y BAR → `403`.

| Método | Ruta | Uso |
|--------|------|-----|
| `GET` | `/api/v1/admin/commercial-leads` | Listado (`status`, `planInterest`, `q`, `page`, `limit`) |
| `GET` | `/api/v1/admin/commercial-leads/:id` | Detalle |
| `PATCH` | `/api/v1/admin/commercial-leads/:id` | Actualizar `status` (`NEW`, `CONTACTED`, `IN_NEGOTIATION`, `CONVERTED`, `REJECTED`) |

Pantallas Android admin: fuera de alcance de la Fase 4.1.
