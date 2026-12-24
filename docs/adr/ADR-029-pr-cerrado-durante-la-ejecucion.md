# ADR-029 — PR original cerrado durante la ejecución

- **Estado**: Aceptada
- **Fecha**: 2026-12-20
- **Relacionadas**: ADR-016, ADR-024, RF-25
- **Actualizada**: 2026-12-24 (S38 y cierres sin ejecución)

## Contexto

`cleanup` tiene su propio grupo de concurrencia, así que un análisis en curso no lo retrasa ni lo cancela. Si el PR original se cerraba durante un análisis, `cleanup` terminaba antes que `publish`. Después, `publish` creaba la rama de arreglo, porque solo comprobaba que el SHA no hubiera cambiado. Nadie borraba esa rama, y el PR de arreglo se abría si la rama del PR original seguía existiendo.

Ocurrió en la aceptación: al fusionar el PR de arreglo empieza otro análisis, y el PR original se cerró antes de que terminara.

## Decisión

- `publish` consulta el estado del PR original antes de escribir. Si está cerrado o fusionado, no crea ni cambia la rama ni el PR de arreglo. El resultado es `PUBLISH_SKIPPED_PR_CLOSED`.
- El comentario y el registro sí se actualizan, para que conste por qué no se publicó.
- S21 cierra el PR durante la verificación y exige ese resultado.
- Desde v1.0.1, `publish` vuelve a consultar el estado del PR original después de crear o actualizar la rama y el PR de arreglo. Si ya no está abierto, cierra el PR de arreglo y borra la rama con la misma lógica que `cleanup` (`cleanupRemediation`), y el resultado también es `PUBLISH_SKIPPED_PR_CLOSED`.

  Así no queda ningún hueco: si el cierre llega antes de la segunda consulta, la ve `publish`; si llega después, la rama ya existe cuando se ejecuta la limpieza. Un PR de arreglo retirado así no genera `remediation-outcome.json`: nadie llegó a revisarlo.
- S38 cierra el PR mientras `publish` escribe y exige que el PR de arreglo quede cerrado y su rama borrada. Usa 24 dependencias vulnerables, porque con una o dos la publicación dura pocos segundos.

## Cierres para los que GitHub no lanza la ejecución

La limpieza depende de que GitHub lance el workflow con el evento `closed`, y no siempre lo hace. GitHub documenta que los workflows de `pull_request` [no se ejecutan si el PR tiene un conflicto](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request). No documenta que ocurra también cuando la rama base ha cambiado y aún no se ha recalculado si el PR se puede fusionar. Lo medimos el 2026-12-24 en el repositorio de aceptación:

| Qué pasa antes de cerrar el PR | Ejecuciones lanzadas |
| --- | --- |
| Nada: la rama base no cambia | 3 de 3 |
| La base cambia y se cierra enseguida | 2 de 3 |
| La base cambia, se consulta el PR una vez y se cierra | 2 de 3 |
| La base cambia y se cierra a los 20 s, 150 s o 10 min, sin consultar el PR | 0 de 13 |
| La base cambia, se consulta el PR por la API durante unos dos minutos y se cierra | 5 de 5 |
| La base cambia y el PR queda con un conflicto | 0 de 8 |
| La base cambia y el PR se **fusiona** | 3 de 3 |

El historial del repositorio coincide: de los 15 PRs cerrados tras un cambio de su base sin otro evento de por medio, 14 se quedaron sin ejecución. De los otros 390, ninguno.

Consultar el PR hace que GitHub recalcule si se puede fusionar. Abrir su página debería tener el mismo efecto, pero no lo hemos medido. El riesgo está en los PRs con conflictos y en los que se cierran sin abrirlos, por ejemplo con un bot o desde la línea de comandos.

Sin esa ejecución, el motor no arranca: el PR de arreglo y su rama se quedan, y no se registra ni el desenlace ni el estado de los arreglos. Desde v1.3.1, una ejecución posterior los retira ([ADR-044](ADR-044-restos-de-prs-cerrados.md)). El evento `pull_request_target` sí se ejecuta con conflictos, pero exige cambiar el workflow de quien usa el motor.

## Alternativas

- **Cancelar el análisis al cerrar**: exige que `cleanup` comparta grupo de concurrencia con el análisis, y entonces un análisis podría cancelar la limpieza.
- **Comprobar otra vez después de publicar**: en v1.0.0 se descartó porque el margen era de pocos segundos. Se adoptó en v1.0.1 (punto A2 del [plan posterior a v1.0.0](../plan-post-v1.md)): cuesta una consulta y evita que alguien tenga que borrar la rama a mano.
