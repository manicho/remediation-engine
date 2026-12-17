# ADR-014: Idiomas de documentación y modo de implementación

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D21, D22

## Contexto

El proyecto es open source y se implementa de forma autónoma por Claude Code bajo supervisión del propietario. Hay que fijar el idioma de cada tipo de documento, las reglas de privacidad y secretos, y los únicos puntos de intervención humana.

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| Todo en español | Reduce el alcance de la comunidad y de los adoptantes. |
| README bilingüe | Doble mantenimiento y riesgo de divergencia. |
| Informes publicados en español | Los informes se leen en PRs de proyectos internacionales. |
| Fusión manual de todos los PRs | Quien mantiene el proyecto ha autorizado la fusión tras CI verde. |

## Decisión

**Idiomas.** Código, identificadores y comentarios en inglés. README y archivos de comunidad (`CONTRIBUTING`, `SECURITY`, `CHANGELOG`, `CODE_OF_CONDUCT`) en inglés. `docs/` y ADR en español. Los informes publicados (cuerpo del segundo PR, comentario, job summary) en inglés (D22).

**README profesional.** Nunca es un registro de actividades: se modela sobre READMEs de repositorios de referencia (OSV-Scanner, gitleaks, Renovate, Trivy, `dependency-review-action`, `harden-runner`) y el historial va en `CHANGELOG.md` (Keep a Changelog). El CI lo comprueba con `npm run check:readme` (sin encabezados de tipo log, fechas de actividad ni listas de tareas; debe declarar el estado *pre-release*).

**Modo de implementación.** Claude implementa de forma autónoma con CLI y herramientas, con una rama y un PR por hito; **fusiona los PRs del proyecto con CI verde** (D22). Intervenciones humanas cerradas: H1 (autenticar `gh`), H2 (propietario, nombre y confirmación de creación pública), H3 (clave de API), H4 (aprobación de la GitHub App), H5 (publicación de `v1.0.0`).

**Convenciones obligatorias.** Conventional Commits en todos los commits y títulos de PR; DCO; autor, committer y `Signed-off-by` con la dirección *noreply* de GitHub, con un control de CI que rechaza cualquier otro correo (D22). Reglas de manejo de secretos de §18.6: nunca leer, imprimir ni commitear secretos; verificar solo su existencia; `.claude/settings.json` deniega la lectura de `.env*` y claves; *push protection* y escaneo de secretos activados; gitleaks en CI. Nuevo código de abstención `ABSTAIN_SECRET_IN_CONTEXT` (ADR-005).

## Concreciones 🟡 tomadas en M0

- El repositorio se creó con la fusión *squash* como única modalidad y borrado automático de la rama al fusionar, de modo que cada hito deja un único commit convencional en `main`.
- El documento histórico de traspaso (`Remediation-Engine-contexto-y-direccion-MVP.md`) **no se publica**: está en `.gitignore` y se conserva solo en local, porque la especificación lo supera. Se eliminó el enlace a él en la cabecera de `MVP-IMPLEMENTATION.md`.
- Los commits de los ayudantes automáticos usan `Co-Authored-By` con la dirección `noreply@anthropic.com`, admitida por el control de correos junto con las direcciones `users.noreply.github.com`.

## Consecuencias

- Dos idiomas en el repositorio, con límites claros por tipo de documento.
- Historial homogéneo, verificable y sin exposición de datos personales.
- Quien mantiene el proyecto conserva el control de las acciones públicas e irreversibles (H1–H5).
