# ADR-008: Ciclo de vida del segundo PR e identidad de publicación

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D12, D13, D14

## Contexto

El resultado debe ser idempotente y trazable sin base de datos, convivir con pushes concurrentes y con bots de dependencias, y no exigir privilegios excesivos. Hay que decidir con qué identidad se escribe en el repositorio.

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| Solo `GITHUB_TOKEN` | No dispara el CI del segundo PR sin aprobación manual; se mantiene como modo por defecto, no como único. |
| Solo GitHub App | Exige alta previa para todos los adoptantes. |
| Token personal (PAT) | Credencial personal de larga duración. |
| App «oficial» compartida | Custodia de acceso a repos de terceros. |
| Commits con `git push` | Requiere credenciales en disco; se prefiere la Git Data API. |

## Decisión

**Ciclo de vida (D12).**

- Disparadores: `pull_request` con `opened`, `synchronize`, `reopened`, `ready_for_review`; los borradores se omiten hasta estar listos; `closed` ejecuta limpieza (cierra el segundo PR y borra su rama).
- Concurrencia por número de PR con `cancel-in-progress`; grupo distinto para `cleanup` (🟡).
- Anti-recursión: nunca se procesan ramas head que empiecen por `remediation-engine/`.
- Una rama estable `remediation-engine/pr-<N>` creada desde el SHA head analizado; base = rama del PR original; un commit convencional por remediación con trailers de trazabilidad.
- `publish` vuelve a comprobar por API que el head no cambió; si cambió, no publica. Un push nuevo reconstruye la rama (force-push) o cierra el PR si no queda nada. Si la rama tiene commits ajenos, nunca se sobrescribe y se informa.
- Canales: informe completo en el cuerpo del segundo PR, comentario único editado en sitio en el PR original y job summary siempre (único canal para forks). La conclusión del workflow no falla por hallazgos, solo por errores del motor.

**Identidad (D13).** Dos modos: `GITHUB_TOKEN` por defecto (requiere activar *Allow GitHub Actions to create and approve pull requests*; el CI del segundo PR queda a la espera de aprobación manual) y una **GitHub App propia del adoptante** opcional (ID y clave privada como secretos; el token se genera solo en `publish`/`cleanup`). Permisos mínimos: Contents RW, Pull requests RW, Metadata R; sin `workflows`. Commits creados con la Git Data API. Si las reglas de rama lo impiden: `PUBLISH_BLOCKED_BY_RULES`. No hay App compartida ni PAT.

**Bots de dependencias (D14).** Los PRs de autores en una lista configurable (por defecto `dependabot[bot]` y `renovate[bot]`) reciben solo detección e informe, sin remediación ni segundo PR.

## Consecuencias

- Idempotencia sin base de datos: estado reconstruible desde ramas, trailers y metadatos ocultos.
- En modo `GITHUB_TOKEN` hay una aprobación manual extra del CI; el modo App la evita pero introduce una clave privada de larga duración.
- Sin conflicto con los bots de dependencias.
- Varias comprobaciones 🔍 (comentarios con `pull-requests: write`, comportamiento de `needs` con jobs omitidos) se verifican en M1/M2.
