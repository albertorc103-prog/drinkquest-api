# FASE 6.3.7D.2 / D.2.1 — Validación estricta DTO HTTP y WebSocket (`SEC-7A-06`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7D.2.1` — Revisión adversarial + commit local  
**Hallazgo:** `SEC-7A-06`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `c89162f9fe9a4bbc587b257f9d9a95ba254f1d2d`  
**Android:** `2.0.6` / `16` — contratos legítimos preservados (solo lectura)  
**Estado:** **CERRADO EN LOCAL** — commit exclusivo `SEC-7A-06`; sin migrate / merge / push / deploy.

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7d2-backend-20261207-204752\` |
| Bundle SHA-256 | `E0005510DF73FC7B855946C2F021EA210E36DC642AC83C6BB3422B06CE61921D` |
| HEAD baseline | `c89162f` |
| Extra | FCM migrate no ejecutada; TOCTOU R2 pre-deploy preservado; checklist `TRUST_PROXY_HOPS` intacta |

---

## 2. Explicación 803 → 801 (D.1 → D.1.1)

Delta **−2** en focales trust/throttle (24→22) al reescribir trackers independientes IP+cuenta en D.1.1. La suite completa reflejó el mismo −2. **Sin cambios en pruebas ajenas.**

---

## 3. Inventario definitivo SEC-7A-06 (22 casos)

### 3.1 HTTP (16)

| # | Endpoint | DTO | Pipe efectivo |
|---|----------|-----|---------------|
| 1 | `PATCH /bars/me` | `UpdateBarProfileDto` | Global + nested `openingHours` |
| 2 | `POST /bars/menu` | `SetBarMenuDto` | Global + `ToBoolean` |
| 3 | `POST /chat/rooms` | `OpenChatRoomDto` | Global |
| 4 | `POST /chat/groups` | `CreateGroupChatDto` | Global |
| 5 | `POST /chat/rooms/:roomId/messages` | `SendChatMessageDto` | Global |
| 6 | `POST /chat/messages/:messageId/reactions` | `ToggleChatReactionDto` | Global |
| 7 | `POST /chat/messages/:messageId/read` | `MarkChatMessageReadDto` | Global |
| 8 | `POST /feed/posts` | `CreateFeedPostDto` | Global |
| 9 | `POST /feed/posts/:id/comments` | `CreateFeedCommentDto` | Global |
| 10 | `POST /friends/requests` | `SendFriendRequestDto` | Global |
| 11 | `POST /friends/block` | `BlockUserDto` | Global |
| 12 | `PATCH /admin/reports/:id` | `ResolveReportDto` | Global |
| 13 | `POST /admin/magazine` | `CreateMagazineEditorialDto` | Global + `https` imageUrl |
| 14 | `PATCH /admin/magazine/:id` | `UpdateMagazineEditorialDto` | Global |
| 15 | `POST /notifications/read-category` | `MarkCategoryReadDto` | Global |
| 16 | `PATCH /admin/users/:id/role` | `SetUserRoleDto` | Ya cerrado (SEC-7A-02) |

### 3.2 WebSocket `/chat` (6)

| Evento | DTO | Pipe |
|--------|-----|------|
| `join_room` | `JoinRoomDto` | `@UsePipes` gateway |
| `typing` | `TypingDto` + `ToBoolean` | gateway |
| `send_message` | `SendMessageWsDto` | gateway |
| `toggle_reaction` | `ToggleReactionWsDto` | gateway |
| `read_message` | `ReadMessageWsDto` | gateway |
| `read_room` | `ReadRoomDto` | gateway |

Errores WS: `BadRequestException` → `WsGatewayExceptionFilter` → evento `exception` con `HTTP_400`.

---

## 4. Revisión adversarial D.2.1

| Resultado | Detalle |
|-----------|---------|
| Veredicto | **22/22 PASS** tras fix D-06-01 |
| Defecto corregido | Magazine `imageUrl` sin `@Matches(https)` aceptaba `javascript:`/`http:` → **añadido** |
| Whitelist / forbidNonWhitelisted | Confirmado global + gateway |
| `ToBoolean` | Lee `obj[key]` crudo; `"false"`/`"0"` → `false` bajo `enableImplicitConversion` |
| Booleanos inventario | `hasOutdoorSpace`, `closed`, `active`/`featured`, `published`, `typing` |
| Pipes reales aislados | `dto-validation-pipe-isolation.security.spec.ts` — handler no corre si pipe rechaza |
| Auth sv/fid | Sin cambios |
| Stripe raw body / multipart | Intactos; `main.ts` no modificado |
| Android 2.0.6 / web | Contratos legítimos preservados |

### Residuales E/F (no bloquean cierre local)

1. Smoke **HTTP 400** contra proceso Nest / staging en rutas inventariadas.  
2. Round-trip **WS** adversario en gateway vivo (`exception` / `HTTP_400`).  
3. Cuerpos vacíos en mensaje/post: pipe permite `{}`; servicio responde 400 (posible lectura DB en WS `send_message` antes del 400).  
4. DTOs legacy fuera del inventario 16+6 pueden carecer de `ToBoolean`.  
5. Checklist `TRUST_PROXY_HOPS`, migración FCM, TOCTOU R2 — preservados / pendientes.

---

## 5. Archivos del commit

### Creados

- `src/common/transforms/to-boolean.util.ts` (+ spec)
- `src/common/http/dto-validation.security.spec.ts`
- `src/common/http/dto-validation-pipe-isolation.security.spec.ts`
- `src/modules/chat/chat-reaction-emojis.constant.ts`
- DTOs: bars, chat, feed, friends, admin `resolve-report`, magazine create/update, notifications `mark-category-read`
- `src/sockets/dto/chat-gateway.dto.ts`
- `docs/FASE6_3_7D2_DTO_VALIDATION_SECURITY_FIX.md`

### Modificados

- Controllers: bars, chat, feed, friends, admin, magazine, notifications  
- `chat.gateway.ts`, `chat.service.ts`, `magazine.service.ts` (`imageUrl?: string \| null`)  
- `admin-set-bar-menu.dto.ts` (`ToBoolean`)

---

## 6. Resultados de prueba (D.2.1)

| Suite | Resultado |
|-------|-----------|
| Focales DTO + ToBoolean + pipe isolation | **44/44 PASS** |
| Regresión seguridad amplia | **526 PASS**, **11 omitidas** |
| Suite completa | **845 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript | **PASS** |
| Prisma validate | **OK** |

Delta vs D.1.1 baseline (**801 PASS**): **+44** ≈ pruebas SEC-7A-06. Los 13 FAIL de bar-missions **no** se corrigieron.

---

## 7. Estado Git

| Campo | Valor |
|-------|-------|
| Mensaje | `fix(security): enforce strict HTTP and websocket DTO validation` |
| Archivos | **33** (+1301 / −77) |
| Rama | `feature/backend-security-hardening` (HEAD local; `git rev-parse HEAD`) |

- Commit local exclusivo `SEC-7A-06`.  
- **No** merge / push / deploy / migrate / vars Render.
