# ADR-021 — Límites hallados al probar con código de terceros

- **Estado**: Aceptada
- **Fecha**: 2026-12-19
- **Relacionadas**: ADR-007, ADR-019

## Contexto

Antes de M5 se ejecutaron la detección y las comprobaciones previas, sin modelo y sin ejecutar su código, sobre una muestra de 120 repositorios públicos con uso de `pg` o `mysql2`. No se publican sus nombres ni su código. Aparecieron dos clases de arreglo que V4 daba por buenos y que habrían roto la consulta:

1. Sentencias que no admiten parámetros (`SET statement_timeout = …`, `SHOW TABLES LIKE …`). PostgreSQL responde `syntax error at or near "$1"`.
2. Valores ya convertidos en texto SQL (`x.replace(/'/g, "''")`, `format('%L', x)`, `db.escape(x)`): enlazarlos los escapa dos veces.

## Decisión

Las comprobaciones previas y V4 abstienen (`ABSTAIN_PATTERN_NOT_SUPPORTED`) cuando:

- la consulta no empieza por `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE` o `WITH`;
- alguna expresión interpolada llama a `escape`, `escapeId`, `escapeString`, `escapeLiteral`, `escapeIdentifier`, a `format` con `%L`, `%I` o `%s`, o a `replace`/`replaceAll` con comillas.

## Resultado en la muestra

| | Antes | Después |
|---|---|---|
| Hallazgos de SQLi | 1 622 (41 repositorios) | 1 622 |
| Candidatos al modelo | 53 (13 repositorios) | 29 (9 repositorios) |

Las abstenciones restantes son sobre todo identificadores (904) y consultas construidas dinámicamente. Un solo repositorio aporta 801 hallazgos.

## Consecuencias y límites

> Los dos límites siguientes se abordan en [ADR-023](ADR-023-origen-de-los-valores-en-sqli.md).

- Un valor escapado antes, en una variable intermedia o con una función propia, no se detecta: depende de que el modelo decline.
- La regla de detección marca cualquier interpolación, incluidas constantes. En código real buena parte de los hallazgos no son explotables; refinarla queda para M5.
