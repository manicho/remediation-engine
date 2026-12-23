# ADR-036 — Señal de arreglo revertido: se aplaza

- **Estado**: Sustituida por [ADR-043](ADR-043-senal-de-arreglo-revertido.md), que implementa la señal en v1.3.0
- **Fecha**: 2026-12-23
- **Relacionadas**: ADR-022, ADR-024; punto C4 del [plan posterior a v1.0.0](../plan-post-v1.md)

## Contexto

ADR-024 registra en `remediation-outcome.json` si el PR de arreglo se fusionó o se cerró, pero no si un commit posterior del PR original revierte un arreglo fusionado. C4 propone anotarlo y lo deja como opcional. La decisión depende de cuántos PRs de arreglo se fusionan en la práctica.

## Datos disponibles

- El motor no envía telemetría y la App solo está instalada en el repositorio de aceptación y en el privado de casos reservados. No hay desenlaces de adoptantes reales.
- En el repositorio de aceptación, los únicos PRs de arreglo fusionados son los del escenario S16, que fusiona el driver. No dicen nada sobre lo que haría una persona.
- Ninguna medición de v1.1 encontró un arreglo erróneo publicable con la configuración por defecto ni con el reparto validado ([ADR-035](ADR-035-reparto-y-escalado-de-modelos.md)). Esos son los arreglos que un adoptante revertiría.

## Decisión

C4 **no se implementa en v1.1**. Se reconsiderará en v1.2, con C5, si se cumplen las dos condiciones:

1. Hay desenlaces de al menos un repositorio adoptante con PRs de arreglo fusionados. La fuente pueden ser los artefactos `remediation-outcome.json` que comparta su propietario.
2. El bucle de mejora necesita ese caso como fuente de fallos, además de los descartes y los PRs cerrados sin fusionar que ya se registran.

## Alternativas

- **Implementarlo ahora**: `cleanup` tendría que leer los commits del PR original posteriores a la fusión y decidir si deshacen el arreglo. Por ejemplo, si la llamada vuelve a interpolar los valores. Sería código sin datos con que probarlo más allá de escenarios sintéticos, y un falso positivo enseñaría al bucle de C5 algo erróneo.

## Consecuencias

- `remediation-outcome.json` no cambia en v1.1. La limitación de ADR-024 sigue vigente: `merged` dice que una persona aceptó el arreglo, no que sea correcto.
- El bucle de C5 empezará con los descartes y los PRs cerrados sin fusionar como fuentes de fallos.
