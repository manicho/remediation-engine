# Configuración y operación

## Archivo de configuración

`.github/remediation-engine.yml` se lee siempre de la **rama base** del PR. Sin archivo se aplican los valores por defecto. Con un archivo no válido el motor solo detecta (`DETECT_ONLY_CONFIG_INVALID`) y muestra el error. El esquema está en [`schemas/config.v1.schema.json`](../schemas/config.v1.schema.json).

| Clave | Por defecto | Valores | Efecto |
| --- | --- | --- | --- |
| `version` | obligatoria | `1` | Versión del esquema. |
| `dependencies.remediate` | `true` | booleano | Arregla dependencias. |
| `dependencies.allowMinor` | `true` | booleano | Permite saltos minor, siempre con build y tests correctos. |
| `dependencies.minReleaseAgeDays` | `3` | 0–30 | Días mínimos desde la publicación de la versión. Si el proyecto exige más, [se aplica lo suyo](#ajustes-del-propio-proyecto). |
| `dependencies.minSeverity` | `low` | `low`, `medium`, `high`, `critical` | Severidad mínima que se arregla. |
| `dependencies.includeDevDependencies` | `true` | booleano | Incluye `devDependencies`. |
| `dependencies.allowedRegistryHosts` | `registry.npmjs.org` | lista | Servidores admitidos en las entradas del lockfile que cambian. |
| `codeRemediation.sqli.enabled` | `true` | booleano | Pide arreglos de SQLi al modelo. |
| `codeRemediation.sqli.maxChangedLines` | `30` | 1–30 | Líneas que puede cambiar un arreglo. |
| `codeRemediation.sqli.maxPerPullRequest` | `5` | 0–5 | Arreglos que se piden al modelo por PR. |
| `detection.xss`, `detection.commandInjection`, `detection.pathTraversal`, `detection.secrets` | `true` | booleano | Activa cada categoría. |
| `paths.exclude` | tests, `vendor`, `dist`, `*.min.js` y generados | lista de patrones | Rutas que no se analizan. Sustituye a la lista por defecto. |
| `verification.buildCommand` | `npm run build`, si existe | texto | Comando de build de la raíz. Los subproyectos usan su propio script. |
| `verification.testCommand` | `npm test`, si existe | texto | Comando de tests de la raíz. Los subproyectos usan su propio script. |
| `verification.timeoutMinutes` | `15` | 1–30 | Tiempo máximo de instalación, build, comprobación de tipos y tests. Se reparte entre los proyectos con arreglos. |
| `agent.model` | `claude-opus-5-6` | ID de modelo | Necesita [retención de datos de 30 días](#modelo-y-retención-de-datos). Otros modelos se equivocaron más ([comparativa](comparativa-modelos-sqli.md)). |
| `agent.effort` | `low` | `low`, `medium`, `high` | Esfuerzo del modelo. |
| `agent.routing.enabled` | `false` | booleano | Activa el [reparto por clase de caso](#reparto-por-clase-de-caso). |
| `agent.routing.model` | `claude-sonnet-5-6` | ID de modelo | Modelo más barato que se pregunta primero. |
| `agent.routing.classes` | `typescript` | lista de clases | Clases que van primero al modelo más barato. |
| `bots.dependencyUpdateAuthors` | `dependabot[bot]`, `renovate[bot]` | lista | Autores cuyos PRs solo se analizan. |
| `evidence.artifactRetentionDays` | `90` | 1–400 | Retención de los artefactos; en repositorios públicos GitHub admite 90 como máximo. |
| `publish.identity` | `github-token` | `github-token`, `github-app` | Quién abre el PR de arreglo ([modo App](instalacion.md#modo-app)). |
| `debug.logPrompts` | `false` | booleano | Escribe en el log el código enviado al modelo. No lo actives en repositorios públicos. |

No se puede configurar: saltos major, arreglo de secretos, fusión automática, verificaciones obligatorias ni arreglos en PRs de forks o bots.

### Ajustes del propio proyecto

El motor tiene en cuenta dos cosas que el proyecto ya declara, sin que haya que configurarlas ([ADR-047](adr/ADR-047-ajustes-propios-del-proyecto.md)):

- **Script `typecheck` de `package.json`.** Si existe, los tipos se comprueban con `npm run typecheck`. Si no, con `tsc --noEmit`, cuando hay TypeScript y un `tsconfig.json` con archivos que comprobar.
- **`min-release-age` del `.npmrc`** que está junto a `package.json`. Se aplica si pide más días que `dependencies.minReleaseAgeDays`. Un valor menor no tiene efecto, porque el PR puede cambiar ese archivo. `min-release-age-exclude` tampoco lo tiene: el motor espera también con esos paquetes.

### Modelo y retención de datos

Desde v1.2.0 el modelo por defecto es `claude-opus-5-6`. Anthropic solo lo ofrece a organizaciones que retienen los datos 30 días. Si la tuya tiene retención cero, la API responde HTTP 400, el motor se abstiene en las inyecciones SQL con `ABSTAIN_AGENT_UNAVAILABLE` y el informe lo explica. Para seguir con el modelo anterior, fíjalo:

```yaml
version: 1
agent:
  model: claude-opus-5-5
```

`claude-opus-5-5` y `claude-sonnet-5-6` no exigen esa retención. En las mediciones, Opus 5.5 publicó un arreglo erróneo en 30 casos que debía declinar; Opus 5.6, ninguno en 60 ([ADR-038](adr/ADR-038-modelos-claude-5-6.md)).

### Reparto por clase de caso

Por defecto todas las inyecciones SQL van a `agent.model`. Con el reparto activado, el motor clasifica cada una antes de llamar al modelo y, si su clase está en `agent.routing.classes`, pregunta primero a `agent.routing.model`:

```yaml
version: 1
agent:
  routing:
    enabled: true
```

| Clase | Cuándo |
| --- | --- |
| `helper-call` | Un valor pasa por una función que no es una conversión conocida (`String()`, `.trim()`...). |
| `intermediate` | Un valor no es un parámetro de la función: una variable local, un import o `this`. |
| `comments` | La función tiene comentarios, que podrían intentar dar instrucciones al modelo. |
| `multi-query` | La función tiene más de una consulta. |
| `typescript` | El fichero es TypeScript. |
| `literal` | Ninguna de las anteriores. |

Se aplica la primera que encaja, en ese orden. Si el modelo barato no está disponible, rechaza la petición, no da una respuesta válida o propone un cambio que no pasa la comprobación previa (V2–V4 sobre la función), el motor pregunta una vez a `agent.model`. Si declina, el motor se abstiene. Los reintentos y los escalados cuentan para el límite de `2 × codeRemediation.sqli.maxPerPullRequest` peticiones por PR, y una clave rechazada detiene todas las peticiones.

Por defecto solo se reparte `typescript`, la única clase en la que Sonnet 5.6 igualó los arreglos de Opus 5.6 por menos de la mitad de coste y sin arreglos erróneos. En las demás clases, menos `multi-query`, tampoco tuvo erróneos, pero costó algo más de la mitad. En `multi-query` publicó uno en 15 intentos ([ADR-038](adr/ADR-038-modelos-claude-5-6.md)). Sonnet 5.5 y Haiku 5.5 publicaron arreglos erróneos en todas las clases con el prompt de v1.1. Con el actual, Haiku 5.5 los sigue produciendo en cuatro de las seis ([sexta medición](comparativa-modelos-sqli.md#sexta-medición-haiku-55-con-la-regla-l1-c6)). El registro y el informe indican la clase y el modelo de cada propuesta.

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
| `remediation-fix-states.json` | Si cada arreglo fusionado seguía en pie al terminar el PR original. Lo escribe el job `cleanup`. |

En un repositorio público cualquiera puede descargarlos. No contienen secretos ni prompts. Los códigos de decisión están en el [Anexo A de la especificación](MVP-IMPLEMENTATION.md#anexo-a-catálogo-de-códigos).

### Estado de los arreglos fusionados

`remediation-fix-states.json` está en el artefacto `remediation-engine-fix-states-…` de la ejecución que cerró el PR original. Solo existe si se fusionó algún arreglo en él, y no contiene código, rutas ni mensajes de commit. El resumen del job muestra los totales.

| `state` | Significado |
| --- | --- |
| `kept` | El arreglo seguía como el motor lo escribió. |
| `reverted` | Volvió lo que el arreglo quitó y ya no estaba lo que puso. |
| `undetermined` | No se puede afirmar ninguna de las dos cosas. `reason` dice por qué. |

| `reason` | Causa |
| --- | --- |
| `changed` | El código o la versión cambiaron después, sin volver a como estaban. |
| `file-not-found` | El archivo se borró o se movió. |
| `file-not-readable` | El archivo pasa de 5 MB o no se puede interpretar. |
| `changed-before-merge` | El arreglo ya se había cambiado al fusionarse su PR. |
| `head-before-merge` | El último commit conocido es anterior a la fusión. |
| `fix-not-recognized` | No se pudo identificar qué cambió el arreglo. |
| `limit-reached`, `api-error` | Se agotó el límite de peticiones o de tiempo, o falló la API de GitHub. |

Si `complete` es `false`, puede faltar algún arreglo.
