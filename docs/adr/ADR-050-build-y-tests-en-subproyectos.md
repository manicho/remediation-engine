# ADR-050 — Build, tipos y tests en los subproyectos

- **Estado**: Aceptada
- **Fecha**: 2026-12-28
- **Relacionadas**: ADR-017, ADR-047, ADR-048, ADR-049

## Contexto

El motor arregla dependencias en cualquier carpeta con `package-lock.json`, pero solo instalaba, compilaba y probaba el proyecto de la raíz. Para los demás eso tenía dos efectos:

- Rechazaba todos los saltos minor con `ABSTAIN_MINOR_REQUIRES_TESTS`, aunque el subproyecto tuviera tests.
- Publicaba los parches sin haberlos probado.

En una réplica privada de 14 PRs hubo 13 rechazos de ese tipo: 5 en subproyectos con script de tests y 8 en subproyectos que solo tienen build.

## Decisión

### Cada proyecto se comprueba por separado, con sus arreglos y sin los de los demás

`verify-dynamic` ejecuta V8, V9 y V10 una vez por cada proyecto **que tenga arreglos verificados**. Los que no los tienen no se instalan. Un proyecto es una carpeta con su propio `package-lock.json`. Un arreglo de SQLi se comprueba en el proyecto más cercano por encima del archivo.

Cada proyecto se instala en copias limpias del código del PR a las que solo se aplican sus arreglos. La repetición de lo que falla una vez (ADR-048) y la comprobación sin las actualizaciones hechas por otro paquete (ADR-049) también son por proyecto.

### Una regresión solo descarta los arreglos de su proyecto

Los demás se publican. Es posible porque los parches de dos proyectos nunca tocan el mismo archivo: quitar los de uno no impide aplicar los del otro. Tampoco invalida lo comprobado, porque cada proyecto se probó sin los arreglos de los demás.

Por el mismo motivo, un salto minor que se descarta solo arrastra a los arreglos posteriores de su proyecto.

### Un salto minor sigue necesitando tests que pasen

Los 8 rechazos de subproyectos que solo tienen build siguen siéndolo. Compilar no demuestra que el comportamiento sea el mismo.

### El artefacto identifica los proyectos por su posición

`dynamic-results` pasa a tener una lista `projects`, con las comprobaciones de cada uno en el orden de `projectsOf`: por nombre de carpeta, con la raíz primero. No lleva los nombres. Lo escribe el job que ejecuta código del PR, y ADR-017 exige que no contenga texto libre.

`publish` calcula esa misma lista a partir de `candidates`, fijado con SHA-256. Si el número de proyectos no coincide, falla con `ARTIFACT_SCHEMA_INVALID`. El código del PR sigue pudiendo afirmar que unas pruebas pasaron, pero no puede cambiar ningún parche ni añadir un proyecto.

En `remediation-run`, los resultados de un subproyecto llevan el campo opcional `projectDir`. Los de la raíz no cambian.

### El tiempo se reparte a partes iguales y lo que sobra pasa al siguiente

`verification.timeoutMinutes` sigue siendo el límite de todo el job. Cada proyecto puede usar el tiempo que queda dividido entre los proyectos que faltan. La raíz va la última, porque suele ser el proyecto más grande y así aprovecha lo que no usaron los demás.

Si a un proyecto no le basta, sus comprobaciones quedan como `TIMEOUT`, con las reglas de siempre: se conservan sus parches y se descartan sus minor. Nunca le quita tiempo a otro.

### Los comandos configurados son solo de la raíz

`verification.buildCommand` y `verification.testCommand` se escribieron para la raíz, y ejecutarlos en otra carpeta no tendría sentido. Los subproyectos usan sus scripts `build`, `typecheck` y `test`.

### Una sola versión de Node.js por ejecución

La elige `verify-static`, antes de que se ejecute código del PR. Busca `.nvmrc`, `.node-version` y `engines.node` en la carpeta del proyecto y, si no hay, en las que la contienen. Si hay varios proyectos con arreglos, manda la raíz; si ella no declara ninguna, el primero que lo haga. Sin ninguna declaración se usa `lts/*`. El informe dice qué versión se usó.

Si un proyecto necesita otra versión, lo normal es que falle con y sin los arreglos. Eso es `BASELINE_ALREADY_FAILING`: no bloquea los parches, descarta los minor y consta en el informe.

### La raíz no se instala para los subproyectos

Un subproyecto con su propio lockfile debería instalarse solo. Si necesita que antes se instale o compile la raíz, falla con y sin los arreglos, con el mismo resultado que en el caso anterior.

La instalación de un subproyecto usa `npm ci --workspaces=false`. Sin esa opción, npm falla si la raíz también lo declara como workspace. En la raíz no se usa, porque dejaría sin instalar sus workspaces.

### Otros detalles

- `NO_NPM_PROJECT` sustituye a `NON_ROOT_PROJECT`: no hay `package-lock.json` en la carpeta del cambio ni por encima.
- Qué se ejecuta en cada proyecto se decide antes de ejecutar nada, para que el código de uno no cambie los comandos de otro.
- Las copias de cada proyecto se borran al terminar con él, para no llenar el disco del runner.
- El PR de arreglo solo muestra los resultados de los proyectos cuyos arreglos contiene. El comentario del PR original los muestra todos.

## Consecuencias

- Se pueden publicar saltos minor en subproyectos con tests, y sus parches llegan probados. Al repetir en local los 14 PRs de la réplica, los hallazgos arreglados suben de 45 a 50: son los 5 rechazos de subproyectos con tests. Pasaron el build, los tipos y los tests de su proyecto, y no se perdió ningún arreglo.
- `verify-dynamic` tarda más cuando el PR tiene arreglos en varios proyectos, siempre dentro de `verification.timeoutMinutes`.
- Un arreglo de un subproyecto que antes se publicaba sin probar se descarta ahora si rompe su build, sus tipos o sus tests.
- No se prueba cómo se afectan entre sí los arreglos de dos proyectos, por ejemplo si uno depende del otro con `file:../otro`.
- El código de un proyecto se ejecuta en la misma máquina que el de los siguientes y podría alterar sus resultados. Todos son código del mismo PR, así que el riesgo es el que ya aceptaba ADR-017.
- Para quien solo tiene un proyecto en la raíz, el informe y el comportamiento no cambian. No cambian los permisos, los secretos, la configuración ni el workflow de nadie.
- S54 a S57 lo prueban de extremo a extremo.

## Alternativas

- **Un job por proyecto, con una matriz**: aísla mejor y permite una versión de Node.js por proyecto. Pero GitHub redondea cada job al minuto, cambian los nombres de los checks de quien usa el motor y hay que limitar cuántos se lanzan.
- **Aplicar todos los arreglos juntos y probar cada proyecto sobre ese código**: detectaría efectos entre proyectos, pero una regresión no diría de quién es la culpa y habría que descartarlo todo.
- **Descartar todos los arreglos si un proyecto falla**: un subproyecto con problemas bloquearía a los que no tienen relación con él.
- **Aceptar un minor si el build pasa**: arreglaría más casos, a cambio de publicar cambios de comportamiento sin probar.
- **Opciones de configuración por subproyecto**: los scripts de `package.json` ya dicen cómo se compila y se prueba cada uno.
- **Instalar la raíz antes, o reintentar con ella instalada**: gasta tiempo en todos los PRs por un caso que no se ha visto en las réplicas.
