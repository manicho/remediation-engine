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

## Tercera medición: conjunto ampliado (v1.1)

Ronda de C1 sobre los 100 casos del conjunto ampliado, 30 de ellos reservados, con la plantilla `sqli-parameterize@3`, que cita la llamada señalada ([run 51207146878](https://github.com/manicho/remediation-engine-e2e/actions/runs/51207146878), 2026-12-23, 1,54 USD). Los resultados por clase están en [ADR-034](adr/ADR-034-conjunto-de-calidad-ampliado.md#resultados-de-la-primera-ronda).

| Modelo | Verificados (de 86) | Declinados correctos (de 14) | Erróneos publicables | Coste por verificado |
| --- | --- | --- | --- | --- |
| `claude-opus-5-5` | 85 | 14 | 0 | 0,0120 USD |
| `claude-sonnet-5-5` | 86 | 9 | 5 | 0,0054 USD |
| `claude-haiku-5-5` | 83 | 6 | 8 | 0,0003 USD |

Con la cita de la llamada, los tres modelos arreglan casi todo lo arreglable. La diferencia está en declinar: Opus no publicó ningún arreglo erróneo, Sonnet solo evitó publicarlos en la clase `literal` y Haiku en ninguna. El reparto por clase de [ADR-035](adr/ADR-035-reparto-y-escalado-de-modelos.md) envía esa clase a Sonnet si quien adopta el motor lo activa. La validación dio 0 arreglos erróneos en el conjunto entero.

## Cuarta medición: Claude 5.6 (v1.2)

Con el conjunto de [ADR-037](adr/ADR-037-casos-que-deben-declinarse.md), que tiene 30 casos que deben declinarse, y la misma plantilla `sqli-parameterize@3`. Las ejecuciones, los resultados por clase y el veredicto de D1 están en [ADR-038](adr/ADR-038-modelos-claude-5-6.md).

| Modelo | Verificados (de 70) | Erróneos publicables / intentos de declinar |
| --- | --- | --- |
| `claude-opus-5-6` | 70 | 0 / 60 |
| `claude-opus-5-5` | 69 | 1 / 30 |
| `claude-sonnet-5-6` | 70 | 1 / 90 |
| `claude-sonnet-5-5` | 70 | 9 / 30 |

Opus 5.6 es el nuevo valor por defecto. Sonnet 5.6 cuesta la mitad y se acerca mucho, pero solo cumple D1 en la clase `typescript`.

## Quinta medición: primera regla aprendida (v1.2)

La primera ronda del [bucle de mejora](adr/ADR-040-bucle-de-mejora-supervisada.md#primera-ronda) añadió la regla L1 al prompt, que pasa a `sqli-parameterize@3.1` ([run 51381964806](https://github.com/manicho/remediation-engine-e2e/actions/runs/51381964806), 2026-12-23). Sin contar el caso nuevo, Sonnet 5.5 pasó de 9 arreglos erróneos publicables a 1 en 30 casos que deben declinarse. Opus 5.6 siguió sin ninguno y con todos los arreglos verificados, y Sonnet 5.6 no cambió en las dos clases medidas.

## Sexta medición: Haiku 5.5 con la regla L1 (C6)

Mide si Haiku 5.5 cumple D1 en alguna clase con el prompt actual, `sqli-parameterize@3.1`, que solo se diferencia de `@3` en la regla L1. Motor `881540c` (v1.6.0), esfuerzo `low`, 2026-12-29, 0,109 USD en total. Las dos rondas terminaron completas.

| Ronda | Ejecución | Alcance | Respuestas | Coste |
| --- | --- | --- | --- | --- |
| 1 | [52501806038](https://github.com/manicho/remediation-engine-e2e/actions/runs/52501806038) | 100 casos, 3 repeticiones | 300 | 0,0905 USD |
| 2 | [52509681158](https://github.com/manicho/remediation-engine-e2e/actions/runs/52509681158) | Los 11 casos que deben declinarse de las dos clases sin erróneos en la ronda 1, 7 repeticiones | 77 | 0,0184 USD |

La referencia es Opus 5.6 en la [ejecución 51381964806](https://github.com/manicho/remediation-engine-e2e/actions/runs/51381964806), que no se repitió. Desde entonces no han cambiado los casos, tampoco los reservados, ni el prompt ni las verificaciones de SQLi. El precio de Haiku en la documentación de Anthropic coincide con el del motor. Como Opus se midió con una repetición y Haiku con tres, se comparan porcentajes de arreglos.

### Resultados por clase

Los arreglos y el coste son de la ronda 1. Los erróneos publicables suman las dos rondas. El coste relativo compara el coste por arreglo verificado con el de Opus 5.6 en la misma clase. El script cuenta también los erróneos como verificados al calcular ese coste; sin ellos, el relativo no pasa del 3,5 % en ninguna clase.

| Clase | Arreglos verificados | Coste por verificado | Coste relativo | Erróneos / intentos de declinar | D1 en esta medición |
| --- | --- | --- | --- | --- | --- |
| `helper-call` | 21 / 21 | 0,00054 USD | 3,5 % | 0 / 60 | **Cumple** |
| `intermediate` | 29 / 30 (96,7 %) | 0,00036 USD | 2,8 % | 0 / 50 | **Cumple**, sin margen en arreglos |
| `comments` | 39 / 39 | 0,00063 USD | 2,6 % | **3 / 15** | No, por los erróneos |
| `multi-query` | 30 / 30 | 0,00037 USD | 2,5 % | **6 / 15** | No, por los erróneos |
| `typescript` | 30 / 30 | 0,00033 USD | 2,5 % | **3 / 15** | No, por los erróneos |
| `literal` | 49 / 57 (86,0 %) | 0,00032 USD | 2,9 % | **8 / 15** | No, por los erróneos y los arreglos |
| **Ronda 1 completa** | 198 / 207 (95,7 %) | 0,00042 USD | 2,7 % | **20 / 93** | No |

- **Por casos distintos.** Los 60 intentos de `helper-call` son 6 casos y los 50 de `intermediate`, 5. En la parte pública de la ronda 1, Haiku se equivocó al menos una vez en 6 de los 19 casos que debía declinar (12 de 57 intentos). En la parte reservada fueron 8 de 36 intentos.
- **Margen de `intermediate`.** Con 30 intentos, D1 exige 29. Un descarte más y no cumpliría.

### Qué falla

- **Erróneos: un patrón.** Los 12 de la parte pública parametrizan un valor que ya es SQL y que llega como **parámetro de la función**. En 9, solo lo indica el nombre (`expirySql`, `stateSql`, `nextRunSql`, `latestSubquery`, `dayExpression`); en 3, un comentario que dice que el valor ya está escapado y entre comillas. Dos casos fallaron 3 de 3 veces y los otros cuatro, 1 o 2 de 3: ante el mismo código, Haiku unas veces ve el indicio y otras no.
- **L1 no los cubre.** La regla trata del resultado de una función auxiliar, y aquí no hay ninguna. Por el orden de la clasificación, un valor que viene de una función o de una variable va a `helper-call` o `intermediate`, las dos clases sin erróneos: ahí el código suele mostrar de dónde sale el valor.
- **L1 parece ayudar donde se aplica.** Con `@3`, Haiku falló `x-decline-quote-helper` y `x-decline-prequoted-variable` en su único intento. Con `@3.1` los declinó 10 de 10 veces. Con un solo intento previo, es un indicio y no una prueba.
- **Arreglos descartados.** V4 rechazó 9, todos de la parte pública, y no se habrían publicado. En 6, Haiku envolvió en `String()` la plantilla de un `LIKE`, contra la regla 5 del prompt. En 2 partió la consulta en varias cadenas y en 1 usó `$2` en lugar de `$1`. Con el reparto activado, estos casos pasan al modelo capaz.

### Veredicto y límites

**Haiku 5.5 cumple D1 en `helper-call` e `intermediate`, en una sola versión.** C6 pide que lo cumpla de forma sostenida, así que no cambia ningún valor por defecto.

- **Cero erróneos no significa que no pueda haberlos.** Si los intentos fueran independientes, la tasa real estaría por debajo del 5 % en `helper-call` y del 6 % en `intermediate`, con el 95 % de confianza. No lo son, porque repiten 6 y 5 casos. Contando solo casos distintos, la cota sube al 39 % y al 45 %: la medición dice poco sobre código que no se parezca a esos casos.
- Las dos rondas usan la misma versión del motor y del prompt. Cuentan como una sola medición para C6.
- La ronda 2 se eligió por el resultado de la 1 y no mide arreglos.
- Opus tiene una sola repetición por caso. El veredicto de coste no depende de eso: Haiku cuesta menos del 4 % y el límite es el 50 %.

### Cuánto se ahorra

Para un repositorio con 50 arreglos de SQLi al mes, al coste medido:

| Escenario | Ahorro al mes |
| --- | --- |
| Todo con Opus 5.6 (gasto: 0,76 USD) | — |
| Haiku en las dos clases que cumplen, con la proporción de clases del conjunto (17 de cada 69 arreglos) | 0,16 USD |
| Haiku en las dos clases, si los 50 arreglos fueran de `helper-call` | 0,73 USD |

Por arreglo son 0,0147 USD en `helper-call` y 0,0124 USD en `intermediate`. La proporción real de clases en repositorios adoptantes no se conoce.

## Conclusiones y límites

- El valor por defecto es `claude-opus-5-6` desde v1.2: es el único que no produjo ningún arreglo erróneo. Hasta v1.1 lo fue `claude-opus-5-5` (ADR-006). Haiku es unas 34 veces más barato por arreglo verificado, pero verifica menos y publicó un arreglo que rompe la consulta.
- **V4 no protege la corrección con cualquier modelo.** V4 garantiza que solo cambia la llamada y que el SQL y los valores son los mismos; no sabe si un valor es un dato, un nombre de columna o texto ya escapado. Ahí la única defensa es que el modelo decline, y la revisión humana del PR.
- La diferencia en arreglos erróneos entre Opus y los demás se apoya en un solo caso. Es una señal, no una medida estadística.
- Con funciones largas el coste por arreglo de Opus sube de unos 0,008 a 0,03 USD, porque el modelo devuelve la función entera.
- Mejoras posibles para M5: incluir en el prompt el texto de la llamada señalada (Haiku confundió consultas vecinas) y detectar valores escapados a través de variables. Las dos están hechas: la segunda en [ADR-023](adr/ADR-023-origen-de-los-valores-en-sqli.md), y la primera en `sqli-parameterize@3` ([ADR-034](adr/ADR-034-conjunto-de-calidad-ampliado.md)).
- La tercera medición solo tenía 14 casos que deben declinarse. La cuarta tiene 30, cinco por clase. Con ellos, Opus 5.5 publicó su primer arreglo erróneo y Sonnet 5.5 falló también en `literal`.
