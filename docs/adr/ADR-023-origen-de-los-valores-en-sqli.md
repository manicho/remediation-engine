# ADR-023 — Origen de los valores interpolados en SQL

- **Estado**: Aceptada
- **Fecha**: 2026-12-19
- **Relacionadas**: ADR-003, ADR-007, ADR-019, ADR-020, ADR-021

## Contexto

La regla de SQLi marca cualquier interpolación en una consulta (ADR-021). En código real eso incluye listas de columnas constantes, marcadores generados (`ids.map(() => '?').join(',')`), fragmentos elegidos con un ternario y números. Son avisos falsos, y el ruido hace que se ignoren los ciertos.

Además, un valor ya escapado que llega a través de una variable no se detectaba: dependía de que el modelo declinara, y Sonnet y Haiku no lo hicieron ([comparativa](../comparativa-modelos-sqli.md)).

## Alternativas

- **Más patrones en las reglas de Opengrep**: un patrón no puede comprobar que *todas* las asignaciones de una variable son fijas. `pattern-not` sobre `const X = "..."` omitiría también casos inseguros.
- **Modo *taint* con fuentes conocidas** (`req.body`…): solo avisa cuando reconoce el origen. Pierde inyecciones que llegan por parámetros de función, que son la mayoría en código con capas.
- **Preguntar al modelo**: coste por hallazgo y resultado no determinista en la detección.
- **Análisis del origen en el AST del archivo** (elegida).

## Decisión

Tras Opengrep, el motor analiza el origen de cada valor interpolado ([`src/shared/value-origin.ts`](../../src/shared/value-origin.ts)). Un hallazgo se omite solo si **todos** los valores de la consulta están demostrados. Ante la duda se notifica.

Se considera demostrado:

- texto escrito en el archivo, también a través de variables, si lo son todas sus asignaciones y modificaciones; enumeraciones, tablas constantes y bucles sobre ellas;
- números por conversión u operación (`Number(x)`, `+x`, `a * b`), contadores y longitudes de listas locales;
- el resultado de funciones del mismo archivo, y los parámetros de funciones no exportadas cuyas llamadas están todas a la vista;
- nombres citados por el driver (`escapeIdentifier`, `escapeId`, `pg-format.ident`) o duplicando la comilla de identificadores del motor, fuera de otras comillas.

Se sigue notificando, entre otros: parámetros, aunque su tipo TypeScript sea `number` (no se comprueba en ejecución); valores importados; `process.env`; filas de otra consulta; `escape()` de mysql2, que convierte objetos en SQL (ADR-020), y `escapeLiteral`.

El análisis de la base y el del *head* usan el mismo criterio, así que cambiar una constante por un valor externo produce un hallazgo nuevo. El número de consultas omitidas consta en el informe y en `remediation-run.json`.

El mismo recorrido, en sentido contrario, detecta **valores ya escapados**: si el valor puede venir de una función de escape a través de variables, propiedades, funciones locales o llamadas del archivo, las comprobaciones previas y V4 abstienen sin preguntar al modelo. Aquí la duda lleva a abstenerse.

## Resultado

Muestra local de 305 repositorios públicos, sin ejecutar su código ni publicar nombres: 122 que usan `pg` o `mysql2` y 183 elegidos por contener consultas interpoladas. La muestra de ADR-021 ya no existía; las cifras no son comparables con las suyas.

| | Antes | Después |
|---|---|---|
| Hallazgos de SQLi | 1 901 (139 repositorios) | 1 169 (122 repositorios) |
| Candidatos al modelo | 115 | 104 |

Se omiten 732 hallazgos (38,5 %). Se revisaron a mano las expresiones omitidas que no eran constantes evidentes, incluidos los 11 candidatos que desaparecen, y ninguna era una inyección.

## Consecuencias y límites

- Queda ruido: constantes y ayudantes importados de otro archivo, valores validados con una lista (`if (!PERMITIDOS.includes(x)) throw`) y métodos de la clase. Seguirlos exige analizar el flujo o varios archivos.
- Se asume que los métodos de array lo son de un array, y no se siguen los alias de objetos anidados.
- Un nombre citado no es una inyección, pero dejar que el usuario elija la tabla puede ser un fallo de autorización que el motor no ve.
- La detección ayuda a quien desarrolla de buena fe. No es una barrera contra quien quiera ocultar una inyección en su propio PR.
- Cuatro casos difíciles en los que el modelo debía declinar (palabra clave, constante, tabla de columnas y función SQL) ya no se notifican.
