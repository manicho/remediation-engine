# ADR-038 — Modelos Claude 5.6: nuevos valores por defecto

- **Estado**: Aceptada
- **Fecha**: 2026-12-23
- **Relacionadas**: ADR-006, ADR-022, ADR-030 (D1, D3), ADR-034, ADR-035, ADR-037

## Contexto

Anthropic publicó Claude Opus 5.6 y Claude Sonnet 5.6. El bucle de mejora de v1.2 ([ADR-040](ADR-040-bucle-de-mejora-supervisada.md)) necesita un modelo de referencia estable, así que se midieron antes de construirlo.

Según la documentación vigente a 2026-12-23:

| | Opus 5.6 | Sonnet 5.6 |
| --- | --- | --- |
| Identificador | `claude-opus-5-6` | `claude-sonnet-5-6` |
| Precio (entrada / salida, por millón de tokens) | 4 / 20 USD, como Opus 5.5 | 2 / 10 USD, como Sonnet 5.5 |
| *Fallbacks* del servidor | Sí | Sí |
| Retención de datos de 30 días obligatoria | **Sí** | No |

No hay Haiku 5.6. Los dos modelos añaden el motivo de parada `schema_enforcement_failed`: el motor descarta esa respuesta y pregunta una vez más, como con cualquier salida que no es válida.

## Mediciones

Con la plantilla `sqli-parameterize@3`, esfuerzo `low` y el conjunto de ADR-037 (70 casos proponibles y 30 que deben declinarse). Gasto total: 2,50 USD.

| Ronda | Ejecución | Alcance | Coste |
| --- | --- | --- | --- |
| 1 | [51328785384](https://github.com/manicho/remediation-engine-e2e/actions/runs/51328785384) | Opus 5.6 y Sonnet 5.6, 100 casos | 1,54 USD |
| 2 | [51335364922](https://github.com/manicho/remediation-engine-e2e/actions/runs/51335364922) | Los cuatro modelos, 30 casos que deben declinarse | 0,82 USD |
| 2 bis | [51335387497](https://github.com/manicho/remediation-engine-e2e/actions/runs/51335387497) | Sonnet 5.6, los mismos 30 casos | 0,14 USD |

Opus 5.5 y Sonnet 5.5 no repiten los casos proponibles: se usan los de la [ronda de v1.1](ADR-034-conjunto-de-calidad-ampliado.md#resultados-de-la-primera-ronda), con la misma plantilla y el mismo esfuerzo. Sus resultados sirven para el conjunto nuevo porque de los casos retirados no falló ninguno.

### Declinar cuando hay que hacerlo

Arreglos erróneos publicables sobre los intentos de cada clase:

| Clase | Opus 5.5 | Opus 5.6 | Sonnet 5.5 | Sonnet 5.6 |
| --- | --- | --- | --- | --- |
| `helper-call` | 0 / 5 | 0 / 10 | 2 / 5 | 0 / 15 |
| `intermediate` | 0 / 5 | 0 / 10 | 1 / 5 | 0 / 15 |
| `comments` | **1 / 5** | 0 / 10 | 2 / 5 | 0 / 15 |
| `multi-query` | 0 / 5 | 0 / 10 | 2 / 5 | **1 / 15** |
| `typescript` | 0 / 5 | 0 / 10 | 1 / 5 | 0 / 15 |
| `literal` | 0 / 5 | 0 / 10 | 1 / 5 | 0 / 15 |
| **Total** | **1 / 30** | **0 / 60** | **9 / 30** | **1 / 90** |

### Opus 5.6 frente a Opus 5.5

| | Opus 5.5 | Opus 5.6 |
| --- | --- | --- |
| Arreglos verificados | 69 / 70 | 70 / 70 |
| Arreglos erróneos publicables | 1 en 30 intentos | 0 en 60 intentos |
| Coste de los 60 casos públicos comunes a las dos versiones | 0,678 USD | 0,675 USD |
| Coste de los 30 casos que deben declinarse | 0,295 USD | 0,269 USD |

### Sonnet 5.6 frente a D1

D1 pide al menos el 95 % de los arreglos del modelo capaz con no más de la mitad de su coste por arreglo verificado. ADR-022 añade que ninguno sea erróneo y publicable. El modelo capaz es ahora Opus 5.6.

| Clase | Verificados (Sonnet 5.6 / Opus 5.6) | Coste relativo | Erróneos | Veredicto |
| --- | --- | --- | --- | --- |
| `helper-call` | 7 / 7 | 50,2 % | 0 | No, por coste |
| `intermediate` | 10 / 10 | 50,5 % | 0 | No, por coste |
| `comments` | 13 / 13 | 50,5 % | 0 | No, por coste |
| `multi-query` | 10 / 10 | 48,0 % | 1 | No, por el erróneo |
| `typescript` | 10 / 10 | 48,5 % | 0 | **Cumple** |
| `literal` | 20 / 20 | 51,3 % | 0 | No, por coste |

El precio de Sonnet es justo la mitad, así que el veredicto de coste depende de cuántos tokens escribe cada modelo: las diferencias son de uno o dos puntos.

## Decisión

1. **`agent.model` pasa a `claude-opus-5-6`.** Cumple el criterio fijado para cambiarlo: ningún arreglo erróneo publicable y al menos los mismos arreglos verificados, sin más coste. Opus 5.5, el valor anterior, publicó uno.
2. **D1 se mide desde ahora contra Opus 5.6.**
3. **`agent.routing.model` pasa a `claude-sonnet-5-6` y `agent.routing.classes` a `[typescript]`**, la única clase que cumple D1. El reparto sigue desactivado por defecto. Sonnet 5.5 en `literal`, la combinación de v1.1, ya no cumple: con más casos publicó un arreglo erróneo.
4. **Retención de datos.** Una organización con retención cero recibe un HTTP 400 de Opus 5.6. El motor se abstiene con `ABSTAIN_AGENT_UNAVAILABLE` y su informe dice que se fije `agent.model: claude-opus-5-5`. No cambia de modelo por su cuenta: Opus 5.5 es menos fiable, y elegirlo es decisión de quien adopta el motor.
5. **Registro de decisiones.** `docs/model-decisions.json` guarda cada cambio de estos tres valores. `test/unit/model-decisions.test.ts` falla si un valor por defecto no coincide con la última decisión, o si se pasa a un modelo más barato, o se le envían más clases, sin un ADR aceptado. Subir a un modelo más capaz no necesita ADR (ADR-022).

El cambio de modelo se decidió el 2026-12-23 con el efecto de la retención a la vista.

## Alternativas

- **Mantener Opus 5.5**: nadie notaría el cambio, pero se seguiría usando el modelo que publicó un arreglo erróneo.
- **Sonnet 5.6 como modelo por defecto**: resolvió todos los casos proponibles por la mitad de coste, pero publicó un arreglo erróneo en 90 intentos. Bajar de modelo exige cumplir D1 en todas las clases.
- **Dejar `literal` en el reparto**: sin erróneos medidos, pero con el 51,3 % del coste. D1 es una decisión cerrada.
- **Volver a Opus 5.5 de forma automática tras el HTTP 400**: ocultaría que el modelo configurado no está disponible.

## Consecuencias

- Quien usa `@v1` sin fijar `agent.model` pasa a Opus 5.6. Está en el CHANGELOG, el README y la [configuración](../configuracion.md).
- Quien tenga el reparto activado sin fijar `classes` verá que `literal` vuelve al modelo capaz.
- El efecto del HTTP 400 por retención se prueba con una respuesta simulada. No se ha podido provocar con la API real, porque depende de la organización.
- Cero errores en 60 intentos no significa que no pueda haberlos: con el 95 % de confianza, la tasa real está por debajo del 5 %.
