# Fase 6.2 — log de ejecución IT

Inicio: 2026-11-30 18:45:48Z
Rama: release/web-integration
HEAD: 6cfd2b1
Host esperado: dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com
Database esperada: drinkquest_integration_test

- [2026-11-30 18:45:49Z] **identity:preflight**: OK 
- [2026-11-30 18:45:50Z] **guard:preflight**: OK 
- [2026-11-30 18:45:50Z] **hold-new-migrations**: OK 20261130120000_user_account_hard_delete, 20261130140000_bar_account_hard_delete, 20261130160000_commercial_leads, 20261130210000_bar_deletion_assistance
- [2026-11-30 18:45:51Z] **identity:before-historical-migrate**: OK 
- [2026-11-30 18:45:51Z] **guard:before-historical-migrate**: OK 
- [2026-11-30 18:46:32Z] **migrate-historical**: OK 
- [2026-11-30 18:46:33Z] **schema-historical**: OK 
- [2026-11-30 18:46:35Z] **identity:before-fixtures**: OK 
- [2026-11-30 18:46:35Z] **guard:before-fixtures**: OK 
- [2026-11-30 18:46:41Z] **fixtures**: OK 
- [2026-11-30 18:46:42Z] **identity:before-new-migrate**: OK 
- [2026-11-30 18:46:42Z] **guard:before-new-migrate**: OK 
- [2026-11-30 18:46:48Z] **migrate-new-four**: FAIL exit=1
- [2026-11-30 18:46:48Z] **FASE6_2_RUNNER**: FAILED Fallo en etapa: migrate-new-four (exit=1)

## Recuperación 6.2.1 — 2026-11-30 22:08:55Z

- [2026-11-30 22:08:56Z] **identity:recover-preflight**: OK 
- [2026-11-30 22:08:56Z] **guard:recover-preflight**: OK 
- [2026-11-30 22:08:56Z] **bom-check-new-migrations**: OK 
- [2026-11-30 22:08:58Z] **identity:before-inspect-failed**: OK 
- [2026-11-30 22:08:58Z] **guard:before-inspect-failed**: OK 
- [2026-11-30 22:09:00Z] **inspect-failed-migration**: OK 
- [2026-11-30 22:09:01Z] **identity:before-resolve-rolled-back**: OK 
- [2026-11-30 22:09:01Z] **guard:before-resolve-rolled-back**: OK 
- [2026-11-30 22:09:01Z] **FASE6_2_1_RECOVER_RESUME**: FAILED La variable '$Script:FailedMig' no se puede recuperar porque no se ha establecido.

## Recuperación 6.2.2 — 2026-12-01 11:52:59Z

- [2026-12-01 11:52:59Z] **failed-migration-id**: SET 20261130120000_user_account_hard_delete
- [2026-12-01 11:52:59Z] **FASE6_2_2_RECOVER_RESUME**: FAILED Falta DRINKQUEST_TEST_DATABASE_URL

## Recuperación 6.2.2 — 2026-12-01 11:58:15Z

- [2026-12-01 11:58:15Z] **failed-migration-id**: SET 20261130120000_user_account_hard_delete
- [2026-12-01 11:58:16Z] **identity:recover-preflight**: OK 
- [2026-12-01 11:58:16Z] **guard:recover-preflight**: OK 
- [2026-12-01 11:58:16Z] **bom-check-new-migrations**: OK 
- [2026-12-01 11:58:17Z] **identity:before-inspect-failed**: OK 
- [2026-12-01 11:58:17Z] **guard:before-inspect-failed**: OK 
- [2026-12-01 11:58:18Z] **inspect-failed-migration**: OK 
- [2026-12-01 11:58:19Z] **identity:before-resolve-rolled-back**: OK 
- [2026-12-01 11:58:19Z] **guard:before-resolve-rolled-back**: OK 
- [2026-12-01 11:58:29Z] **prisma-resolve-rolled-back**: OK 
- [2026-12-01 11:58:30Z] **identity:before-migrate-new-four**: OK 
- [2026-12-01 11:58:30Z] **guard:before-migrate-new-four**: OK 
- [2026-12-01 11:58:30Z] **bom-check-before-deploy**: OK 
- [2026-12-01 11:58:37Z] **migrate-new-four**: OK 
- [2026-12-01 11:58:39Z] **schema-post-new**: OK 
- [2026-12-01 11:58:40Z] **identity:before-assert-fixtures**: OK 
- [2026-12-01 11:58:40Z] **guard:before-assert-fixtures**: OK 
- [2026-12-01 11:58:41Z] **assert-fixtures-intact**: OK 
- [2026-12-01 11:58:42Z] **identity:before-seed-1**: OK 
- [2026-12-01 11:58:42Z] **guard:before-seed-1**: OK 
- [2026-12-01 11:58:49Z] **seed-1**: OK 
- [2026-12-01 11:58:50Z] **identity:before-seed-2**: OK 
- [2026-12-01 11:58:50Z] **guard:before-seed-2**: OK 
- [2026-12-01 11:58:55Z] **seed-2**: OK 
- [2026-12-01 11:58:56Z] **identity:before-it-jest**: OK 
- [2026-12-01 11:58:56Z] **guard:before-it-jest**: OK 
- [2026-12-01 11:59:30Z] **jest-integration-pg**: OK 
- [2026-12-01 11:59:51Z] **jest-unit-related**: FAIL exit=1
- [2026-12-01 11:59:51Z] **FASE6_2_2_RECOVER_RESUME**: FAILED Fallo en etapa: jest-unit-related (exit=1)

## Validación final 6.2.3 — 2026-12-01 13:35:48Z

- [2026-12-01 13:35:50Z] **identity**: OK 
- [2026-12-01 13:35:50Z] **guard**: OK 
- [2026-12-01 13:36:01Z] **migrate-status-cli**: OK 
- [2026-12-01 13:36:02Z] **migrate-status-assert**: OK 
- [2026-12-01 13:36:03Z] **seed-safety-before**: OK 
- [2026-12-01 13:36:10Z] **seed-conservation-run**: OK 
- [2026-12-01 13:36:11Z] **seed-safety-after**: OK 
- [2026-12-01 13:37:10Z] **jest-integration-1**: OK 
- [2026-12-01 13:38:06Z] **jest-integration-2-repeat**: OK 
- [2026-12-01 13:38:15Z] **jest-unit-related**: OK 
- [2026-12-01 13:38:18Z] **prisma-validate**: OK 
- [2026-12-01 13:38:21Z] **prisma-generate**: OK 
- [2026-12-01 13:38:36Z] **nest-build**: OK 
- [2026-12-01 13:38:39Z] **build-seed-artifacts**: OK 
- [2026-12-01 13:38:39Z] **render-artifacts-check**: OK 
- [2026-12-01 13:38:39Z] **FASE6_2_3_FINAL_VALIDATION**: COMPLETED 
