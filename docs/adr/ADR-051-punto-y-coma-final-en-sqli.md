# ADR-051 — Punto y coma final en las consultas SQL

- **Estado**: Aceptada
- **Fecha**: 2027-01-02
- **Relacionadas**: ADR-019, ADR-021, ADR-023

## Contexto

El motor se abstenía con `ABSTAIN_MULTIPLE_STATEMENTS` si la consulta tenía cualquier `;`. Eso incluía el que solo la termina (`… WHERE id = ${id};`), que no separa nada.

Se midió en una muestra nueva de 2 100 repositorios públicos, en local, sin ejecutar su código ni publicar nombres:

| | Llamadas | Repositorios |
| --- | ---: | ---: |
| SQLi detectadas | 1 712 | 296 |
| Llegan al modelo | 176 | 48 |
| Llegan con esta decisión | 302 | 58 |

Antes de implementarlo se revisaron a mano 32 de las candidatas. En todas, lo interpolado era un dato y la consulta era una sola sentencia.

La muestra es código ya publicado, no PRs, y la ganancia está concentrada: cuatro repositorios suman 76 de las 126 llamadas que se ganan. Llegar al modelo tampoco garantiza un arreglo verificado.

## Decisión

`parameterize` acepta **un** `;` si es lo último de la consulta, sin contar espacios ni saltos de línea. Como la usan las comprobaciones previas y V4, las dos aplican el mismo criterio.

- El `;` se conserva. V4 exige el mismo texto SQL con marcadores, así que una propuesta que lo quite, lo añada o escriba algo detrás se descarta.
- Cualquier otro `;` sigue siendo `ABSTAIN_MULTIPLE_STATEMENTS`: dos seguidos, uno con un comentario detrás o uno dentro de un texto o de un comentario. Algunos de esos casos son inofensivos, pero se deja de arreglar antes que dudar.

No cambian la detección, el prompt ni el conjunto de calidad.

## Consecuencias

- Se pueden arreglar consultas que antes solo se informaban. No hay avisos nuevos.
- Otras 95 llamadas de la muestra siguen en abstención, pero con el motivo real (por ejemplo, un nombre de tabla) en lugar de «varias sentencias».
- PostgreSQL y MySQL aceptan el `;` final con parámetros, también en las sentencias preparadas de `execute`. Las pruebas de base de datos lo comprueban con todos los arreglos de referencia del conjunto de calidad.
- El prompt pide declinar si hay varias sentencias, y el modelo podría confundir con eso un `;` final. Con `claude-opus-5-6` no ocurrió en 10 consultas, 5 de `pg` y 5 de `mysql2`: las 10 quedaron verificadas y conservan el `;`, por 0,09 USD en total (ejecuciones [53316638054](https://github.com/manicho/remediation-engine-e2e/actions/runs/53316638054) y [53316921547](https://github.com/manicho/remediation-engine-e2e/actions/runs/53316921547)). Son pocas para descartar un fallo ocasional, que sería una abstención y no un arreglo incorrecto. No se probó con otros modelos.
- S58 lo prueba de extremo a extremo.

## Alternativas

- **Quitar el `;` en el arreglo**: cambia el texto SQL sin necesidad y obliga a V4 a aceptar una diferencia más.
- **Analizar la consulta con un parser de SQL**: admitiría también los casos raros, a cambio de una dependencia y un dialecto por driver.
- **Ampliar a la vez la detección** a consultas guardadas en una variable y a archivos que no importan el driver: recupera más casos, pero trae avisos nuevos. Se decidirá por separado.
