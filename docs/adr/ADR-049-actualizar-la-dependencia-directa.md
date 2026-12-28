# ADR-049 — Actualizar la dependencia directa que trae una vulnerable

- **Estado**: Aceptada
- **Fecha**: 2026-12-28
- **Relacionadas**: ADR-016, ADR-017, ADR-046, ADR-048

## Contexto

Una dependencia transitiva solo se podía actualizar dentro de los rangos que declaran los paquetes que la usan. Si uno de ellos exige una versión exacta o un rango que no incluye la corregida, el motor se abstenía con `ABSTAIN_TRANSITIVE_NOT_RESOLVABLE`, aunque bastara con actualizar la dependencia directa que la trae.

En la segunda réplica privada quedaron así 37 dependencias transitivas. Se simuló con npm qué pasaría al actualizar una sola dependencia directa, sin saltos major:

| Resultado | Casos |
| --- | ---: |
| La versión vulnerable desaparece con un parche de la directa | 5 |
| Desaparece con un salto minor de la directa | 14 |
| Desaparece con un minor y, además, `npm update` del paquete | 2 |
| Los arregla v1.4.2 (ADR-048) | 6 |
| No basta con una sola directa | 10 |

La simulación no comprobó si la versión que llega en su lugar también es vulnerable, así que 21 es un máximo.

## Decisión

### Cuándo se busca

Después de construir los demás arreglos, para cada paquete vulnerable que no es dependencia directa y cuya decisión es una de estas:

- `ABSTAIN_TRANSITIVE_NOT_RESOLVABLE`: npm no pudo llegar a la versión corregida.
- `ABSTAIN_MINOR_REQUIRES_TESTS` o `ABSTAIN_MINOR_DISABLED`: la política no permite el salto minor del propio paquete, pero puede bastar un parche de la dependencia directa.

### Qué se prueba

1. El lockfile dice qué dependencias directas llegan a la copia vulnerable, con la misma resolución que Node.js. Se prueban primero las más cercanas.
2. De cada una se prueba el **parche** más reciente y, si no basta, el **minor** más reciente.
3. Una actualización sirve si no queda ninguna de las versiones vulnerables del paquete y ninguna de las que llegan en su lugar tiene vulnerabilidades conocidas.
4. Si no sirve, se deshace antes de probar la siguiente.

Se aplican los límites de cualquier dependencia directa: sin saltos major, sin minor si no hay build y tests que lo respalden, con la antigüedad mínima exigida, solo rangos simples y `devDependencies` según la configuración. No se toca una dependencia que la cadena ya actualiza.

La búsqueda se limita a 4 dependencias directas por paquete, 5 actualizaciones de este tipo en total y 3 minutos: `analyze` tiene 15 para todo. Los parches de todos los arreglos juntos siguen sin poder pasar de 600 KiB, y una actualización que no quepa cuenta como que no sirve.

Se prueba la versión más reciente y no la mínima porque averiguar cuál es la primera que sirve exigiría una ejecución de npm por cada versión intermedia.

### Cómo se verifica y se presenta

- El arreglo es un commit más, con las mismas verificaciones V1 a V10. El plan lleva el campo `updatedFor` con el paquete vulnerable, y el commit y el PR lo mencionan.
- Si la misma actualización elimina otros paquetes vulnerables, cuentan como arreglados por ella (ADR-046).
- Estas actualizaciones van **al final de la cadena**, detrás de los parches y los minor.

### Si rompen algo, no arrastran a los demás arreglos

Una regresión descarta todos los arreglos (ADR-017), y estas actualizaciones son las que más código cambian. Por eso, si las comprobaciones dinámicas fallan también al repetirlas, `verify-dynamic` las hace otra vez sin ellas:

- Si lo que había fallado pasa, solo se descartan estas actualizaciones, con `DISCARD_COMBINED_REGRESSION`. El informe lo dice.
- Si no pasa o no queda tiempo, se descartan todos, como hasta ahora.

El resultado llega a `publish` en el campo `withoutParentUpdates`. Lo escribe el job que ejecuta código del PR, así que no es de confianza. Como los demás resultados de ese job, solo puede retirar arreglos o afirmar que unas pruebas pasaron; no puede cambiar ningún parche.

## Consecuencias

- Se arreglan vulnerabilidades que antes solo se informaban. En los 14 PRs de la réplica con dependencias transitivas sin arreglar, los hallazgos con un arreglo que pasa las verificaciones estáticas suben de 34 a 45, y ninguno se pierde. En dos de ellos se ejecutaron además el build, los tipos y los tests del proyecto con las actualizaciones puestas, y pasaron. Son menos que los 21 de la simulación porque algunas actualizaciones traen vulnerabilidades nuevas, no caben en el límite de tamaño o dejan otra versión vulnerable.
- El PR de arreglo puede cambiar `package.json` por una vulnerabilidad que no es de esa dependencia.
- Un parche de una dependencia directa puede traer un salto minor o major de otra transitiva. Ya ocurría al actualizar una dependencia directa por una vulnerabilidad propia.
- `analyze` puede tardar hasta unos 3 minutos más, solo cuando hay casos así. `verify-dynamic` puede repetir las comprobaciones una vez más, dentro del mismo `verification.timeoutMinutes`.
- Si un salto minor se descarta porque el código original ya fallaba, las actualizaciones de este tipo que van detrás también se descartan, porque dependen de él.
- No cambian los permisos, los secretos, la configuración ni el workflow de quien usa el motor.
- S51 a S53 lo prueban de extremo a extremo.

Quedan fuera los casos que necesitan actualizar varias dependencias directas a la vez, los que además necesitan `npm update` del paquete y los que exigen un salto major.

## Alternativas

- **`overrides` en `package.json`**: fuerza una versión que el paquete que la usa no declara compatible, y deja una regla que alguien tiene que retirar después.
- **Actualizar varias dependencias a la vez**: solo hacía falta en 3 de los 37 casos, y complica saber cuál rompe algo.
- **Una opción de configuración nueva**: `dependencies.remediate` y `dependencies.allowMinor` ya permiten limitarlo.
- **Comprobar cada arreglo por separado en `verify-dynamic`**: daría la culpa exacta, pero multiplica los minutos de todos los PRs con fallos.
