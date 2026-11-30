# Pruebas de integración — eliminación USER

## Por qué no corren ahora

La Fase 2.1.1 **no autoriza** crear un PostgreSQL local permanente ni usar producción.

## Requisitos exactos

| Requisito | Valor |
|-----------|--------|
| DB | PostgreSQL 14+ **aislada** (contenedor efímero o instancia CI) |
| URL | `DATABASE_URL` distinta de producción |
| Redis | Opcional para denylist; puede usarse Redis efímero o mock de fallo |
| Storage | MinIO efímero o mock de `StorageService.deleteObject` |
| Flag | `ACCOUNT_DELETION_IT=1` |
| Migraciones | `npx prisma migrate deploy` (incluye `20261130120000_user_account_hard_delete`) |
| Comando | `ACCOUNT_DELETION_IT=1 npx jest --testPathPattern=account-deletion.integration --runInBand` |

## Seed mínimo sugerido

- 2 usuarios USER (A elimina, B tercero)
- 1 sala DIRECT A↔B con mensajes de ambos
- 1 reserva futura A + 1 completada A en un bar
- 1 report targeting A
- 1 QrSession scannedBy A
- Avatar/feed keys fake encola outbox

## Assertions clave (USER — Fase 2.1)

- Tras delete A: `users` sin A; email libre; B intacto
- Mensajes de B existen; mensajes de A con `sender_id` null
- Reserva futura cancelada/`user_id` null; bar row intacto
- Register(email A) → distinto `id`
- Segunda delete concurrente → NotFound
- Jobs outbox presentes si había keys

## Extensión BAR (Fase 2.2)

Aplicar también `20261130140000_bar_account_hard_delete`.

Assertions adicionales:

- Tras delete BAR: `users` sin owner; `bars.owner_user_id` null; `is_active=false`; `deleted_at` set
- `user_bar_medals` / unlocks de clientes intactos
- QR ACTIVE → EXPIRED; redeem falla
- Suscripción local CANCELED; job outbox si había `stripe_subscription_id`
- Register mismo email como BAR → nuevo userId + **nuevo** bar (no reasigna el cerrado)
- ADMIN sigue rechazado
