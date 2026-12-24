# ADR-045 — Medición de la señal de arreglo revertido con historiales reales

- **Estado**: Aceptada
- **Fecha**: 2026-12-24
- **Relacionadas**: ADR-021, ADR-023, ADR-040, ADR-043; punto C4 del [plan posterior a v1.0.0](../plan-post-v1.md)

## Contexto

La señal de ADR-043 solo se había probado con escenarios sintéticos. No hay repositorios adoptantes, así que se mide con lo que hicieron personas en proyectos públicos: una actualización hecha por una persona se trata como si fuera un arreglo del motor, y se compara lo que dice la señal con lo que ocurrió después.

El responsable del proyecto fijó antes de empezar un máximo del 2 % de falsos `reverted`.

## Cómo se midió

- En local, leyendo solo objetos de git. No se instaló ni ejecutó código de terceros, no se llamó al modelo y no se publican nombres ni código.
- Se usó la función del motor, `judgeFix`, no una imitación.
- **Dependencias**: 120 repositorios JavaScript y TypeScript con `package-lock.json` en la raíz, por orden de estrellas y hasta 150 MB. Cada versión del lockfile se comparó con las de los 90 días siguientes.
- La unidad es el par formado por el commit que actualiza y el commit en que la señal dice `reverted` por primera vez. Un commit que deshace muchos paquetes cuenta una vez.
- Un falso `reverted` es un caso en que la versión anterior no ha vuelto a los sitios donde actuó el arreglo. Se comprobó con código independiente de la señal. Para saber si la reversión fue deliberada, el agente que hizo la medición leyó los mensajes de los dos commits de cada par; ninguna persona ha revisado esa clasificación.
- **SQLi**: se buscaron en 284 repositorios con commits sobre inyección SQL.

## Resultado

### Dependencias

| | |
| --- | --- |
| Actualizaciones de paquetes | 139 640, en 11 261 commits |
| Pares marcados `reverted` | 173, en 48 repositorios |
| Falsos `reverted` | **0** (límite superior del 95 %: 1,7 %) |
| Reversiones declaradas por su propio commit | 492 paquetes en 16 pares, todas detectadas |

Se cumple el máximo del 2 %. El límite superior supone que los pares son independientes, y no lo son del todo: un repositorio aporta 30.

**La mayoría de las reversiones no son un rechazo.** De los 173 pares, 35 fueron deliberados, 5 son dudosos y 133 son un efecto lateral de otra cosa: fusionar una rama con un lockfile más antiguo o regenerarlo. En los 64 con alguna dependencia directa, 26 fueron deliberados, 3 dudosos y 35 laterales. La señal acierta al decir que el arreglo se deshizo, pero no dice que alguien lo considerara erróneo.

### SQLi

No apareció ningún arreglo hecho por una persona con la forma de los del motor, que cambian una sola llamada. En su lugar se aplicó un arreglo mecánico a 359 consultas reales de 60 repositorios y se comparó con las versiones posteriores reales de cada archivo:

- Con el arreglo puesto: 1096 comparaciones, ningún `reverted`. En 27 la señal se abstuvo.
- Con la consulta original otra vez en su sitio: 1068 de 1068 `reverted`.

Es una prueba a medias entre lo real y lo sintético. No cuenta para el 2 %, y no sustituye a reversiones de arreglos de SQLi hechas por personas.

### Un fallo encontrado y corregido

En 22 de las 139 640 actualizaciones, la señal decía `kept` aunque la versión antigua había vuelto a su sitio. npm había recolocado las copias del paquete, y la señal solo comparaba cuántas había en total. Ahora `kept` exige además que la versión antigua no haya vuelto a los sitios donde actuó el arreglo. Las cifras de arriba son con la corrección; sin ella eran 165 pares, también sin falsos `reverted`, y 490 de 492 reversiones declaradas.

## Decisión

- La señal se mantiene, con esa corrección.
- **Sigue sin conectarse al bucle de mejora.** Un `reverted` por sí solo no es un fallo del que aprender: en esta muestra, 133 de 173 no fueron una decisión sobre el arreglo. De las condiciones de ADR-043, esto responde en parte a la segunda, la de los falsos positivos, y solo para dependencias. Confirma que la tercera, saber el motivo, es imprescindible.

## Límites

- Son actualizaciones de personas, no arreglos del motor, y en la rama principal, no dentro de un PR abierto.
- Solo se siguió la línea principal de cada historial y el lockfile de la raíz.
- La definición de falso `reverted` mira el contenido, igual que la señal. Por eso el 0 % dice que el código no se equivoca, no que cada reversión sea significativa.
