# ADR-022 — Mejora supervisada y reparto de modelos para llegar a Haiku

- **Estado**: Aceptada el 2026-12-22, con los valores de D1–D4 de [ADR-030](ADR-030-decisiones-previas-al-plan-post-v1.md). La fase M5 está implementada ([ADR-024](ADR-024-registro-de-abstenciones-y-desenlaces.md)); `v1.1` y `v1.2` se implementan según el bloque C del [plan posterior a v1.0.0](../plan-post-v1.md)
- **Fecha**: 2026-12-19
- **Relacionadas**: ADR-005, ADR-006, ADR-007, ADR-009, ADR-019, ADR-021, ADR-030

## Contexto

El modelo por defecto es `claude-opus-5-5`. En la [comparativa](../comparativa-modelos-sqli.md), Haiku 5.5 cuesta unas 34 veces menos por arreglo verificado y Sonnet 5.5 menos de la mitad, pero ambos publicaron arreglos que rompen la consulta en un caso difícil.

El objetivo es poder usar modelos más baratos, con Haiku como meta, mediante un sistema que aprenda de sus errores y sea resiliente. El modelo no aprende con el uso: lo que puede mejorar es el sistema que lo rodea (reglas, comprobaciones, prompt y casos de prueba).

## Propuesta

### Señales

| Señal | Hoy |
|---|---|
| Arreglo descartado, con modelo y versión de prompt | Ya está en `remediation-run.json` |
| El modelo declina | Se registra la abstención y el modelo (ADR-024) |
| PR de arreglo fusionado o cerrado sin fusionar | Se registra en `remediation-outcome.json` (ADR-024) |
| Arreglo revertido o test que falla después | No se registra |

### Reparto y escalado

- Reglas deterministas clasifican cada caso **antes** de preguntar. Los simples van a Haiku; los que tienen variables intermedias o formas no reconocidas, a Opus.
- Si la verificación descarta una propuesta de Haiku, se reintenta una vez con Opus.
- Si un modelo no está disponible o rechaza, se pasa al siguiente; si no queda ninguno, el motor se abstiene.
- El escalado no detecta un arreglo erróneo que supera las comprobaciones; por eso el reparto es necesario.
- El límite de coste por PR se aplica también a los reintentos.

### Bucle de mejora

1. Un fallo se convierte en un caso de prueba reescrito, sin código ni nombres de terceros.
2. Un agente propone un cambio de regla o de prompt.
3. Se mide contra el conjunto de calidad, incluida una parte reservada que ese agente no ve.
4. Si mejora sin empeorar nada, abre un PR. Una persona lo aprueba.

### Límites

- El bucle **no** puede relajar verificadores ni abstenciones, modificar los casos reservados, fusionar ni cambiar sus propios límites.
- Volver a un modelo más capaz puede ser automático; bajar a uno más barato requiere una decisión registrada.
- Sin servidor propio (ADR-009): las señales salen de los repositorios del proyecto. Las de otros usuarios exigirían que decidan compartirlas.

## Fases

| Cuándo | Alcance | Criterio para darla por hecha |
|---|---|---|
| M5 | Registrar el modelo cuando declina y el desenlace del PR de arreglo | Ambos aparecen en los registros de un E2E |
| `v1.1` | Reparto y escalado | En el conjunto ampliado: ningún arreglo erróneo publicable, casi tantos arreglos como Opus solo y coste claramente menor |
| `v1.2` | Bucle de mejora | Dado un fallo conocido, genera el caso y abre un PR que lo corrige sin empeorar los demás |
| Según los datos | Haiku por defecto en las clases de caso que lo superen | Criterio de `v1.1`, sostenido, y un ADR que lo registre |

La fase de M5 se confirmó al empezar ese hito.

## Decisiones previas a la implementación

Lo que quedaba por decidir se decidió el 2026-12-21 en [ADR-030](ADR-030-decisiones-previas-al-plan-post-v1.md):

- **«Casi tantos arreglos» y «claramente menor» (D1).** Un modelo más barato es aceptable si consigue al menos el 95 % de los arreglos verificados de Opus con no más de la mitad de su coste por arreglo verificado.
- **Conjunto ampliado (D2).** 100 casos, 30 de ellos reservados. Hoy son 39, todos escritos para el proyecto.
- **Presupuesto (D3).** 2 USD por ronda de medición y 5 USD por versión. La ronda de casos difíciles costó unos 1,40 USD.
- **Parte reservada (D4).** En un repositorio privado aparte, que solo lee el workflow de medición.

## Alternativas

- **Cambiar ya a Sonnet o Haiku**: descartada por los arreglos erróneos medidos.
- **Solo escalado, sin reparto**: no cubre los errores que superan la verificación.
- **Autoevolución sin aprobación humana**: un sistema que se optimiza contra sus propias pruebas puede acabar debilitándolas.
- **Ajuste fino del modelo**: fuera del alcance del proyecto.
