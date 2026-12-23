# ADR-035 — Reparto de modelos por clase de caso, escalado y resiliencia

- **Estado**: Aceptada. Los valores por defecto de `model` y `classes` cambian en [ADR-038](ADR-038-modelos-claude-5-6.md)
- **Fecha**: 2026-12-23
- **Relacionadas**: ADR-019, ADR-022 (criterio de v1.1), ADR-024, ADR-030 (D1, D3), ADR-034; puntos C2 y C3 del [plan posterior a v1.0.0](../plan-post-v1.md)

## Contexto

La primera ronda del conjunto ampliado ([ADR-034](ADR-034-conjunto-de-calidad-ampliado.md#resultados-de-la-primera-ronda)) mostró que un modelo más barato cumple D1 en una clase: Sonnet 5.5 en `literal`. En las demás, Sonnet y Haiku publican arreglos erróneos en casos que deben declinarse, y ninguna comprobación los detecta. C2 pide repartir por clase sin cambiar el comportamiento por defecto. C3 pide escalar al modelo capaz cuando falla el barato, pasar al siguiente modelo cuando uno no responde, y contar los reintentos en los límites.

## Decisión

### Configuración (C2)

`agent.routing` en `.github/remediation-engine.yml`, leído de la rama base como el resto:

| Clave | Por defecto | Efecto |
| --- | --- | --- |
| `enabled` | `false` | Sin activarlo, todo va a `agent.model`, como en v1.0. |
| `model` | `claude-sonnet-5-5` | Modelo que se pregunta primero. |
| `classes` | `[literal]` | Clases que van primero a `model`. Por defecto, la única clase medida que cumple D1. |

La clase la calcula `analyze` antes de llamar a ningún modelo, con las reglas de ADR-034, y viaja en el artefacto de análisis. La cadena de modelos de un hallazgo solo sube: `[routing.model, agent.model]` si su clase está en la lista, y `[agent.model]` en otro caso.

### Precomprobación y escalado (C3)

El job `propose` no tiene checkout del PR, pero la región de la función viaja en el artefacto. Sobre ella aplica V2 (solo cambia la llamada), V3 (sintaxis) y V4 (parametrización) a la respuesta del modelo barato, con las mismas funciones que `verify-static`. Si la región no se puede analizar sola, la envuelve como método de clase o como propiedad de objeto. Si aun así no puede, no juzga y decide la verificación.

| Respuesta del modelo barato | Siguiente paso |
| --- | --- |
| Propuesta que pasa la precomprobación | Se queda. |
| Propuesta que no la pasa | Se pregunta una vez a `agent.model` (`precheck-failed`). |
| No disponible: red, 404, 429 o 5xx tras los reintentos del SDK | Se pregunta a `agent.model` (`unavailable`). |
| Rechazo (`stop_reason: refusal`) | Se pregunta a `agent.model` (`refused`). |
| Salida inválida tras su reintento | Se pregunta a `agent.model` (`invalid-output`). |
| Declina | **Se queda**: el motor se abstiene con `ABSTAIN_AGENT_DECLINED`. |
| Clave rechazada (401 o 403) | Se detiene la cadena y no se envía ningún otro hallazgo. Todos se abstienen con `ABSTAIN_AGENT_UNAVAILABLE`. |

La respuesta del último modelo de la cadena es la que vale, sea cual sea. Si `agent.model` propone algo que no pasa la precomprobación, no se le vuelve a preguntar: la verificación lo descarta y queda registrado, como en v1.0.

Los declives no escalan por los datos de la ronda de validación. Las tres escalaciones de esa ronda fueron declives correctos de Sonnet que Opus repitió, y subieron el coste de la clase `literal` al 58 % del de Opus sin ganar ningún arreglo. Abstenerse es la respuesta segura, y el plan pide escalar ante descartes, modelos no disponibles y rechazos, no ante declives.

### Límites

- **Peticiones por PR.** Como máximo `2 × codeRemediation.sqli.maxPerPullRequest`, es decir 10. Cuentan las peticiones HTTP que envía el motor, también el reintento por salida inválida y el escalado. No cuentan los reintentos internos del SDK ante errores de red, 429 y 5xx, que no se facturan si no hubo respuesta. Un modelo solo se pregunta si quedan al menos 2 peticiones para él. Si no quedan, vale la respuesta anterior. Un hallazgo sin ninguna petición disponible se abstiene con `ABSTAIN_AGENT_CAP_REACHED`.
- **Coste.** Con el valor por defecto, cada hallazgo usa como mucho 2 peticiones, así que el límite no cambia nada. Con el reparto, la cota del peor caso de §25.2 sigue siendo de unos 1,8 USD: diez peticiones como máximo, y las del modelo barato cuestan menos.
- **Arreglos por PR.** Siguen siendo como máximo 5 hallazgos enviados al modelo. Un escalado no añade hallazgos.

### Registro

- **`proposals.json`**: cada resultado lleva `caseClass`, `requests`, `attempts` (modelos preguntados) y `escalations`, la lista de modelos que se pasaron por alto con su motivo.
- **Registro de ejecución**: el arreglo (`agent`) y la decisión de abstención guardan la clase y los escalados, y `model` sigue siendo el que produjo la respuesta.
- **Informe**: muestra la clase y, si hubo escalado, qué modelo falló y por qué.
- **Trailer `Remediation-Model`**: nombra el modelo de cada commit.

El prompt (`sqli-parameterize@3`, ADR-034) ya incluye el texto de la llamada señalada.

## Validación

| Ronda | Ejecución | Resultado | Coste |
| --- | --- | --- | --- |
| Reparto `literal` → Sonnet, el resto a Opus; declives con escalado | [51213864005](https://github.com/manicho/remediation-engine-e2e/actions/runs/51213864005) | 86/86 verificados, 14/14 declinados correctos, **0 erróneos publicables** (parte reservada: 24/24, 6/6, 0). Tres escalaciones, todas declives. | 0,91 USD |
| Clase `literal` con la decisión final (declives sin escalado), dos repeticiones | [51215479078](https://github.com/manicho/remediation-engine-e2e/actions/runs/51215479078) | 64/64 verificados, 6/6 declinados correctos, **0 erróneos publicables**, 0 escalaciones. Coste por arreglo verificado: 0,0045 USD, el 48 % de Opus. | 0,29 USD |

En las demás clases la cadena es solo Opus, que dio 0 erróneos en las dos rondas en las que actuó. Se cumple el criterio de v1.1 de ADR-022: ningún arreglo erróneo publicable en el conjunto ampliado, incluida la parte reservada. Con los declives sin escalado, la clase `literal` cumple D1 con la cadena completa.

Además de las pruebas unitarias de cada transición (`test/unit/routing.test.ts`) y de la precomprobación sobre los 100 casos, que acepta cada respuesta de referencia y rechaza cada función sin arreglar, hay tres escenarios E2E nuevos, en la lista por defecto:

- **S29**: con el reparto activado, el caso `literal` lo arregla Sonnet y el `intermediate` lo arregla Opus.
- **S30**: el modelo barato configurado no existe (404) y el arreglo lo hace Opus, con el escalado en el registro y en el informe.
- **S17b**: reutiliza S17 con el reparto activado. Con la clave rechazada, ningún otro modelo ni hallazgo recibe peticiones y no se gasta nada.

## Alternativas

- **Escalar también los declives**: se probó en la ronda de validación. Cuesta más y no gana arreglos en el conjunto.
- **Reparto activado por defecto**: cambiaría el modelo de quien ya usa el motor. El plan exige que lo active quien lo adopta.
- **Escalar tras `verify-static`**: haría falta otro job con la API key después del que ejecuta Opengrep, o dar la clave a un job que lee el PR. La precomprobación cubre las causas de descarte que dependen de la respuesta del modelo (V2–V4). V1 aplica la llamada sustituida y casi no falla sola, y V6 y V7 dependen de Opengrep sobre una llamada ya parametrizada.
- **Haiku como modelo barato**: no cumple D1 en ninguna clase.

## Consecuencias

- Quien active el reparto paga menos en la clase `literal`. En el conjunto ampliado, el coste total por arreglo verificado baja de 0,0120 a unos 0,0102 USD, porque las demás clases siguen en Opus.
- Un descarte de V1, V6 o V7 de una propuesta del modelo barato no se escala. Se registra como cualquier descarte.
- Las clases con pocos casos que deben declinarse dan una señal, no una medida. Ampliar `routing.classes` más allá de `literal` es decisión de quien adopta el motor, con estos datos a la vista.
- El esquema de configuración admite cualquier ID de modelo. Uno que no existe se trata como no disponible y escala, como prueba S30.
