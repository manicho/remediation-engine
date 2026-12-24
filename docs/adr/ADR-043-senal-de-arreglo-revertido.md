# ADR-043 — Señal de arreglo revertido

- **Estado**: Aceptada
- **Fecha**: 2026-12-23
- **Sustituye a**: la decisión de [ADR-036](ADR-036-senal-de-arreglo-revertido-aplazada.md)
- **Relacionadas**: ADR-002, ADR-017, ADR-018, ADR-024, ADR-029, ADR-040; punto C4 del [plan posterior a v1.0.0](../plan-post-v1.md)

## Contexto

`remediation-outcome.json` (ADR-024) se escribe cuando se fusiona el PR de arreglo, así que no puede decir si alguien lo revirtió después. ADR-036 aplazó esa señal hasta tener desenlaces de repositorios adoptantes.

Siguen sin existir. El responsable del proyecto ha decidido implementarla igualmente, sin esperar a esas condiciones.

**La señal solo está probada con escenarios sintéticos**: repositorios de git creados por las pruebas y PRs abiertos por el driver de aceptación. Ningún dato dice con qué frecuencia se equivoca o se abstiene con reversiones hechas por personas en proyectos reales. Desde el 2026-12-24 hay una medición con historiales públicos ([ADR-045](ADR-045-medicion-de-la-senal-de-arreglo-revertido.md)).

## Decisión

Cuando termina el PR original, fusionado o cerrado, `cleanup` escribe `remediation-fix-states.json`: un estado por cada arreglo que una persona fusionó en él.

| Estado | Qué lo prueba |
| --- | --- |
| `kept` | Está lo que puso el arreglo y no ha vuelto lo que quitó. |
| `reverted` | Ha vuelto lo que quitó, en el mismo sitio, y ya no está lo que puso. |
| `undetermined` | Cualquier otro caso, con su motivo. |

Se prefiere perder una reversión a inventar una. Es determinista y no llama al modelo.

### Se compara el contenido, no los commits

Para cada arreglo se leen tres versiones del archivo: antes del commit del motor, después de él y en el último commit del PR original. Las dos primeras están en el PR de arreglo, que GitHub conserva aunque se borre la rama.

Buscar el commit que revierte falla en casos normales. Un squash o un rebase cambian los SHA y pueden perder los trailers, un force-push borra la historia y quien revierte a mano no deja ninguna marca. El contenido final es el mismo en todos ellos.

### Qué se busca

- **SQLi**: la única llamada que cambió el arreglo (ADR-018), antes y después. Se compara por tokens, sin contar formato, comentarios, tipo de comillas ni comas finales. El sitio son los nombres de las funciones, clases y variables que la contienen.
- **Dependencias**: las copias del paquete en `package-lock.json` con la versión vulnerable y con la corregida. El sitio es la ruta de instalación y si el proyecto la declara como dependencia directa.

Se cuentan las apariciones, porque una función puede tener dos consultas iguales y un lockfile, varias copias del paquete.

### Comprobaciones antes de decir `reverted`

1. **El arreglo estaba en el commit de la fusión.** Si una persona lo deshizo dentro del PR de arreglo, nunca llegó a estar en el original (`changed-before-merge`).
2. **El último commit conocido no es anterior a la fusión.** Al cerrar justo después de fusionar, el evento podría traer un commit viejo, donde el arreglo aún no estaba. Un commit anterior solo cuenta si la rama apunta a él, porque entonces alguien la movió hacia atrás. Si la rama ya no existe, el estado es `head-before-merge`.

Un force-push que descarta el arreglo cuenta como reversión, aunque sea por descuido: el registro dice cómo quedó el código, no la intención.

### Varios PRs de arreglo

Se buscan todos los PRs fusionados desde `remediation-engine/pr-N` en la rama del PR original, y de cada uno solo los commits del motor, con la misma comprobación que ADR-024. Si además había un PR de arreglo abierto, su cierre se registra como siempre en `remediation-outcome.json`.

### Un registro aparte

El estado va en otro archivo, con su esquema (`remediation-fix-states.v1`) y en su propio artefacto (`remediation-engine-fix-states-…`). Un desenlace describe cómo terminó **un** PR de arreglo. Al cerrarse el original puede haber varios fusionados y ninguno abierto, y entonces no hay desenlace que ampliar.

`remediation-outcome.json` y su artefacto no cambian, así que los consumidores actuales leen igual los registros anteriores y los nuevos.

El registro lleva el PR de arreglo, los identificadores de los hallazgos, la ejecución, la versión del motor y el modelo. No lleva código, parches, rutas ni mensajes de commit. `complete: false` avisa de que puede faltar algún arreglo.

### Seguridad y límites

- `cleanup` lee el PR por la API y solo como texto: no lo descarga, instala ni ejecuta. No necesita permisos, secretos ni cambios en el workflow que llama al motor.
- La señal va al final, con el PR de arreglo ya cerrado, su rama borrada y el desenlace escrito. Un error no hace fallar el job: el estado queda como `undetermined`.
- Como máximo lee 10 PRs de arreglo, envía 100 peticiones con sus reintentos, lee archivos de hasta 5 MB y dura 90 segundos.

## El bucle de mejora no la usa

Un falso positivo le enseñaría una regla errónea, y no hay datos para saber cuántos habrá. Las fuentes y los límites de ADR-040 no cambian, y una prueba comprueba que un arreglo revertido no entra como fallo.

Para conectarla haría falta:

1. Desenlaces de varios repositorios adoptantes con arreglos de SQLi fusionados, revertidos y conservados, compartidos por sus propietarios.
2. Que una persona revise los `reverted` de esa muestra y anote cuáles lo son de verdad. El umbral de falsos positivos admisible se decide antes de mirarlos.
3. El motivo de cada reversión. Se puede revertir un arreglo correcto, por ejemplo al deshacer un grupo de cambios. Solo enseña algo el que se revirtió por ser erróneo.
4. Que `remediation-run.json` de la ejecución que hizo el arreglo siga disponible, porque de él salen los datos que admite el bucle. Los artefactos caducan.

## Alternativas

- **Buscar el commit que revierte**: descartada por lo dicho arriba.
- **Ampliar `remediation-outcome.json`**: habría que hacer opcionales campos que hoy son obligatorios, o escribir varios desenlaces por ejecución. Las dos cosas rompen a quien ya lo lee.
- **Volver a pasar los analizadores al final**: diría si hay una vulnerabilidad, no si se revirtió el arreglo, y daría a un job con escritura más trabajo sobre código ajeno.
- **Contar como conservada una dependencia que sube a otra versión**: ya no está lo que puso el arreglo, y el motor no comprueba aquí si la versión nueva es segura.

## Consecuencias y límites

- No detecta las reversiones hechas después de terminar el PR original.
- Quedan como `undetermined` reversiones reales: a mano con otra forma de escribir la consulta, junto con un cambio de nombre de la función o moviendo el archivo.
- Volver a interpolar el mismo valor cuenta como `reverted` aunque ahora se valide en otra parte. Dice que se deshizo el arreglo, no que el código sea vulnerable.
- Un PR que se reabre y se vuelve a cerrar deja un registro por cierre. Vale el último.
- Si GitHub no lanza la ejecución del cierre, no hay registro, como tampoco limpieza. Pasa sobre todo si el PR se cierra sin fusionar con un conflicto o después de que cambie su rama base ([ADR-029](ADR-029-pr-cerrado-durante-la-ejecucion.md)).
- El artefacto caduca con la retención del repositorio, como el del desenlace.
