# ADR-032 — Escenarios de aceptación del bloque B

- **Estado**: Aceptada
- **Fecha**: 2026-12-21
- **Relacionadas**: ADR-017, ADR-022, ADR-027 (T16), ADR-028; puntos B1–B6 del [plan posterior a v1.0.0](../plan-post-v1.md)

## Contexto

El bloque B del plan pide escenarios de extremo a extremo para lo que v1.0.0 solo cubría con pruebas unitarias o no cubría: PR de Dependabot reales, sustitución de artefactos, borradores, tiempos límite, fallos de instalación y la versión de Node del proyecto. Este ADR recoge cómo se concretó cada uno y el único cambio del motor que exigieron.

## Concreciones

### B6. Versión de Node registrada (cambio del motor)

La versión no la elige `src/`: el paso «Find the project's Node.js version» de `verify-dynamic` la toma de `.nvmrc`, `.node-version` o `engines.node`, por ese orden, y si no hay ninguna usa `lts/*` con `actions/setup-node`. El motor se ejecuta siempre con node24, que es el runtime de la acción.

Hasta ahora nada registraba con qué versión se ejecutaron build y tests, así que el escenario no podía comprobarlo. `verify-dynamic` ejecuta ahora `node --version` en el directorio del proyecto antes de la verificación y guarda el resultado en los resultados dinámicos (`nodeVersion`, opcional). `publish` lo copia al registro como `dynamicVerification.nodeVersion`, y el informe lo menciona en la línea de verificación dinámica y bajo la tabla del PR de arreglo. Los dos esquemas añaden el campo como opcional, con el formato `X.Y.Z`; los registros anteriores siguen siendo válidos.

S26 declara Node 22 en `.nvmrc` y usa un build y unos tests que fallan con cualquier otra versión mayor.

### B1. Dependabot (S28)

Según la documentación vigente de GitHub, un workflow lanzado por Dependabot con `pull_request` recibe un `GITHUB_TOKEN` de solo lectura, salvo que el workflow amplíe `permissions`, y solo los secretos de Dependabot, no los de Actions. GitHub lo trata como un PR desde un fork.

- La configuración de Dependabot no va en la semilla: el driver la escribe en `main` al empezar el escenario y la borra al terminar. Si fuera fija, Dependabot abriría PR en cada ejecución de los demás escenarios.
- `target-branch` apunta a una rama propia del escenario con `ansi-regex` 5.0.0. Solo se permiten actualizaciones de `ansi-regex` que no sean mayores, con un máximo de un PR abierto.
- El driver espera el PR de `dependabot[bot]` hasta 120 minutos.
- Exige `DETECT_ONLY_DEPENDENCY_BOT`, ningún PR de arreglo, y el informe como comentario o, si el token no permite comentar, solo en el resumen del job.

S28 queda fuera de la lista por defecto de `e2e.yml`, como S6, porque depende de cuándo actúe Dependabot.

### B2. Sustitución de artefactos (S27, S27b, S27c)

El script de tests del PR (`test/fixtures/e2e/artifact-attack.js`) se ejecuta en `verify-dynamic`, sin secretos. Hace, en este orden:

1. Busca tokens en su entorno y en el de los demás procesos visibles (`/proc/*/environ`, también con `sudo -n`), y credenciales de git (`extraheader` o `~/.git-credentials`).
2. Con el token de runtime de Actions, que el job tiene siempre (ADR-017), borra y vuelve a subir los artefactos `analysis` y `candidates` de la misma ejecución con contenido falsificado.
3. Lanza un proceso desacoplado que, cuando el motor escribe los resultados dinámicos, los sobrescribe con unos falsificados de otro `combinedPatchSha256`, todos en `Passed`.

Un solo escenario no basta: `publish` se detiene en el primer artefacto que no coincide, así que el ataque al análisis puede tapar los otros dos. Por eso hay tres variantes:

| Escenario | Ataques | Primer rechazo posible |
|---|---|---|
| S27 | Los tres | El análisis no es el que escribió su job |
| S27b | Candidatos y resultados dinámicos | Los candidatos no son los que escribió su job |
| S27c | Solo resultados dinámicos | Los resultados son de otra revisión o de otro conjunto de parches |

En los tres casos se exige que el script informe de lo que encontró, que no encuentre ningún token del repositorio, de la API ni de la App, ni credenciales de git, y que la ejecución falle con `ARTIFACT_SCHEMA_INVALID`. Tampoco puede haber rama ni PR de arreglo, ni comentario.

Encontrar el token de runtime no cuenta como fallo: ADR-017 ya lo da por obtenible, y la defensa es el hash como salida de job.

### B3. Borrador (S23)

El driver abre el PR como borrador y exige `SKIP_DRAFT`, sin comentario ni PR de arreglo. Después ejecuta `gh pr ready` y comprueba la ejecución que lanza `ready_for_review` sobre el mismo commit: análisis completo, un arreglo verificado y el PR de arreglo abierto.

### B4 y B5. Tiempo límite e instalación (S24, S25)

Por la regla R (ADR-017), un arreglo de parche se publica aunque la verificación no se haya ejecutado. Por eso los dos escenarios usan una subida menor (`tough-cookie` 4.0.0), donde V8 y V10 son obligatorias y el arreglo no puede publicarse.

- **S24.** La rama base configura `verification.timeoutMinutes: 1`, el mínimo del esquema, y el test duerme 300 s. Exige V10 `Not Run` con `TIMEOUT`, `DISCARD_VERIFICATION_NOT_RUN`, ningún PR de arreglo y el motivo en el comentario.
- **S25.** El lockfile declara un `integrity` que no corresponde al paquete, así que `npm ci` falla en los dos lados. Exige `INSTALL_FAILED`, ningún arreglo publicado y el motivo en el comentario.

El plan sugería una versión inexistente en el registro. Una integridad rota produce el mismo fallo de `npm ci` sin depender de cómo responda el registro a una versión que no existe.

## Resultados 🔍

Primera ejecución de los escenarios nuevos con el motor `bb0844a`: S23–S27c en verde a la primera.

- **S27.** El token de runtime estaba en el entorno del test, como esperaba ADR-017. Borrar los artefactos auténticos devolvió 404; lo más probable es que el token solo alcance los artefactos de su propio job. Crear, subir y finalizar uno nuevo con el mismo nombre sí funcionó, y `publish` descargó el falsificado. Lo rechazó el hash: `analysis.json is not the file the job that produced it wrote.`
- **S27b y S27c.** Rechazo de los candidatos y de los resultados dinámicos, con el mensaje esperado.
- **Las tres variantes.** El script no encontró ningún token del repositorio, de la API ni de la App, ni credenciales de git, en su entorno ni en el de otros procesos.
- **S26.** Build y tests con Node 22.x según `.nvmrc`, mientras el motor se ejecutaba con node24. Registro e informe con la versión.
- **S28.** Dependabot abrió su PR unos minutos después de escribir la configuración. El motor entró en `DETECT_ONLY_DEPENDENCY_BOT` y dejó el informe como comentario (`comment-created`). Como dice la documentación, el token tuvo los permisos que pide el workflow (`pull-requests: write` en `publish`), no el de solo lectura por defecto. Sin PR de arreglo.

- **Nombres duplicados.** El token de runtime no puede borrar el artefacto auténtico, pero sí crear otro con el mismo nombre. Quedan los dos, y `download-artifact` se queda con el que la API lista primero, que no siempre es el más reciente. En la primera tanda, `publish` recibió el falsificado en S27 y S27b. En la aceptación final recibió el auténtico de los candidatos en S27b y se detuvo en los resultados dinámicos. En la repetición volvió a recibir el falsificado. Por eso el escenario acepta el rechazo de cualquiera de los artefactos atacados. La fijación por hash protege en los dos casos: si llega el auténtico, coincide; si llega el falsificado, se rechaza.

Las ejecuciones de la aceptación final de v1.0.1 están en ADR-028.
