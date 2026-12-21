# ADR-030 — Decisiones previas al plan posterior a v1.0.0

- **Estado**: Aceptada
- **Fecha**: 2026-12-21
- **Relacionadas**: ADR-022, [plan posterior a v1.0.0](../plan-post-v1.md)

## Contexto

El [plan posterior a v1.0.0](../plan-post-v1.md) dejaba cinco decisiones abiertas. Las tres primeras ya figuraban como pendientes en [ADR-022](ADR-022-mejora-supervisada-y-reparto-de-modelos.md). El 2026-12-21 se aceptaron los valores propuestos en el plan, sin cambios.

## Decisión

| Id | Decisión | Valor |
|---|---|---|
| D1 | Umbrales de v1.1: «casi tantos arreglos como Opus» y «coste claramente menor» | Al menos el 95 % de los arreglos verificados de Opus, y como máximo la mitad de su coste por arreglo verificado |
| D2 | Tamaño del conjunto de calidad ampliado y de su parte reservada | 100 casos, de los que 30 quedan reservados |
| D3 | Presupuesto de API | 2 USD por ronda de medición; 5 USD por versión |
| D4 | Dónde se guarda la parte reservada | En un repositorio privado aparte, que solo lee el workflow de medición |
| D5 | Subida máxima de las abstenciones por secreto con el detector propio (A1) | 2 puntos sobre la muestra local de código de terceros |

## Consecuencias

- D1, D2 y D4 resuelven las preguntas abiertas de ADR-022. ADR-022 pasará a «Aceptada» al empezar v1.1, como prevé el plan.
- D3 limita el gasto de v1.0.1 a 5 USD. Las llamadas reales siguen haciéndose solo en el repositorio de aceptación.
- D5 es el criterio de aceptación de A1 en v1.0.1.
- Cambiar cualquiera de estos valores exige un ADR nuevo.
