# ADR-048 — Qué versión se propone y cuándo se repite una comprobación

- **Estado**: Aceptada
- **Fecha**: 2026-12-27
- **Relacionadas**: ADR-016, ADR-017, ADR-039, ADR-046

## Contexto

Una segunda réplica privada pasó v1.4.1 por 20 PRs antiguos de otro proyecto grande. Detectó todas las versiones vulnerables esperadas y no dio ningún falso positivo en los controles, pero descartó arreglos correctos. Los cinco motivos son defectos del motor:

1. **V7 contaba como nuevo un aviso que el paquete ya tenía.** Al actualizar un paquete, npm mueve a veces otra copia que ya era vulnerable a otra versión con el mismo aviso. La comparación incluía la versión exacta. Fueron 4 de los 12 descartes de V7.
2. **El motor no pasaba de la primera versión limpia.** Si esa versión traía otro paquete vulnerable, el arreglo se descartaba aunque hubiera una posterior sin el problema. Fueron 6 de los 12.
3. **Un fallo de red en el build contaba como regresión.** El build con los arreglos no pudo descargar un recurso externo, y el del código original sí.
4. **Se rechazaba una versión limpia por no ser la esperada.** Si la versión mínima es un parche publicado para una rama antigua, ya había otra más alta, y `npm update` elige la más alta.
5. **«Re-run failed jobs» fallaba siempre.** Cada job buscaba los artefactos con el número de su propio intento, pero los de los jobs que no se repiten llevan el del intento anterior.

## Decisión

### V6 y V7 comparan cuántas versiones afecta cada aviso

Por cada lockfile, paquete y aviso se cuentan las versiones instaladas afectadas, antes y después del arreglo.

- **V7** falla si un aviso alcanza más versiones del paquete que antes. Que una copia pase de una versión vulnerable a otra con el mismo aviso no es nuevo.
- **V6** exige lo contrario para lo que se arregla: la versión vulnerable desaparece y ninguna otra ocupa su lugar con el mismo aviso. Sin este cambio, la relajación de V7 dejaría pasar un arreglo que solo cambia de versión vulnerable.
- Un arreglo indirecto (ADR-046) se cuenta con el mismo criterio que V6.

### Si V7 descarta un arreglo, se prueba una vez con la versión más reciente

- Se busca la versión limpia más reciente con **el mismo tipo de salto** y con la antigüedad mínima exigida. Un parche nunca se convierte en minor.
- Hay un solo reintento por arreglo, y solo durante los primeros 5 minutos de `verify-static`, que tiene 15 en total. Cada reintento obliga a verificar la cadena otra vez.
- Si la nueva versión tampoco pasa o no se puede instalar, el informe da el descarte original.
- La versión nueva puede mover otros paquetes y dejar sin efecto sus arreglos. Si pasa, cuentan como suyos (ADR-046); si no pasa, esos arreglos se recuperan.
- Una versión nueva puede dar un parche que supere el límite de 600 KiB. Se descarta sola: hasta v1.4.1 su tamaño seguía contando y arrastraba a los arreglos siguientes.

La versión mínima sigue siendo la primera opción, porque es la que menos cambia.

### Una versión limpia más alta que la esperada se acepta si la política la permite

Si npm lleva el paquete a otra versión, el motor comprueba que sea estable, no esté retirada, no tenga vulnerabilidades conocidas y no quede ninguna copia de la vulnerable. Después le aplica las reglas de siempre, porque un parche puede haberse convertido en minor:

- Si la política la admite, la cadena se construye otra vez con esa versión, en el orden habitual.
- Si no, el motivo es el real: `ABSTAIN_MINOR_REQUIRES_TESTS` o `ABSTAIN_MINOR_DISABLED`, en lugar de `ABSTAIN_TRANSITIVE_NOT_RESOLVABLE`.
- Un salto major nunca se acepta.

### Antes de culpar a un arreglo, se repite lo que falló

Si un comando falla con los arreglos y pasa sin ellos, se repite una vez con los arreglos en un checkout limpio, dentro del mismo `verification.timeoutMinutes`.

- Si pasa, la comprobación consta como `Passed` con el código nuevo `PASSED_ON_RETRY`, y el informe dice que falló una vez.
- Si vuelve a fallar o no queda tiempo, sigue siendo `REGRESSION`.
- No se repite lo que agotó el tiempo, ni lo que también falla en el código original.
- Si lo que falló fue la instalación, en la repetición se prueban también los tipos y los tests, que no habían llegado a ejecutarse.

### Los artefactos se buscan por el intento que los escribió

`analyze`, `propose` y `verify-static` publican su número de intento como salida, y los demás jobs lo usan para encontrar sus artefactos. Los hashes que fijan cada artefacto (ADR-017) no cambian.

`verify-dynamic` ejecuta código del PR, así que no se confía en ninguna salida suya, tampoco en esta. Su artefacto lleva el intento de `verify-static` y, si el job se repite, sustituye al anterior.

## Consecuencias

- Los 4 falsos descartes de V7 de la réplica desaparecen, y los otros 7 que se pudieron clasificar siguen siendo descartes con la nueva regla. Los 6 de la segunda causa tienen una versión posterior sin avisos nuevos.
- Un arreglo que vuelve inestable una prueba puede pasar si la repetición sale bien. El informe lo indica, y el PR de arreglo lo revisa una persona.
- Un arreglo que rompe los tests tarda más en descartarse, porque se ejecutan una vez más.
- Un arreglo puede proponer una versión más nueva que la mínima, o un salto minor en una dependencia transitiva. En ese caso hacen falta build y tests en verde, como en cualquier otro minor.
- No cambian los permisos, los secretos ni el workflow de quien usa el motor.
- S46 a S50 lo prueban de extremo a extremo.

## Alternativas

- **Proponer siempre la versión más reciente**: evitaría casi todos los reintentos, pero cambiaría más de lo necesario en todos los PRs.
- **Probar todas las versiones intermedias**: cada intento verifica la cadena entera, y en un proyecto grande el job no tendría tiempo.
- **Ignorar en V7 los avisos de paquetes que el arreglo no menciona**: dejaría pasar vulnerabilidades nuevas de verdad, como dos de los descartes de la réplica.
- **Reconocer los errores de red por su mensaje**: depende de cada herramienta, y el PR podría imitarlo. Repetir vale para cualquier fallo pasajero.
- **Quitar el número de intento de los nombres**: al repetir todos los jobs, el nombre ya existiría. Sobrescribir los artefactos de confianza borraría el rastro del intento anterior.
- **Actualizar la dependencia directa que fija la versión vulnerable**: resolvería más casos que estos cinco cambios, pero es otra función y queda fuera de esta versión.
