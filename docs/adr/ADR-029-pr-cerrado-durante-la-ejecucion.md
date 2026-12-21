# ADR-029 — PR original cerrado durante la ejecución

- **Estado**: Aceptada
- **Fecha**: 2026-12-20
- **Relacionadas**: ADR-016, ADR-024, RF-25
- **Actualizada**: 2026-12-21 (v1.0.1)

## Contexto

`cleanup` tiene su propio grupo de concurrencia, así que un análisis en curso no lo retrasa ni lo cancela. Si el PR original se cerraba durante un análisis, `cleanup` terminaba antes que `publish`. Después, `publish` creaba la rama de arreglo, porque solo comprobaba que el SHA no hubiera cambiado. Nadie borraba esa rama, y el PR de arreglo se abría si la rama del PR original seguía existiendo.

Ocurrió en la aceptación: al fusionar el PR de arreglo empieza otro análisis, y el PR original se cerró antes de que terminara.

## Decisión

- `publish` consulta el estado del PR original antes de escribir. Si está cerrado o fusionado, no crea ni cambia la rama ni el PR de arreglo. El resultado es `PUBLISH_SKIPPED_PR_CLOSED`.
- El comentario y el registro sí se actualizan, para que conste por qué no se publicó.
- S21 cierra el PR durante la verificación y exige ese resultado.
- Desde v1.0.1, `publish` vuelve a consultar el estado del PR original después de crear o actualizar la rama y el PR de arreglo. Si ya no está abierto, cierra el PR de arreglo y borra la rama con la misma lógica que `cleanup` (`cleanupRemediation`), y el resultado también es `PUBLISH_SKIPPED_PR_CLOSED`.

  Así no queda ningún hueco: si el cierre llega antes de la segunda consulta, la ve `publish`; si llega después, la rama ya existe cuando se ejecuta la limpieza. Un PR de arreglo retirado así no genera `remediation-outcome.json`: nadie llegó a revisarlo.

## Alternativas

- **Cancelar el análisis al cerrar**: exige que `cleanup` comparta grupo de concurrencia con el análisis, y entonces un análisis podría cancelar la limpieza.
- **Comprobar otra vez después de publicar**: en v1.0.0 se descartó porque el margen era de pocos segundos. Se adoptó en v1.0.1 (punto A2 del [plan posterior a v1.0.0](../plan-post-v1.md)): cuesta una consulta y evita que alguien tenga que borrar la rama a mano.
