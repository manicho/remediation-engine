# ADR-002: Separación de jobs por nivel de confianza

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D1, D11

## Contexto

Verificar una remediación requiere ejecutar el código del PR (instalación, build, tests), que es no confiable. Ese mismo flujo necesita una clave de modelo (para proponer) y un token de escritura (para publicar). Mezclarlos en un job permitiría que código malicioso robe secretos o escriba en el repositorio (amenaza T1).

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| Un único job con todos los pasos | Código del PR con acceso a secretos y escritura. |
| Dos jobs (con secretos / sin secretos) | No separa la propuesta del modelo de la publicación; `publish` tendría acceso a la clave del modelo. |
| **Seis modos en cinco jobs por confianza** | **Elegida.** |

## Decisión

Un único artefacto (la JavaScript action) se invoca en seis modos, cada uno en un job con permisos mínimos:

| Job | `GITHUB_TOKEN` | Secretos | Ejecuta código del PR |
|---|---|---|---|
| `analyze` | `contents: read`, `pull-requests: read` | ninguno | No |
| `propose` | ninguno | clave del modelo | No (sin checkout) |
| `verify-static` | `contents: read` | ninguno | No |
| `verify-dynamic` | `contents: read` | ninguno | **Sí** |
| `publish` / `cleanup` | `contents: write`, `pull-requests: write` | solo clave de App (modo App) | No |

`verify-dynamic` emite **únicamente** resultados (`dynamic-results`), nunca patches; los patches viajan de `verify-static` a `publish` con manifiesto SHA-256 verificado. Los jobs se comunican solo mediante artefactos con esquema versionado (`schemas/`). Nunca se usa el permiso `workflows`.

## Consecuencias

- Seguridad estructural: ningún job que ejecuta código del PR tiene secretos ni escritura (se verificará con un test que parsea el workflow).
- Más jobs y, por tanto, más minutos de Actions (modelados en §25 de la especificación).
- Un `verify-dynamic` comprometido solo puede degradar (descartar) remediaciones, no inyectar patches.
- Hay que resolver (🔍 M1/M2) el comportamiento de `needs` con jobs omitidos mediante condiciones `!cancelled() && !failure()`.
