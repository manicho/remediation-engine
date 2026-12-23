# ADR-024 — Registro del modelo que declina, del desenlace del arreglo y de los errores del proveedor

- **Estado**: Aceptada
- **Fecha**: 2026-12-19
- **Relacionadas**: ADR-006, ADR-008, ADR-009, ADR-019, ADR-022

## Contexto

La fase M5 de [ADR-022](ADR-022-mejora-supervisada-y-reparto-de-modelos.md) pide dos señales que se perdían: qué modelo declinó y si el PR de arreglo se fusionó o se cerró. Además, el tratamiento de los errores del proveedor solo se había probado con respuestas grabadas.

El reparto de modelos, el escalado y el bucle de mejora siguen fuera del MVP.

## Decisión

### Modelo que no da un arreglo

Toda abstención posterior a una petición (declinada, rechazada, respuesta no válida o proveedor no disponible) guarda `agent.model` y `agent.promptTemplateVersion` en `remediation-run.json`. El modelo también aparece en el informe.

### Desenlace del PR de arreglo

- Los commits de SQLi llevan los trailers `Remediation-Model` y `Remediation-Prompt`.
- El job `cleanup` escribe `remediation-outcome.json` (esquema `remediation-outcome.v1`) como artefacto de su ejecución. Contiene los dos PRs, `merged` o `closed`, qué lo terminó, los arreglos con su modelo y cuántos commits ajenos había.
- Se registra en dos momentos: al cerrarse o fusionarse el propio PR de arreglo, y cuando el motor lo cierra porque el original terminó antes. Esto último es necesario porque un cierre hecho con `GITHUB_TOKEN` no genera eventos.

Responde a la pregunta abierta de ADR-022 sobre los arreglos que terminan después que el PR original: no existen, porque `cleanup` los cierra en ese momento.

### Errores del proveedor

- Una respuesta cortada por el límite de tokens no se reintenta: se cortaría, y se pagaría, otra vez. Las demás respuestas no válidas conservan su único reintento.
- Un 401 o un 403 se informa como clave rechazada.

## Alternativas

- **Comentario o etiqueta en el PR para el desenlace**: añade ruido a la persona que revisa.
- **Consultar los PRs cerrados de forma periódica**: exige un servicio o un cron, contra ADR-009.
- **Desenlace en `remediation-run.json`**: ese registro es de otra ejecución, ya cerrada e inmutable.

## Consecuencias y límites

- El artefacto caduca con la retención del repositorio. Quien quiera estadísticas debe recogerlo antes.
- `merged` dice que una persona aceptó el arreglo, no que sea correcto. Un arreglo revertido después no se detecta aquí. Desde v1.3.0, `remediation-fix-states.json` dice si seguía en pie al terminar el PR original ([ADR-043](ADR-043-senal-de-arreglo-revertido.md)).
- El workflow que llama al motor debe escuchar `closed`, como en la plantilla.
