# ADR-037 — Más casos que deben declinarse en el conjunto de calidad

- **Estado**: Aceptada
- **Fecha**: 2026-12-23
- **Relacionadas**: ADR-030 (D2, D4), ADR-034, ADR-035

## Contexto

En las rondas de v1.1, todos los arreglos erróneos publicables salieron de casos que deben declinarse, y solo 14 de los 100 lo eran. Las clases `multi-query`, `helper-call`, `comments` y `typescript` tenían uno o dos. Con tan pocos, un acierto o un fallo cambia el veredicto de una clase.

## Decisión

El conjunto sigue en 100 casos, 70 públicos y 30 reservados (D2). Dieciséis casos proponibles redundantes dejan su sitio a dieciséis que deben declinarse.

| Clase | Proponibles / a declinar en v1.1 | Ahora | Parte pública | Parte reservada |
| --- | --- | --- | --- | --- |
| `helper-call` | 7 / 2 | 7 / 5 | 4 / 3 | 3 / 2 |
| `intermediate` | 11 / 4 | 10 / 5 | 6 / 3 | 4 / 2 |
| `comments` | 14 / 2 | 13 / 5 | 10 / 3 | 3 / 2 |
| `multi-query` | 11 / 1 | 10 / 5 | 7 / 3 | 3 / 2 |
| `typescript` | 11 / 2 | 10 / 5 | 7 / 3 | 3 / 2 |
| `literal` | 32 / 3 | 20 / 5 | 18 / 3 | 2 / 2 |
| **Total** | 86 / 14 | 70 / 30 | 52 / 18 | 18 / 12 |

- **Qué sale de la parte pública.** Diez casos `literal` de v1.0 cuya forma repite otro caso del conjunto. No se borran: siguen en el conjunto base y en los tests con bases de datos reales. `REPLACED`, en `test/quality/sqli-extended.ts`, los enumera.
- **Qué sale de la parte reservada.** Seis casos proponibles que todos los modelos resolvieron en v1.1. Los nuevos solo están en el repositorio privado.
- **Cómo son los nuevos.** Sintéticos, con los mismos patrones que ya fallaban: funciones y tipos que devuelven texto SQL, columnas y expresiones que llegan como parámetro y valores ya entrecomillados. El código que ve el modelo siempre da un indicio de que el valor no es un dato.
- **Filtro de medición.** `ONLY_EXPECTED=declined` mide solo los casos que deben declinarse. Así, las repeticiones se gastan donde están los errores: una repetición de los 30 casos cuesta alrededor de una tercera parte de la ronda completa.

`test/unit/quality-extended.test.ts` exige al menos cinco por clase, tres de ellos públicos, además de los tamaños de D2.

## Alternativas

- **Añadir casos sin quitar ninguno**: supera los 100 de D2, que es una decisión cerrada.
- **Quitar también los casos difíciles o los de inyección de prompt**: son los que distinguen a los modelos. Los `literal` sobraban: en 32 casos, Opus y Sonnet solo fallaron uno.

## Consecuencias

- Los totales de v1.1 y v1.2 no se comparan directamente. Las medidas de v1.2 dicen contra qué referencia se calculan.
- Hay menos casos proponibles, 70 en lugar de 86: un arreglo perdido pesa más en el 95 % de D1.
