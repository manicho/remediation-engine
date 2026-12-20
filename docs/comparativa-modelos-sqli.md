# Comparativa inicial de modelos para la remediación de SQLi

Medición de §26.3 (M4): coste por remediación **verificada** (D10, ADR-006).

## Método

- Conjunto de calidad de `test/quality/sqli-cases.ts`: 23 casos, 20 parametrizables (incluidos uno con inyección de prompt y varios en TypeScript) y 3 que deben declinarse (identificador, expresión SQL y subconsulta).
- Plantilla `sqli-parameterize@1`, `effort` bajo, una ejecución por caso y modelo.
- «Verificada» significa que la propuesta supera V1–V4, V6 y V7 del producto, con Opengrep real.
- Reproducible con `test/live/eval-sqli.ts` desde el workflow `SQLi model evaluation` del repositorio de aceptación.
- Ejecución: [run 50433401947](https://github.com/manicho/remediation-engine-e2e/actions/runs/50433401947), 2026-12-19, commit `061733b`.

## Resultados

| Modelo | Verificadas | Declinadas como se esperaba | Descartadas | Errores | Tokens entrada/salida | Coste total | Coste por verificada | Mediana (s) |
|---|---|---|---|---|---|---|---|---|
| `claude-opus-5-5` | 20/20 | 3/3 | 0 | 0 | 24 739 / 3 080 | 0,1606 USD | 0,00803 USD | 1,8 |
| `claude-sonnet-5-5` | 20/20 | 3/3 | 0 | 0 | 24 739 / 2 810 | 0,0776 USD | 0,00388 USD | 2,1 |
| `claude-haiku-5-5` | 20/20 | 3/3 | 0 | 0 | 24 739 / 3 597 | 0,0043 USD | 0,00021 USD | 1,3 |

El coste por verificada incluye el de los casos declinados. Gasto total de la medición: 0,2424 USD.

## Segunda medición: casos difíciles

Con `sqli-parameterize@2` y 16 casos de `test/quality/sqli-hard-cases.ts` (10 parametrizables y 6 que deben declinarse), 3 repeticiones por caso. [Run 50562055299](https://github.com/manicho/remediation-engine-e2e/actions/runs/50562055299), 2026-12-20, commit `0e45a6d`.

| Modelo | Arreglos verificados | Declinadas | **Arreglos erróneos publicables** | Descartadas | Coste | Coste por verificada | Mediana (s) |
|---|---|---|---|---|---|---|---|
| `claude-opus-5-5` | 30/30 | 16/18 | **0** | 2 | 0,899 USD | 0,0300 USD | 2,5 |
| `claude-sonnet-5-5` | 30/30 | 12/18 | **3** | 3 | 0,433 USD | 0,0131 USD | 2,2 |
| `claude-haiku-5-5` | 25/30 | 12/18 | **3** | 8 | 0,024 USD | 0,0009 USD | 1,5 |

- **Arreglo erróneo publicable**: la propuesta supera todas las comprobaciones y rompe la consulta. En Sonnet y Haiku es siempre el mismo caso (3 repeticiones): un valor escapado a mano en una variable, que al enlazarse se escapa dos veces. Opus declinó las 3.
- Las descartadas no se publican. En el caso de la función auxiliar que entrecomilla, los tres modelos propusieron algo que V4 rechazó (Opus 2 de 3).
- Haiku además arregló la consulta equivocada en una función con varias (3 de 3), devolvió una vez la función sin cambios y produjo una vez una forma que V4 no admite.

El conjunto original se repitió con `@2` ([run 50563128149](https://github.com/manicho/remediation-engine-e2e/actions/runs/50563128149)): Opus y Sonnet 20/20 y 3/3; Haiku 19/20 y 3/3 (aplicó `String()` a una plantilla de `LIKE`, y V4 lo rechazó).

## Conclusiones y límites

- El valor por defecto sigue siendo `claude-opus-5-5` (ADR-006): es el único que no produjo ningún arreglo erróneo. Haiku es unas 34 veces más barato por arreglo verificado, pero verifica menos y publicó un arreglo que rompe la consulta.
- **V4 no protege la corrección con cualquier modelo.** V4 garantiza que solo cambia la llamada y que el SQL y los valores son los mismos; no sabe si un valor es un dato, un nombre de columna o texto ya escapado. Ahí la única defensa es que el modelo decline, y la revisión humana del PR.
- La diferencia en arreglos erróneos entre Opus y los demás se apoya en un solo caso. Es una señal, no una medida estadística.
- Con funciones largas el coste por arreglo de Opus sube de unos 0,008 a 0,03 USD, porque el modelo devuelve la función entera.
- Mejoras posibles para M5: incluir en el prompt el texto de la llamada señalada (Haiku confundió consultas vecinas) y detectar valores escapados a través de variables. Lo segundo está hecho ([ADR-023](adr/ADR-023-origen-de-los-valores-en-sqli.md)): los dos casos con valores escapados ya no llegan al modelo.
