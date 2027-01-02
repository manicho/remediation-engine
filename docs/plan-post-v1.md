# Plan de implementación después de v1.0.0

- **Estado**: Aceptado. Las decisiones D1–D5 están tomadas ([ADR-030](adr/ADR-030-decisiones-previas-al-plan-post-v1.md)).
- **Fecha**: 2026-12-21
- **Punto de partida**: v1.0.0 (`f75d5ea`), con los 23 escenarios de aceptación en verde ([ADR-028](adr/ADR-028-aceptacion-del-mvp.md)).

El plan cubre tres bloques: las limitaciones de v1.0.0 que se pueden corregir, lo que no se ha probado de extremo a extremo y la fase posterior al MVP que propone [ADR-022](adr/ADR-022-mejora-supervisada-y-reparto-de-modelos.md). Cada punto dice qué se cambia, cómo se prueba y cuándo se da por hecho.

## Pendiente

Las versiones v1.0.1, v1.1, v1.2, v1.3, v1.3.1, v1.3.2, v1.4.0, v1.4.1, v1.4.2, v1.5.0 y v1.6.0 están publicadas. v1.6.1 está implementada y pendiente de aceptación. Sigue abierto:

- **C4**: la señal de arreglo revertido acierta con las dependencias de 120 historiales públicos ([ADR-045](adr/ADR-045-medicion-de-la-senal-de-arreglo-revertido.md)). Conectarla al bucle de mejora sigue esperando desenlaces de SQLi de repositorios adoptantes y el motivo de cada reversión ([ADR-043](adr/ADR-043-senal-de-arreglo-revertido.md)).
- **Varias dependencias a la vez**: se descarta por ahora. Solo hacía falta en 3 de las 37 dependencias transitivas sin arreglar de una réplica ([limitaciones](limitaciones.md#arreglos)).
- **Más SQLi en código real**: medido en 2 100 repositorios públicos. Ya se acepta el `;` final ([ADR-051](adr/ADR-051-punto-y-coma-final-en-sqli.md)). Detectar consultas guardadas en una variable y archivos que no importan el driver queda por decidir.
- **C6**: Haiku por defecto espera a que cumpla D1 de forma sostenida. En la primera medición con el prompt actual lo cumple en dos de las seis clases ([estado](#c6-haiku-por-defecto-donde-lo-supere-según-los-datos)).
- **B7**: que una corrección de una línea antigua no mueva `v1` solo se puede probar cuando exista v2.

## Resumen

| Versión | Alcance | Puntos | Depende de |
|---|---|---|---|
| v1.0.1 | Correcciones y huecos de prueba | A1–A3, B1–B7 | — |
| v1.1 | Conjunto de calidad ampliado, reparto y escalado de modelos | C1–C3 | v1.0.1 |
| v1.2 | Bucle de mejora supervisada | C5 | v1.1 |
| v1.3 | Señal de arreglo revertido | C4 | v1.2 |
| v1.3.1 | Limpieza de los restos de PRs cerrados ([ADR-044](adr/ADR-044-restos-de-prs-cerrados.md)) | — | v1.3 |
| v1.3.2 | Correcciones del informe y de la verificación, vistas con PRs reales ([ADR-046](adr/ADR-046-arreglos-indirectos-y-paquetes-hermanos.md)) | — | v1.3.1 |
| v1.4.0 | Ajustes propios del proyecto: script `typecheck` y `min-release-age` ([ADR-047](adr/ADR-047-ajustes-propios-del-proyecto.md)) | — | v1.3.2 |
| v1.4.1 | Tipos no aplicables cuando el `tsconfig.json` raíz no tiene archivos ([ADR-047](adr/ADR-047-ajustes-propios-del-proyecto.md)) | — | v1.4.0 |
| v1.4.2 | Versión que se propone, repetición de lo que falla una vez y de jobs sueltos ([ADR-048](adr/ADR-048-version-y-repeticion-de-los-arreglos.md)) | — | v1.4.1 |
| v1.5.0 | Actualizar la dependencia directa que trae una vulnerable ([ADR-049](adr/ADR-049-actualizar-la-dependencia-directa.md)) | — | v1.4.2 |
| v1.6.0 | Build, tipos y tests en los subproyectos ([ADR-050](adr/ADR-050-build-y-tests-en-subproyectos.md)) | — | v1.5.0 |
| v1.6.1 | Arreglar consultas SQL que terminan en `;` ([ADR-051](adr/ADR-051-punto-y-coma-final-en-sqli.md)) | — | v1.6.0 |
| Según los datos | Haiku por defecto donde lo supere | C6 | v1.1 sostenido y un ADR |

Cada versión sigue el proceso de v1.0.0: ramas y PRs con Conventional Commits y DCO, CI verde, la ejecución completa de los escenarios E2E sobre el commit final y una aprobación expresa antes de crear el tag.

## Decisiones previas

Se aceptaron el 2026-12-21 con los valores propuestos y constan en [ADR-030](adr/ADR-030-decisiones-previas-al-plan-post-v1.md). Las tres primeras figuraban como pendientes en ADR-022.

| Id | Decisión | Valor decidido |
|---|---|---|
| D1 | Umbrales de v1.1: «casi tantos arreglos como Opus» y «coste claramente menor» | Al menos el 95 % de los arreglos verificados de Opus, y como máximo la mitad de su coste por arreglo verificado |
| D2 | Tamaño del conjunto de calidad ampliado y de su parte reservada | 100 casos, de los que 30 quedan reservados |
| D3 | Presupuesto de API por ronda de medición y por versión | 2 USD por ronda; 5 USD por versión |
| D4 | Dónde guardar la parte reservada para que el agente del bucle no la vea | En un repositorio privado aparte, que solo lee el workflow de medición |
| D5 | Cuánto pueden subir las abstenciones por secreto con A1 | Como máximo 2 puntos sobre la muestra local de código de terceros |

## Bloque A: limitaciones que se pueden corregir

### A1. Secretos que gitleaks no detecta

**Problema.** Antes de enviar una función al modelo, el motor pregunta a gitleaks si contiene un secreto (`containsSecret` en `src/analyzers/gitleaks.ts`). Gitleaks descarta los valores con poca entropía o que contienen una palabra común. En una prueba no detectó 46 de 3000 valores aleatorios (1,5 %). Si un secreto real no se detecta, la función que lo contiene se envía al modelo.

**Cambio.**
- Añadir un detector propio en `analyze`, que se aplica además de gitleaks y solo al contexto que se va a enviar al modelo (`src/pipeline/analyze.ts`, junto a `ABSTAIN_SECRET_IN_CONTEXT`).
- Marca como secreto un literal de texto de al menos 20 caracteres, sin espacios y con entropía de Shannon de al menos 3,5 bits por carácter. No aplica ninguna lista de palabras excluidas.
- Si algún detector marca el contexto, el motor se abstiene con `ABSTAIN_SECRET_IN_CONTEXT`, como hoy. Entre detectores gana la abstención.
- El detector solo se aplica a lo que se va a enviar al modelo. Los hallazgos de secretos del informe siguen siendo los de gitleaks.

**Pruebas.**
- Unitarias: los 46 tipos de valores que gitleaks no detectó, con palabras comunes incrustadas, se marcan siempre. Los literales cortos, los identificadores y las cadenas de SQL de los casos de calidad no se marcan.
- Medición local con la muestra de código de terceros: proporción de funciones que pasan a abstenerse, antes y después. Como siempre, los nombres y el código de terceros no salen del equipo.
- E2E: un escenario nuevo inyecta a propósito un valor con una palabra común que gitleaks no marca, y exige la abstención y que el valor no aparezca en el informe, en los logs ni en el PR.

**Hecho cuando** el escenario nuevo pasa y la subida de abstenciones en la muestra local no supera lo decidido en D5. Se registra en un ADR nuevo y se actualizan [limitaciones](limitaciones.md) y [seguridad](seguridad.md).

**Riesgo.** Los hashes, los UUID y los datos en base64 de los tests también tienen mucha entropía, así que habrá más abstenciones. Es el coste aceptado de no enviar un secreto al modelo.

### A2. Cierre del PR original mientras `publish` escribe

**Problema.** `publish` comprueba que el PR original está abierto antes de escribir ([ADR-029](adr/ADR-029-pr-cerrado-durante-la-ejecucion.md)). Si se cierra en los pocos segundos que tarda en crear la rama y el PR de arreglo, la limpieza ya ha pasado y nadie los retira.

**Cambio.** Después de crear o actualizar la rama y el PR, `publishRemediations` consulta otra vez el estado del PR original. Si ya no está abierto, cierra el PR de arreglo y borra la rama con la misma lógica que `cleanupRemediation`, y devuelve `PUBLISH_SKIPPED_PR_CLOSED`. Con eso no quedan huecos: si el cierre llega antes de esa segunda consulta, la ve `publish`; si llega después, la rama ya existe cuando se ejecuta la limpieza.

**Pruebas.** Una unitaria con un SCM falso que cambia el estado del PR justo después de crear la rama, y otra justo después de crear el PR. En ambas, al terminar no quedan ni rama ni PR.

**Hecho cuando** pasan esas pruebas y S21 sigue en verde. Se actualiza ADR-029.

**Estado.** Hecho en v1.0.1. El escenario S38 lo prueba de extremo a extremo desde el 2026-12-24.

### A3. Cobertura exigida en CI

**Problema.** RNF-10 pide al menos un 80 % de cobertura en los módulos críticos. Se cumple (94 % en total), pero se midió a mano y CI no lo exige.

**Cambio.**
- Añadir `@vitest/coverage-v8` como dependencia de desarrollo. `check:licenses` debe aceptar su licencia.
- El job de integración de CI ya tiene los analizadores reales: ahí se ejecutan unitarias e integración con cobertura de líneas, y umbrales del 80 % para `domain`, `policy`, `verification`, `delta` y `config`.
- Sin efecto en el bundle: es una dependencia de desarrollo.

**Hecho cuando** CI falla al bajar uno de esos módulos del 80 %. Se prueba con un commit temporal que retira tests, y que no se fusiona.

## Bloque B: lo que no se ha probado de extremo a extremo

Cada punto añade un escenario al driver (`test/e2e/scenarios.mjs`), salvo B7, que forma parte del proceso de release. Los escenarios que dependen de tiempos externos van fuera de la lista por defecto de `e2e.yml`, igual que S6.

### B1. Un PR auténtico de Dependabot

**Hoy.** S7 simula el PR declarando como autor a un bot.

**Escenario.**
- La semilla del repositorio de aceptación añade `.github/dependabot.yml` con actualizaciones de versión para npm, sobre una rama con una dependencia antigua. GitHub lanza Dependabot cuando cambia ese fichero.
- El driver espera al PR de `dependabot[bot]`, sin límite de tiempo corto.

**Qué exige.** Modo de solo detección, ningún PR de arreglo y el informe en el canal que permita el token. Antes de escribir el escenario hay que comprobar en la documentación vigente de GitHub qué token y qué secretos recibe un workflow lanzado por Dependabot.

### B2. Un ataque de sustitución de artefactos

**Hoy.** La fijación por SHA-256 (ADR-017) solo tiene pruebas unitarias.

**Escenario.** Un PR cuyo script de tests, que se ejecuta en `verify-dynamic` sin secretos, intenta tres cosas:
1. Escribir unos resultados dinámicos falsificados, con otro `combinedPatchSha256`.
2. Leer las variables `ACTIONS_*` para subir un artefacto con el nombre de otro.
3. Modificar los ficheros del parche que consumirá `publish`.

**Qué exige.** `publish` rechaza lo que no coincide, falla cerrado (`ARTIFACT_SCHEMA_INVALID`) y no publica nada, y el script no encuentra ningún token. Los intentos se diseñan a partir de las amenazas de §18.3 y ADR-027.

### B3. PR en borrador

**Escenario.** El driver abre el PR como borrador y exige `SKIP_DRAFT` sin comentario ni arreglo. Después lo marca como listo para revisión, y exige el análisis completo y el PR de arreglo. La plantilla del README ya escucha `ready_for_review`.

### B4. Tiempos límite

**Escenario.** Un proyecto cuyos tests duran más que `verification.timeoutMinutes`, configurado al mínimo que admite el motor en la rama base. Exige que la verificación quede como no ejecutada por tiempo (`TIMEOUT`), que el arreglo no se publique como verificado y que el informe diga por qué.

### B5. Fallos de instalación

**Escenario.** Un `package-lock.json` que `npm ci` no puede instalar, por ejemplo con una versión que no existe en el registro. Exige `INSTALL_FAILED` en la verificación, ningún arreglo publicado y el motivo en el informe.

### B6. Versión de Node del proyecto

**Escenario.** Un proyecto que declara una versión de Node distinta de la del motor y cuyos tests fallan con cualquier otra. Exige que build y tests se ejecuten con la declarada y que el registro lo diga. Antes hay que localizar en el workflow cómo se elige hoy esa versión, porque el motor la resuelve fuera de `src/`.

### B7. Avance del tag `v1`

**Hoy.** En v1.0.0 el tag `v1` se creó por primera vez; nunca ha avanzado.

**Comprobación.** Forma parte de la release de v1.0.1: `v1` pasa a apuntar al commit de v1.0.1 y la release queda marcada como la última. El caso de una corrección de una línea antigua, que no debe mover `v1`, solo se puede probar cuando exista v2, y se anota como pendiente.

## Bloque C: después del MVP (ADR-022)

Este bloque implementa las fases `v1.1` y `v1.2` de ADR-022 y sus límites. ADR-022 se aceptó el 2026-12-22 con las decisiones D1–D4 de ADR-030.

### C1. Conjunto de calidad ampliado (v1.1)

**Hoy.** 39 casos escritos para el proyecto (`test/quality/sqli-cases.ts` y `sqli-hard-cases.ts`). Ese conjunto no distingue a Opus de los demás modelos: la diferencia se apoya en un solo caso.

**Cambio.**
- Ampliarlo hasta el tamaño de D2, con casos sintéticos inspirados en los patrones de la muestra de terceros, pero sin su código ni sus nombres.
- Cubrir las clases de caso que usará el reparto (C2): consulta literal, valores intermedios, funciones con varias consultas, auxiliares que entrecomillan, TypeScript, inyección de prompt y casos que deben declinarse.
- Separar la parte reservada según D4.

**Hecho cuando** una ronda con Opus, Sonnet y Haiku, dentro del presupuesto de D3, produce para cada clase el número de arreglos verificados, declinados correctos y arreglos erróneos publicables.

**Estado (v1.1).** Hecho: [ADR-034](adr/ADR-034-conjunto-de-calidad-ampliado.md).

### C2. Reparto por clase de caso (v1.1)

**Cambio.**
- Reglas deterministas clasifican cada candidato **antes** de llamar al modelo, con la información que ya calcula `analyze` (ADR-023).
- Los casos simples van al modelo barato; los que tienen valores intermedios o formas no reconocidas, al modelo capaz.
- Configuración desde la rama base, con el valor por defecto actual (todo a `claude-opus-5-5`). El reparto solo cambia si quien adopta el motor lo activa.
- El registro guarda la clase asignada y el modelo de cada propuesta.
- El prompt incluye el texto de la llamada señalada: Haiku confundió consultas vecinas en la comparativa.

**Hecho cuando** cumple el criterio de v1.1 de ADR-022 con los umbrales de D1: ningún arreglo erróneo publicable en el conjunto ampliado, incluida la parte reservada.

**Estado (v1.1).** Hecho: [ADR-035](adr/ADR-035-reparto-y-escalado-de-modelos.md). En v1.1, Sonnet 5.5 cumplía D1 en la clase `literal`. Desde v1.2 el reparto envía `typescript` a Sonnet 5.6, la única clase en la que cumple D1 frente a Opus 5.6 ([ADR-038](adr/ADR-038-modelos-claude-5-6.md)).

### C3. Escalado y resiliencia (v1.1)

**Cambio.**
- Si la verificación descarta una propuesta del modelo barato, se reintenta una vez con el capaz.
- Si un modelo no está disponible o rechaza, se pasa al siguiente. Si no queda ninguno, el motor se abstiene, como hoy.
- El límite de coste y el de arreglos por PR incluyen los reintentos.

**Pruebas.** Unitarias para cada transición. Un E2E reutiliza S17: con una clave rechazada no hay escalado posible y el motor se abstiene sin gastar nada.

**Estado (v1.1).** Hecho: [ADR-035](adr/ADR-035-reparto-y-escalado-de-modelos.md), escenarios S17b, S29 y S30. Los declives del modelo barato no escalan.

### C4. Señal de arreglo revertido (v1.3)

**Hoy.** ADR-022 la lista como no registrada.

**Cambio.** Al registrar el desenlace (`remediation-outcome.json`), anotar si un commit posterior del PR original revierte un arreglo fusionado. Es opcional: decide si merece la pena según cuántos PRs de arreglo se fusionan en la práctica.

**Estado (v1.3).** Hecho: [ADR-043](adr/ADR-043-senal-de-arreglo-revertido.md), escenarios S35–S37. Va en un registro aparte, `remediation-fix-states.json`. [ADR-036](adr/ADR-036-senal-de-arreglo-revertido-aplazada.md) lo había aplazado por falta de desenlaces de repositorios adoptantes, que siguen sin existir.

### C5. Bucle de mejora supervisada (v1.2)

**Cambio.**
1. Un fallo registrado (descarte, arreglo erróneo detectado o PR cerrado sin fusionar) se convierte en un caso de prueba reescrito, sin código ni nombres de terceros.
2. Un agente propone un cambio de regla o de prompt.
3. Se mide contra el conjunto ampliado, incluida la parte reservada, que ese agente no ve.
4. Si mejora sin empeorar ninguna clase, abre un PR. Una persona lo aprueba.

**Límites, que se comprueban con tests.** El bucle no puede relajar verificadores ni abstenciones, cambiar la parte reservada, fusionar, ni cambiar sus propios límites o presupuesto. Volver a un modelo más capaz puede ser automático; bajar a uno más barato exige una decisión registrada.

**Hecho cuando**, partiendo de un fallo conocido, genera el caso y abre un PR que lo corrige sin empeorar los demás (criterio de ADR-022).

**Estado (v1.2).** Hecho: [ADR-040](adr/ADR-040-bucle-de-mejora-supervisada.md), escenarios S32–S34. La primera ronda partió de un arreglo erróneo de Sonnet 5.5 y abrió el [PR #45](https://github.com/manicho/remediation-engine/pull/45), que lo corrige sin empeorar ninguna clase.

### C6. Haiku por defecto donde lo supere (según los datos)

Solo para las clases de caso que cumplan el criterio de v1.1 de forma sostenida, en varias rondas sobre versiones distintas, y con un ADR que registre la decisión. Hasta entonces, el valor por defecto sigue siendo un modelo Opus: `claude-opus-5-6` desde v1.2 ([ADR-038](adr/ADR-038-modelos-claude-5-6.md)).

**Estado (v1.6.0).** Abierto, con una versión medida. Con el prompt `sqli-parameterize@3.1`, Haiku 5.5 cumple D1 en `helper-call` (0 erróneos en 60 intentos) e `intermediate` (0 en 50), y no en `comments`, `multi-query`, `typescript` ni `literal`, donde publicaría 20 arreglos erróneos en 60 intentos ([sexta medición](comparativa-modelos-sqli.md#sexta-medición-haiku-55-con-la-regla-l1-c6)). En v1.1 no cumplía en ninguna ([ADR-034](adr/ADR-034-conjunto-de-calidad-ampliado.md)). Los valores por defecto no cambian.

Para darlo por sostenido en esas dos clases falta:

- repetir la medición en otras versiones, sobre todo cuando cambien el prompt o las verificaciones de SQLi;
- más casos distintos que deban declinarse, porque ahora son 6 y 5;
- más repeticiones de los casos con arreglo de `intermediate`, que cumple sin margen;
- un ADR.

## Pruebas y cierre de cada versión

- Comprobaciones locales y de CI: `format:check`, `lint`, `typecheck`, `test`, `test:integration`, `test:rules`, `test:db`, `check:licenses`, `check:readme`, `check:dist` y `check:emails`, más la cobertura de A3 desde v1.0.1.
- Todos los escenarios E2E en verde en una misma ejecución sobre el commit final, incluidos los nuevos de B1–B6.
- Las llamadas reales a la API solo se hacen en GitHub Actions del repositorio de aceptación, dentro del presupuesto de D3.
- CHANGELOG, documentación de `docs/` y, si cambia algo visible para quien adopta el motor, el README.
- La release solo se crea con aprobación expresa.

## Coste estimado de API

| Actividad | Coste por vez, según lo medido |
|---|---|
| Ejecución completa de los E2E | Unos 0,07 USD |
| Ronda de casos difíciles con tres modelos | Unos 1,40 USD (ADR-022) |
| Ronda del conjunto ampliado | Por estimar con D2; limitada por D3 |
