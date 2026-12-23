# ADR-040 — Bucle de mejora supervisada

- **Estado**: Aceptada
- **Fecha**: 2026-12-23
- **Relacionadas**: ADR-017, ADR-022, ADR-024, ADR-030, ADR-034, ADR-037, ADR-038

## Contexto

El punto C5 del [plan](../plan-post-v1.md) pide un bucle que convierta un fallo registrado en un caso de prueba, proponga un cambio de regla o de prompt, lo mida contra el conjunto ampliado y abra un PR que apruebe una persona. ADR-022 fija sus límites.

## Decisión

El workflow `Improvement loop` del repositorio de aceptación ([improve.yml](../../test/e2e/seed/.github/workflows/improve.yml)) ejecuta el código de [scripts/improve](../../scripts/improve). Se lanza a mano y trata un fallo por ronda.

### Qué puede cambiar

Una **regla aprendida**: una línea de texto que se añade al prompt desde `src/domain/learned-rules.json`. Hay dos tipos: `decline` añade una condición para declinar y `rewrite`, una instrucción sobre cómo reescribir la llamada. No hay ningún tipo que reduzca las condiciones para declinar. Con ella va su **caso** en `test/quality/sqli-learned.cases` y el `dist/index.js` resultante. El bucle no puede escribir ningún otro archivo.

La versión del prompt pasa a `sqli-parameterize@3.N`, con N reglas aprendidas, así que cada registro de ejecución dice con cuáles se hizo un arreglo.

### Jobs

| Job | API key | Casos reservados | Escritura | Qué hace |
| --- | --- | --- | --- | --- |
| `intake` | No | No | No | Reduce el fallo a sus datos |
| `agent` | Sí | No | No | Pide al modelo capaz un caso y una regla, y prueba el caso con el modelo que falló |
| `build` | No | No | No | Valida la propuesta, la aplica, pasa los tests y comprueba que Opengrep detecta el caso |
| `measure` | Sí | Lectura | No | Mide el cambio y publica solo agregados |
| `pull-request` | No | No | Sí | Abre el PR, sin instalar dependencias |

El agente puede dar hasta cinco respuestas. Si el modelo que falló acierta el caso nuevo, el fallo no se reproduce y el agente escribe otro. En el primer ensayo, el caso era demasiado fácil: Sonnet 5.5 lo acertó 3 de 3 veces sin la regla ([51379071776](https://github.com/manicho/remediation-engine-e2e/actions/runs/51379071776)).

Cada artefacto se fija con SHA-256 (ADR-017), y el veredicto nombra el del cambio que midió. El agente no recibe nada de `measure`: si una ronda falla ahí, no sabe por qué.

### Fuentes de fallos

- `known`: un fallo visto en una medición, anotado por una persona en `test/quality/known-failures.json`. El caso es público y de este proyecto, así que el agente ve su código.
- `discard`: un arreglo descartado, a partir de `remediation-run.json`.
- `closed`: un PR de arreglo que una persona cerró sin fusionar, según `remediation-outcome.json`.

De los dos últimos solo pasan datos de listas cerradas: modelo, driver, lenguaje, clase, resultado y códigos de las comprobaciones. No pasan rutas, nombres, código ni explicaciones, porque pueden ser de terceros. El agente inventa el caso a partir de ellos.

### Cuándo se acepta

1. El modelo que falló se equivoca en el caso nuevo al menos 2 de 3 veces sin la regla, y acierta 3 de 3 con ella.
2. Ese modelo, el modelo por defecto y el del reparto aciertan el caso nuevo y no empeoran en **ninguna** clase respecto a `test/quality/baselines.json`: ni un arreglo verificado menos, ni un declive esperado menos, ni un arreglo erróneo más. Los dos primeros se miden con los 100 casos; el del reparto, en sus clases y en la del caso nuevo.

La medición se detiene en el primer empeoramiento.

### Límites

Están en `scripts/improve/limits.ts` y `src/domain/learned-rules.ts`, que el bucle no puede escribir. Los comprueba `test/unit/improve.test.ts`:

- **Verificadores y abstenciones**: fuera de los archivos permitidos. El texto de una regla no puede anular otras ni decir que no se decline, y las líneas fijas del prompt no cambian.
- **Parte reservada**: solo la lee `measure`, con un token de solo lectura.
- **Fusión**: ningún paso fusiona, aprueba ni modifica una rama existente. `main` exige además la aprobación de una persona.
- **Presupuesto**: 0,20 USD el agente y 1,75 USD la medición. La última petición de cada uno puede pasarse un poco, y aun así la ronda queda en los 2 USD de D3. La entrada del workflow solo puede bajarlo.
- **Modelos**: el bucle no los cambia. Bajar a uno más barato exige un ADR anotado en `docs/model-decisions.json`; subir a uno más capaz, no (ADR-038).

### Tamaño del conjunto

D2 no se reabre: cada caso aprendido ocupa el lugar de un caso `literal` redundante, en el orden de `NEXT_REPLACED`. Hay cuatro. Cuando se agoten, el bucle se detiene hasta que se decida de nuevo el tamaño.

### Después de fusionar

Una persona anota los resultados nuevos en `baselines.json`. Mientras no correspondan a la versión del prompt, el bucle no vuelve a medir. Tampoco mide un modelo sin referencia: antes de usar un fallo de Opus 5.5 habrá que medirlo con el prompt actual.

### Ensayo

Con `rehearsal`, el bucle recorre los mismos pasos con una medición corta, sin exigir que el fallo se reproduzca, y abre el PR en el repositorio de aceptación. Un ensayo no puede abrir un PR en el del motor. Lo usan los escenarios S32 y S33; S34 comprueba la fuente `closed`.

## Primera ronda

Fallo de partida: Sonnet 5.5 parametrizó en `x-decline-quote-helper` el resultado de una función que ya devuelve SQL. Ronda [51381964806](https://github.com/manicho/remediation-engine-e2e/actions/runs/51381964806), 2026-12-23, 1,90 USD (0,20 el agente y 1,70 la medición):

- El agente necesitó cinco respuestas: dos eran casos que el motor no envía a ningún modelo y otras dos, casos que Sonnet 5.5 acertaba.
- Caso nuevo: Sonnet 5.5 falló 3 de 3 veces sin la regla y acertó 3 de 3 con ella.
- La regla L1 pide declinar cuando el nombre, el import o el cuerpo de una función muestran que devuelve texto SQL, y excluye las que solo calculan, buscan o normalizan datos.

| Modelo | Verificados | Declinados correctos | Erróneos publicables |
| --- | --- | --- | --- |
| `claude-sonnet-5-5` | 69 → 69 de 69 | 21 → 29 de 30 | 9 → 1 |
| `claude-opus-5-6` | 69 → 69 de 69 | 30 → 30 de 30 | 0 → 0 |
| `claude-sonnet-5-6` (`helper-call` y `typescript`) | 17 → 17 de 17 | 10 → 10 de 10 | 0 → 0 |

Ninguna clase empeoró en ningún modelo. El bucle abrió el [PR #45](https://github.com/manicho/remediation-engine/pull/45). El primer intento de abrirlo falló porque la App no estaba instalada en el repositorio del motor; se repitió solo ese job.

Es una medición por caso y modelo. La mejora de Sonnet 5.5 en cinco clases es una señal clara; que el resto no empeore, con el tamaño de cada clase, no descarta diferencias pequeñas.

## Alternativas

- **Que el agente edite el repositorio.** Más flexible, pero habría que demostrar para cada cambio que no relaja nada. Una regla de texto acotada se puede comprobar.
- **Varias rondas con lo que dice la medición.** El agente acabaría ajustando la regla a los casos reservados, que dejarían de servir.
- **Comparar totales en vez de clases.** Ocultaría que una clase empeora mientras otra mejora.

## Consecuencias

- Una clase con ruido puede rechazar un cambio bueno. Se prefiere a aceptar uno malo.
- Una regla no arregla lo que depende del código del motor. Esos fallos siguen siendo trabajo de una persona.
- La clave privada de la App está en `measure` y en `pull-request`, y permite pedir tokens de todos los repositorios donde está instalada. Lo que lo impide es que esos dos jobs solo ejecutan código del motor: lo que escribió el agente es para ellos un dato, y el `dist/index.js` del cambio no se ejecuta.
- El límite de 5 USD por versión lo controla la persona que lanza las rondas.
- Los artefactos de una ejecución caducan: un fallo de un descarte o de un PR cerrado solo se puede usar mientras existan.
