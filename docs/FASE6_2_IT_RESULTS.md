# Fase 6.2 — Resultados IT (borrador)

**Estado:** runner preparado; **fase no cerrada** hasta analizar la ejecución real del propietario.

| Ítem | Valor |
|------|--------|
| Rama | `release/web-integration` |
| Host IT pinneado | `dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com` |
| Database | `drinkquest_integration_test` |
| User | `drinkquest_test` |
| Log de ejecución | `docs/FASE6_2_IT_RUN_LOG.md` (generado por el runner) |

## Comando exacto

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-2-run.ps1
```

Requisito: `$env:DRINKQUEST_TEST_DATABASE_URL` ya definida en la misma sesión.

## Pendiente de rellenar tras la corrida

- [ ] Identidad OK en todas las etapas
- [ ] migrate historical OK
- [ ] fixtures OK
- [ ] migrate 4 nuevas OK
- [ ] conservación fixtures OK
- [ ] seed ×2 OK
- [ ] jest IT OK
- [ ] jest unit OK
- [ ] prisma validate/generate + nest build OK

Pegar resumen de `FASE6_2_IT_RUN_LOG.md` en el chat para cierre analítico.
