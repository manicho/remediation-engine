# Configuración y operación

## Archivo de configuración

`.github/remediation-engine.yml` se lee siempre de la **rama base** del PR. Sin archivo se aplican los valores por defecto. Con un archivo no válido el motor solo detecta (`DETECT_ONLY_CONFIG_INVALID`) y muestra el error. El esquema está en [`schemas/config.v1.schema.json`](../schemas/config.v1.schema.json).

| Clave | Por defecto | Valores | Efecto |
| --- | --- | --- | --- |
| `version` | obligatoria | `1` | Versión del esquema. |
| `dependencies.remediate` | `true` | booleano | Arregla dependencias. |
| `dependencies.allowMinor` | `true` | booleano | Permite saltos minor, siempre con build y tests correctos. |
| `dependencies.minReleaseAgeDays` | `3` | 0–30 | Días mínimos desde la publicación de la versión. |
| `dependencies.minSeverity` | `low` | `low`, `medium`, `high`, `critical` | Severidad mínima que se arregla. |
| `dependencies.includeDevDependencies` | `true` | booleano | Incluye `devDependencies`. |
| `dependencies.allowedRegistryHosts` | `registry.npmjs.org` | lista | Servidores admitidos en las entradas del lockfile que cambian. |
| `codeRemediation.sqli.enabled` | `true` | booleano | Pide arreglos de SQLi al modelo. |
| `codeRemediation.sqli.maxChangedLines` | `30` | 1–30 | Líneas que puede cambiar un arreglo. |
| `codeRemediation.sqli.maxPerPullRequest` | `5` | 0–5 | Arreglos que se piden al modelo por PR. |
| `detection.xss`, `detection.commandInjection`, `detection.pathTraversal`, `detection.secrets` | `true` | booleano | Activa cada categoría. |
| `paths.exclude` | tests, `vendor`, `dist`, `*.min.js` y generados | lista de patrones | Rutas que no se analizan. Sustituye a la lista por defecto. |
| `verification.buildCommand` | `npm run build`, si existe | texto | Comando de build. |
| `verification.testCommand` | `npm test`, si existe | texto | Comando de tests. |
| `verification.timeoutMinutes` | `15` | 1–30 | Tiempo máximo de build y tests. |
| `agent.model` | `claude-opus-5-5` | ID de modelo | Otros modelos se equivocaron más ([comparativa](comparativa-modelos-sqli.md)). |
| `agent.effort` | `low` | `low`, `medium`, `high` | Esfuerzo del modelo. |
| `bots.dependencyUpdateAuthors` | `dependabot[bot]`, `renovate[bot]` | lista | Autores cuyos PRs solo se analizan. |
| `evidence.artifactRetentionDays` | `90` | 1–400 | Retención de los artefactos; en repositorios públicos GitHub admite 90 como máximo. |
| `publish.identity` | `github-token` | `github-token`, `github-app` | Quién abre el PR de arreglo ([modo App](instalacion.md#modo-app)). |
| `debug.logPrompts` | `false` | booleano | Escribe en el log el código enviado al modelo. No lo actives en repositorios públicos. |

No se puede configurar: saltos major, arreglo de secretos, fusión automática, verificaciones obligatorias ni arreglos en PRs de forks o bots.

### Falsos positivos

Los comentarios (`nosemgrep`, `gitleaks:allow`) y los ficheros de exclusión de los analizadores no tienen efecto, para que un PR no oculte sus propios hallazgos. Los hallazgos no bloquean el PR y no se repiten en los siguientes. Para excluir una ruta usa `paths.exclude`.

## Operación

| Tarea | Cómo |
| --- | --- |
| Omitir un PR | Etiqueta `remediation-engine:skip` antes de la ejecución. |
| Solo detectar | `dependencies.remediate: false` y `codeRemediation.sqli.enabled: false`. |
| Actualizar | Cambia el SHA del workflow. |
| Rotar la API key | Crea otra en la Console de Anthropic, actualiza el secreto y revoca la anterior. |
| Rotar la clave de la App | Genera otra en la configuración de la App, actualiza el secreto y borra la anterior. |
| Diagnosticar | Resumen del job, logs y el artefacto `remediation-run.json`. |

Si alguien añade commits a la rama de arreglo, el motor deja de actualizarla (`PUBLISH_SKIPPED_FOREIGN_COMMITS`). Borra la rama para que vuelva a crearla.

## Artefactos

| Artefacto | Contenido |
| --- | --- |
| `remediation-run.json` | Hallazgos, decisiones con su código, verificaciones, publicación, modelo y coste. |
| `remediation-outcome.json` | Si el PR de arreglo se fusionó o se cerró, y con qué modelo se hizo cada arreglo. Lo escribe el job `cleanup`. |

En un repositorio público cualquiera puede descargarlos. No contienen secretos ni prompts. Los códigos están en el [Anexo A de la especificación](MVP-IMPLEMENTATION.md#anexo-a-catálogo-de-códigos).
