# FASE 6.3.7D.11 / D.11.1 — Restablecimiento de configuración ESLint (`SEC-7A-24`)

**Fecha:** 2026-12-08  
**Fases:** `6.3.7D.11` configuración · `6.3.7D.11.1` cierre adversarial + commit local  
**Hallazgo:** `SEC-7A-24`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `866792318a6f9fd438cf374ee69051139e470b61`  
**Estado:** tooling ESLint 9 operativo; línea base inventariada; cierre local autorizado (sin merge / push / deploy).

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\Documents\vesper\backups\fase6-3-7d11-backend-20261208-110037\` |
| Contenido | `package.json`, `package-lock.json`, `eslint-report.json`, `eslint.config.mjs` |
| Integridad D.11.1 | **BACKUP match=5 mismatch=0** |
| SHA-256 `package-lock.json` | `13D54F6C4684C7A59D1C3CC7ADEF5C9C740ED857F5E8312C7FCFDD67F9C00FD5` |
| Nota | Acta D.7.1 dirty **fuera** del commit SEC-7A-24 |

---

## 2. Auditoría

### 2.1 Versiones instaladas

| Paquete | Declarado | Instalado |
|---------|-----------|-----------|
| `eslint` | `^9.22.0` | **9.39.4** |
| `@typescript-eslint/parser` | `^8.26.1` | **8.60.0** |
| `@typescript-eslint/eslint-plugin` | `^8.26.1` | **8.60.0** |
| `eslint-config-prettier` | `^10.1.1` | **10.1.8** |
| `eslint-plugin-prettier` | `^5.2.3` | **5.5.5** |
| `prettier` | `^3.5.3` | (dev) |
| `@eslint/js` | *(transitivo de eslint)* | **9.39.4** |
| `globals` | *(transitivo vía @eslint/eslintrc)* | **14.0.0** |
| `typescript-eslint` (meta) | — | **no instalado** |

### 2.2 Causa del fallo ESLint 9

```
ESLint couldn't find an eslint.config.(js|mjs|cjs) file.
From ESLint v9.0.0, the default configuration file is now eslint.config.js.
```

- Había **ESLint 9** en `devDependencies` y script `lint`.
- **No existía** `eslint.config.*` ni `.eslintrc.*` en el árbol (solo `.prettierrc`).
- Historial git del repo: **sin** commits recuperables de `.eslintrc*` / `eslint.config.*` en esta rama.
- Referencia recuperable: template NestJS 11 en `@nestjs/schematics` → `eslint.config.mjs` (usa paquete meta `typescript-eslint`, no presente aquí).

### 2.3 Script histórico

```json
"lint": "eslint \"{src,apps,libs,test}/**/*.ts\" --fix"
```

`--fix` mutaba fuentes; D.11 lo retira del script por defecto (análisis sin modificar archivos).

---

## 3. Corrección aplicada (solo configuración)

### 3.1 Archivos

| Archivo | Cambio |
|---------|--------|
| `eslint.config.mjs` | **Nuevo** — flat config ESLint 9 |
| `package.json` | `lint` **sin** `--fix` |
| `docs/FASE6_3_7D11_ESLINT_CONFIGURATION_FIX.md` | Acta |

**Sin** cambios de código productivo. **Sin** `eslint --fix`. **Sin** instalaciones npm nuevas.

### 3.2 Configuración

- Flat config ESM (`eslint.config.mjs`).
- `eslint.configs.recommended` + `@typescript-eslint` **`flat/recommended-type-checked`**.
- `eslint-plugin-prettier/recommended`.
- Globals Node + Jest.
- `parserOptions.projectService: true` + `tsconfigRootDir`.
- Reglas Nest-coherentes (no silencio masivo):
  - `@typescript-eslint/no-explicit-any`: `off` (DI/mocks Nest)
  - `no-floating-promises` / `no-unsafe-argument`: `warn`
  - `prettier/prettier` con `endOfLine: 'auto'` (Windows + Render)
- Ignores: `dist/**`, `dist-seed/**`, `node_modules/**`, `coverage/**`, `logs/**`, `backups/**`, `backend/**` (copia anidada), `prisma/migrations/**`, `**/generated/**`, `eslint.config.mjs`.

### 3.3 Dependencias nuevas

**Ninguna instalada.** `@eslint/js` y `globals` se resuelven como transitivas de `eslint`.  
**Recomendación opcional (fase futura):** promoverlas a `devDependencies` explícitas para no depender del árbol transitivo; **no** requerido ahora.

---

## 4. Ejecución ESLint vs ausencia de hallazgos

| Concepto | Resultado |
|----------|-----------|
| Config carga (`--print-config src/main.ts`) | **OK** (JSON de reglas emitido) |
| `npm run lint` ejecuta | **OK** (análisis completo) |
| Código exit | `1` = hay hallazgos (esperado) |
| Hallazgos = 0 | **No** — hay deuda; **no** se interpretó como fallo de config |

**ESLint está restablecido y operativo.** Exit ≠ 0 refleja línea base de calidad, no rotura de tooling.

### 4.1 Conteo (línea base D.11)

| Métrica | Valor |
|---------|-------|
| Archivos escaneados | **451** |
| Archivos con hallazgos | **294** |
| Errors | **4222** |
| Warnings | **797** |
| Total | **5019** |
| Potencialmente fixables (`--fix`) | **~1113–1115** (no ejecutado) |

### 4.2 Clasificación por regla (top)

| Regla | Sev. práctica | Count |
|-------|---------------|-------|
| `@typescript-eslint/no-unsafe-member-access` | Media — tipado | 1598 err |
| `prettier/prettier` | Baja — estilo | 1015 err |
| `@typescript-eslint/no-unsafe-argument` | Media — tipado | 788 warn |
| `@typescript-eslint/require-await` | Media — async | 600 err |
| `@typescript-eslint/no-unsafe-assignment` | Media — tipado | 433 err |
| `@typescript-eslint/no-unsafe-return` | Media — tipado | 203 err |
| `@typescript-eslint/no-unsafe-call` | Media — tipado | 179 err |
| `@typescript-eslint/no-unnecessary-type-assertion` | Baja | 91 err |
| `@typescript-eslint/no-unused-vars` | Baja | 26 err |
| `@typescript-eslint/unbound-method` | Alta (Jest/handlers) | 24 err |
| `@typescript-eslint/no-floating-promises` | Alta | 7 warn |
| `@typescript-eslint/no-misused-promises` | Alta | 1 err |
| Otros | Varios | resto |

### 4.3 Clasificación por gravedad (agrupada)

| Severidad | Qué incluye | Acción recomendada (futura) |
|-----------|-------------|------------------------------|
| **Alta** | `no-floating-promises`, `no-misused-promises`, `unbound-method` | Corregir puntual en PRs de seguridad/fiabilidad |
| **Media** | familia `no-unsafe-*`, `require-await` | Tipado incremental; no silenciar en masa |
| **Baja / estilo** | `prettier/prettier`, `prefer-const`, unused-vars, disable huérfanos | Formateo controlado en fase dedicada (**sin** `--fix` ciego en D.11) |

---

## 5. Revisión de configuración (D.11.1)

| Chequeo | Resultado |
|---------|-----------|
| Flat config ↔ ESLint 9.39.4 | **PASS** |
| Type-checked (`projectService` + reglas `no-unsafe-*`) | **PASS** (3810 hits type-aware) |
| Specs Jest (globals + `*.spec.ts`) | **PASS** (analizados) |
| Exclusiones | `dist`, `dist-seed`, `node_modules`, `coverage`, `logs`, `backups`, `backend/**`, migrations, generated |
| Fatals / parse config | **0** |
| Deps nuevas | **ninguna** |
| `npm run lint` muta archivos | **No** (`main.ts` hash idéntico pre/post) |
| Impacto build/start | **Ninguno** |
| Exit 1 | Hallazgos de línea base — **no** fallo de tooling |

---

## 5.1 Inventario agrupado (D.11.1)

Fuente: `eslint-report.json` (451 archivos). Total **5019** (4222 err + 797 warn).

### Por superficie

| Superficie | Errors | Warnings | Notas |
|------------|--------|----------|-------|
| Productivo (no `*.spec.ts`) | **870** | **27** | Menor volumen; incluye Prettier + tipado |
| Pruebas (`*.spec.ts`) | **3352** | **770** | Dominan `no-unsafe-*` / mocks Jest |

### Por regla (prod vs test)

| Regla | Err | Warn | Prod | Test | Riesgo |
|-------|-----|------|------|------|--------|
| `no-unsafe-member-access` | 1598 | 0 | 107 | 1491 | Media — tipado |
| `prettier/prettier` | 1015 | 0 | 620 | 395 | Baja — estilo |
| `no-unsafe-argument` | 0 | 788 | 18 | 770 | Media — tipado |
| `require-await` | 600 | 0 | 18 | 582 | Media — async tests |
| `no-unsafe-assignment` | 433 | 0 | 15 | 418 | Media — tipado |
| `no-unsafe-return` | 203 | 0 | 9 | 194 | Media |
| `no-unsafe-call` | 179 | 0 | 9 | 170 | Media |
| `no-unnecessary-type-assertion` | 91 | 0 | 37 | 54 | Baja |
| `no-unused-vars` | 26 | 0 | 17 | 9 | Baja |
| `unbound-method` | 24 | 0 | 0 | 24 | Alta en tests (falsos típicos Jest) |
| `no-floating-promises` | 0 | 7 | 7 | 0 | **Alta** fiabilidad (prod) |
| `no-misused-promises` | 1 | 0 | 0 | 1 | Alta (spec) |
| Otros | resto | — | — | — | Varios |

### Módulos sensibles (Auth / Stripe / Redis / WS / uploads / deletion / guards)

| Módulo / área | E+W (aprox) | High (`floating`/`misused`/`unbound`) | Comentario |
|---------------|-------------|----------------------------------------|------------|
| `auth` | 806+188 | 1 floating (`auth.service.ts:117`) | Revisar promesa no await; no CVE confirmada |
| `sockets` (WS) | 216+56 | 5 floating (`chat.gateway.ts`) | Fiabilidad WS; documentar revisión |
| `payments` (Stripe) | 131+51 | 0 high | Deuda tipado/estilo; hardenings D.8–D.9 intactos |
| `subscriptions` | 39+21 | 0 high | Idem |
| `users` (deletion) | 306+70 | 1 unbound en IT skip | Gate IT intacto |
| `uploads` | 61+55 | 0 high | TOCTOU R2 **pendiente** (fuera de D.11) |
| `commercial-leads` | 112+17 | 2 unbound (specs throttle) | Tests |
| `common` (guards/throttle/trust-proxy) | 131+41 | 7 unbound (specs) | Tests de seguridad; no producción |
| `qr` | 135+15 | 0 high | — |
| `feed` (throttle specs) | — | 12 unbound | Solo specs |

### Prioridades

1. **P0 revisión manual (no auto-fix):** 7× `no-floating-promises` en prod (`main.ts`, `auth.service.ts`, `chat.gateway.ts`).
2. **P1 tipado productivo:** ~200 unsafe-* en prod (no tests).
3. **P2 Prettier prod:** 620 errores estilo (fase formateo acotada).
4. **P3 specs:** mayor volumen; muchos unbound-method / unsafe en mocks — no bloquean deploy por sí solos.

### Baseline anterior vs hardening

- **No existía** config ESLint ejecutable pre-D.11 → no hay baseline numérico comparable de lint.
- Interpretación: **deuda histórica ahora visible**, no “5019 regresiones del hardening”.
- Módulos tocados en D.1–D.10 (`payments`, `subscriptions`, `auth`, `common`, `users`, `commercial-leads`, `uploads`, `chat`) muestran hallazgos mixtos; la masa está en **tests/mocks**, no en nuevas vulnerabilidades lint-demostrables.
- **Ninguna vulnerabilidad de seguridad confirmada como bloqueante de deploy** solo por este inventario. Los floating-promises se registran como **riesgo de fiabilidad** a revisar; no se reclasifican aquí como exploit.

**Bloqueantes deploy por ESLint:** ninguno confirmado en D.11.1.

---

## 5.2 Validaciones de no-regresión (D.11 + D.11.1)

| Suite | D.11 | D.11.1 |
|-------|------|--------|
| ESLint operativo | exit 1 / 5019 | exit 1 / **5019** (estable) |
| Regresión D.1–D.9 | 476 PASS | **476 PASS** |
| Suite completa | 982 / 0 / 11 | **982 PASS / 0 FAIL / 11 omitidas** |
| Prisma / tsc | PASS | **PASS** |
| Mutación por lint | — | **No** |
| Código productivo `.ts` | sin cambio | **sin cambio** |

---

## 6. Recomendaciones / pendientes

1. Fase dedicada P0 floating-promises (revisión puntual, sin `--fix` masivo).
2. Tipado incremental P1; Prettier P2 en PR acotado.
3. Opcional: `@eslint/js` + `globals` explícitos en `devDependencies`.
4. No reintroducir `--fix` en `lint` por defecto.
5. E/F Stripe/PG y TOCTOU R2 **intactos**.

---

## 7. Commit local SEC-7A-24 (D.11.1)

| Ítem | Valor |
|------|-------|
| Mensaje | `chore(lint): restore ESLint 9 flat configuration and non-mutating lint script` |
| Archivos | `eslint.config.mjs`, `package.json`, `docs/FASE6_3_7D11_ESLINT_CONFIGURATION_FIX.md` |
| Excluido | acta D.7.1 + docs/tools ajenos |
| Productivo `.ts` | **sin cambios** |
| Merge / push / deploy | **no** |
