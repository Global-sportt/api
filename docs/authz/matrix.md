# Matriz de autorización

Generado desde `PERMISSION_CATALOG` y los arrays de concesiones. No editar a mano:
`npm run authz:artifacts` lo regenera y CI falla si el archivo commiteado difiere.

- Permisos: **24**
- Políticas: **9**
- Concesiones: **61**
- Conexiones grupo→recurso: **26**

| Permiso | Jugador | Platform admin | Dueño | Staff |
|---|---|---|---|---|
| `establishment:read` | — | platform | establishment | establishment |
| `establishment:create` | — | platform | — | — |
| `establishment:update` | — | platform | establishment | — |
| `establishment:transfer-key` | — | platform | establishment | — |
| `establishment:suspend` | — | platform | — | — |
| `membership:read` | — | platform | establishment | — |
| `membership:manage` | — | platform | establishment | — |
| `space:read` | — | platform | establishment | establishment |
| `space:create` | — | platform | establishment | — |
| `space:update` | — | platform | establishment | — |
| `space:delete` | — | platform | establishment | — |
| `schedule:read` | — | platform | establishment | establishment |
| `schedule:manage` | — | platform | establishment | — |
| `price:read` | — | platform | establishment | establishment |
| `price:manage` | — | platform | establishment | — |
| `booking:read` | own | platform | establishment | establishment |
| `booking:create` | own | platform | establishment | establishment |
| `booking:cancel` | own | platform | establishment | establishment |
| `booking:deny` | — | platform | establishment | establishment |
| `booking:confirm` | — | platform | establishment | establishment |
| `booking:manage` | — | platform | establishment | establishment |
| `report:read` | — | platform | establishment | establishment |
| `day:close` | — | platform | establishment | establishment |
| `user:block` | — | platform | establishment | — |

Valores: `own`, `establishment`, `platform`; `—` significa que el grupo no tiene la concesión.
