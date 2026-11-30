# Outbox y retención — eliminación de cuentas (Fase 2.3)

## Tablas

| Tabla | Propósito |
|-------|-----------|
| `storage_deletion_jobs` | Purga de objetos personales (avatars/feed/chat) |
| `subscription_cancellation_jobs` | Cancelación hacia proveedor de pagos |
| `account_deletion_audits` | Correlación técnica (formerUserId, formerBarId) — **no anónimo** |

## Garantías

- Persistencia en PostgreSQL (sobrevive reinicios).
- Claim atómico multi-instancia (`PENDING/FAILED → PROCESSING`).
- Requeue de PROCESSING stale (5 min).
- Backoff exponencial (cap 15 min), máx. 8 intentos → `ABANDONED`.
- Idempotencia enqueue (unique keys / barId).
- Auditoría **no** pasa a `COMPLETED` si hay storage `ABANDONED` o suscripción pendiente/bloqueada/abandonada.

## Admin (controlado)

- `GET /admin/account-deletion/storage-jobs?status=`
- `GET /admin/account-deletion/subscription-jobs?status=`
- `GET /admin/account-deletion/audits`
- `POST /admin/account-deletion/storage-jobs/:id/retry`
- `POST /admin/account-deletion/subscription-jobs/:id/retry`

El retry de suscripción **no cancela Stripe** por sí solo; reevalúa el puerto (sigue bloqueado sin política).

## Stripe — mecanismo definitivo propuesto (no implementado)

1. Autorización comercial + política de fin de periodo vs cancel inmediata.
2. Implementar `stripe.subscriptions.cancel` / `cancel_at_period_end` en el puerto.
3. Activar solo con `STRIPE_CANCEL_ENABLED=true` en entorno autorizado.
4. Transición `BLOCKED_AWAITING_POLICY → PENDING → COMPLETED` vía webhook `customer.subscription.deleted`.
5. Hasta entonces: cancelación local + job bloqueado = estado honesto (`subscription_pending`).

## Retención recomendada (ops, no legal binding)

| Registro | Retención sugerida | Justificación |
|----------|-------------------|---------------|
| Audits COMPLETED | 90 días | Soporte Play / incidentes |
| Storage jobs COMPLETED | 90 días post-completed | Idempotencia / auditoría técnica |
| Storage ABANDONED | Hasta resolución manual | No purgar en silencio |
| Subscription BLOCKED | Hasta política Stripe | Evitar pérdida de intención de cancel |
| Jobs FAILED viejos | 90 días tras último attempt | Ops |

**No** purgar automáticamente sin job/cron autorizado ni retenciones legales indefinidas.

## Visibilidad ABANDONED

Listar con `?status=ABANDONED` y alertar en logs `storage_deletion_abandoned` / audits held.
