# ADR-025 — Modo App: qué hace la GitHub App y qué pasa si falla

- **Estado**: Aceptada
- **Fecha**: 2026-12-19
- **Relacionadas**: ADR-008, ADR-009, ADR-017, ADR-024

## Contexto

GitHub deja pendientes de aprobación las ejecuciones de CI de un PR abierto con `GITHUB_TOKEN`. El modo App (`publish.identity: github-app`) evita esa aprobación: cada adoptante crea su propia GitHub App y el motor abre con ella el PR de arreglo.

## Decisión

### Uso del token

- El token se crea con `actions/create-github-app-token`, fijada por SHA, solo en `publish` y `cleanup`. Vale para el repositorio de la ejecución, con `contents: write` y `pull-requests: write`, y se revoca al terminar el job.
- La clave privada solo la recibe esa action. El motor recibe el token, nunca la clave.
- En `publish`, la App crea la rama, los commits y el PR de arreglo. El comentario del PR original se escribe siempre con `GITHUB_TOKEN`.
- La identidad se lee de la configuración de la rama base, así que un PR no puede cambiarla.

### Fallo cerrado

Si la configuración pide la App y no se puede crear su token (faltan secretos, la clave no vale o la App no está instalada), el arreglo no se publica con otra identidad. El resultado es `PUBLISH_APP_UNAVAILABLE` y el comentario dice qué revisar.

`cleanup` sí recurre a `GITHUB_TOKEN`: solo cierra el PR del motor y borra su rama.

### Cierres del propio motor

Las acciones de una App sí generan eventos. Cuando el motor cierra el PR de arreglo, GitHub lanza otra ejecución de `cleanup` para ese PR. Si quien cierra es el bot que lo abrió y no hay fusión, esa ejecución no registra nada: el desenlace ya lo registró la primera (ADR-024).

### Creación de la App

- `app-manifest.json` describe la App: privada, sin webhook ni eventos y con esos dos permisos, más la lectura de metadatos obligatoria.
- `scripts/create-app.mjs` abre el formulario de GitHub desde una página local. Una persona lo aprueba en el navegador. El script recibe la clave y la pasa a `gh secret set` por una tubería, sin mostrarla ni escribirla en disco.

## Alternativas

- **Una App pública del proyecto**: su clave daría acceso a los repositorios de todos los adoptantes.
- **Recurrir a `GITHUB_TOKEN` al publicar**: ocultaría un error de configuración y dejaría el CI esperando aprobación sin explicar por qué.
- **Autenticación por OIDC, sin clave**: exige `id-token: write` y que la App sea de la organización dueña del repositorio, lo que excluye las cuentas personales.

## Consecuencias

- Quien adopta el modo App custodia una clave de larga duración. Debe rotarla si sospecha de una filtración.
- El workflow del adoptante se ejecuta también para el PR de arreglo. El motor lo omite (`SKIP_REMEDIATION_BRANCH`).
