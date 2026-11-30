# Eliminación definitiva de cuentas USER (Fase 2.1)

## Resumen

`POST /api/v1/users/me/delete` realiza **hard delete** exclusivo para rol `USER`:

1. Verifica JWT + contraseña.
2. Marca denylist Redis + fuerza desconexión WebSocket (todas las instancias vía pub/sub).
3. Anonimiza chat propio (sin borrar salas DIRECT ni mensajes de terceros).
4. Cancela/anonimiza reservas del usuario (conserva filas operativas del bar).
5. Borra progreso, social, feed propio, tokens.
6. Encola borrado de objetos personales (outbox `storage_deletion_jobs`).
7. Hard-delete del row `users` (libera el email).

## Contratos

```json
{ "deleted": true, "purgeStatus": "completed" | "storage_pending" }
```

- `deleted: true` — cuenta terminada; PII retirada de PostgreSQL; acceso revocado.
- `purgeStatus` — si hay archivos pendientes en outbox. Android puede ignorar el campo.

## Admin vs usuario

| Mecanismo | Quién | Efecto |
|-----------|-------|--------|
| Hard delete | Usuario USER (`/users/me/delete`) | Borra row; email libre para **nuevo** userId |
| Soft-delete | Admin (`softDeleteUser`) | `deletedAt`; **no** reactivación en register |

Cuentas soft-deleted históricas **no** se purgan masivamente en esta fase.

## Migración

`prisma/migrations/20261130120000_user_account_hard_delete/`

**No aplicar a producción sin autorización.**

## Datos

Ver informe de cierre Fase 2.1 (matriz eliminados / anonimizados / conservados).

## Validación 2.1.1

Ver [ACCOUNT_DELETION_VALIDATION_2_1_1.md](./ACCOUNT_DELETION_VALIDATION_2_1_1.md) e [ACCOUNT_DELETION_INTEGRATION.md](./ACCOUNT_DELETION_INTEGRATION.md).
