# ADR-039 — Un descarte de V1, V6 o V7 no escala

- **Estado**: Aceptada
- **Fecha**: 2026-12-23
- **Relacionadas**: ADR-017, ADR-018, ADR-023, ADR-035

## Contexto

Con el reparto activado, el job `propose` comprueba V2, V3 y V4 sobre la respuesta del modelo barato y, si fallan, pregunta al capaz (ADR-035). V1, V6 y V7 se comprueban después, en `verify-static`. Un descarte ahí no se reintenta. Había que decidir con datos si merece la pena.

## Datos

| Rondas | Propuestas | Descartes | De V1, V6 o V7 |
| --- | --- | --- | --- |
| v1.1: 51207146878, 51213864005 y 51215479078 | 421 | 4 | 0 |
| v1.2: 51328785384, 51335364922 y 51335387497 | 151 | 0 | 0 |
| **Total** | **572** | **4** | **0** |

Los cuatro descartes, uno de Opus 5.5 y tres de Haiku 5.5, son de V4, que la precomprobación ya cubre.

No es casualidad. Cuando una propuesta pasa la precomprobación:

- **V1** aplica un parche que genera el propio motor a partir del archivo que analizó. Solo falla si la propuesta no cambia nada, y eso ya lo rechaza V4.
- **V6** busca la inyección en la llamada arreglada. V4 exige que la consulta sea un literal, y el análisis de origen de ADR-023 descarta las consultas de texto fijo.
- **V7** busca problemas nuevos. V2 garantiza que solo cambia la llamada, y V4, que sus valores son los que ya estaban.

## Decisión

**No se implementa.** Un descarte de V1, V6 o V7 es definitivo, venga del modelo que venga, y se registra como cualquier otro.

`test/integration/sqli.test.ts` lo demuestra con respuestas grabadas: con el reparto activado, el modelo barato da una propuesta que pasa la precomprobación, y se añade un resultado al análisis del archivo arreglado para forzar el fallo de V6 o de V7. La propuesta se descarta, se hace una sola petición y el modelo capaz no se consulta.

## Alternativas

- **Un segundo ciclo `propose` y `verify-static` para los descartes.** El job con la API key no puede ejecutar código del PR ni leer un artefacto sin fijar, así que harían falta dos jobs más y dos artefactos fijados con SHA-256. GitHub cobra cada job por minutos completos: dos minutos más, 0,012 USD en un repositorio privado, más que los 0,008 USD de un arreglo normal. Y consumiría peticiones del límite por PR.
- **Ejecutar Opengrep en `propose`.** Llevaría una herramienta externa y el archivo del PR al job que tiene la API key.

## Consecuencias

- El límite de [limitaciones](../limitaciones.md) sigue vigente, ahora con datos.
- Se reconsiderará si aparece un descarte real de V1, V6 o V7. El registro de ejecución guarda la verificación que falló en cada descarte.
