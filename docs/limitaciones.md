# Limitaciones

## Entorno

- Solo GitHub.com, con runners Linux x64 alojados por GitHub.
- Solo npm, con `package-lock.json` versión 2 o 3. No hay soporte para yarn ni pnpm.
- Los proyectos con npm workspaces o registros privados se analizan, pero no se arreglan.
- Build y tests se ejecutan en cada proyecto con arreglos, esté o no en la raíz ([ADR-050](adr/ADR-050-build-y-tests-en-subproyectos.md)). Los que necesitan servicios externos, como una base de datos, fallan igual con y sin el arreglo, y así se informa. Lo mismo pasa con un subproyecto que necesita que antes se instale o compile la raíz.
- Todos los proyectos de una ejecución usan la misma versión de Node.js, y no se prueba cómo se afectan entre sí los arreglos de dos proyectos.
- Los tipos se comprueban con el script `typecheck` o, si no existe, con `tsc --noEmit`. Un script con otro nombre no se usa. Sin ese script, si el `tsconfig.json` del proyecto tiene `"files": []` y ningún `include` ni `extends`, no se comprueban los tipos, aunque remita a otros con `references`.

## Detección

- El análisis de flujo no sigue datos entre archivos: hay inyecciones que no detecta. No sustituye a una revisión de seguridad.
- Solo se informa en detalle de lo que introduce el PR. Lo anterior se cuenta, pero no se arregla.
- Puede haber falsos positivos, sobre todo en XSS y path traversal.

## Arreglos

- XSS, inyección de comandos, path traversal y secretos: solo detección.
- Los secretos del informe los detecta gitleaks, que descarta los valores con poca entropía o que contienen una palabra común: en una prueba con 3000 valores aleatorios no detectó 41 (1,4 %). Antes de enviar una función al modelo, el motor aplica además su propio detector, que marca esos valores ([ADR-031](adr/ADR-031-detector-propio-de-secretos.md)). Aun así, un secreto corto, poco aleatorio o fuera de un literal puede escapar a los dos.
- Dependencias: nunca saltos major, ni minor en paquetes 0.x. Si npm necesita resolver una dependencia git, el motor se abstiene.
- Una dependencia transitiva se actualiza dentro de los rangos declarados. Si no es posible, el motor busca una dependencia directa cuya actualización elimine la versión vulnerable, con los mismos límites ([ADR-049](adr/ADR-049-actualizar-la-dependencia-directa.md)). Prueba como mucho 4 por paquete, durante 3 minutos, y siempre con su versión más reciente, no con la mínima.
- Si esa actualización rompe el build, los tipos o los tests, se descarta y los demás arreglos se comprueban sin ella. Cualquier otro arreglo que rompa algo descarta todos los de su proyecto.
- El motor propone la versión mínima sin vulnerabilidades. Si trae otra vulnerabilidad, prueba una vez con la más reciente del mismo tipo de salto y, si tampoco sirve, descarta el arreglo ([ADR-048](adr/ADR-048-version-y-repeticion-de-los-arreglos.md)).
- Si el build, los tipos o los tests fallan con los arreglos y pasan sin ellos, se repiten una vez. Un arreglo que rompe algo solo a veces puede pasar así; el informe dice que falló una vez.
- `min-release-age` del `.npmrc` solo cuenta si es más estricto que la configuración, y `min-release-age-exclude` no se aplica: el arreglo de un paquete excluido espera los mismos días que los demás ([ADR-047](adr/ADR-047-ajustes-propios-del-proyecto.md)).
- Cada arreglo actualiza una sola dependencia. Si otra dependencia directa exige la versión exacta anterior de algo que el arreglo mueve, habría que subir las dos a la vez: el motor descarta el arreglo (`DISCARD_VERIFICATION_FAILED`, V5) y lo dice en el informe.
- Si el registro de npm u OSV siguen sin responder tras los reintentos ([ADR-033](adr/ADR-033-reintentos-de-osv.md)), el motor se abstiene con `ABSTAIN_REGISTRY_UNREACHABLE` y lo dice en el informe. La siguiente ejecución del PR lo vuelve a intentar.
- SQLi: solo llamadas `query` y `execute` de `pg` y `mysql2`, con la consulta escrita en la propia llamada. Quedan fuera nombres de tabla o columna, varias sentencias, sentencias que no admiten parámetros y valores ya escapados.
- En `query()` de `mysql2` cada valor se pasa como `String(valor)`, para que un objeto no se expanda en SQL con versiones anteriores a la 3.17. Un booleano o un `null` sin comillas cambian de significado.
- La consulta arreglada no se ejecuta contra una base de datos.
- Solo hay un proveedor de modelos, Anthropic. El modelo por defecto, `claude-opus-5-6`, no está disponible para organizaciones con retención de datos cero ([cómo fijar otro](configuracion.md#modelo-y-retención-de-datos)).
- El reparto por clase solo escala cuando la propuesta del modelo barato no pasa la comprobación previa (V2–V4) o el modelo falla. Un descarte posterior (V1, V6 o V7) no se reintenta con el modelo capaz ([ADR-039](adr/ADR-039-descartes-tras-v1-v6-o-v7.md)), y un declive del modelo barato es definitivo.
- Las [reglas aprendidas](adr/ADR-040-bucle-de-mejora-supervisada.md) del prompt corrigen los fallos conocidos, no todos los posibles. El motor no aprende de tu repositorio ni envía nada de él al proyecto.

## Pull requests

- Los PRs de forks y de bots de dependencias solo reciben detección. En los de forks, el informe está en el resumen del job, porque su token no puede comentar.
- Con `GITHUB_TOKEN`, los checks del PR de arreglo esperan aprobación. El [modo App](instalacion.md#modo-app) lo evita.
- Si el PR original se cierra sin fusionar cuando tiene un conflicto, o después de que cambie su rama base, GitHub puede no lanzar la ejecución del cierre. El PR de arreglo y su rama se quedan entonces hasta la siguiente ejecución completa del motor en otro PR, que los retira si solo tienen commits suyos ([ADR-044](adr/ADR-044-restos-de-prs-cerrados.md)). En ese caso no se registra cómo acabaron los arreglos.
- El desenlace de un arreglo se guarda en un artefacto que caduca. Que se fusionara no prueba que fuera correcto.
- El motor registra si un arreglo fusionado se revirtió, pero solo hasta que termina el PR original y solo si vuelve el mismo código o la misma versión. Una reversión escrita de otra forma, o en un archivo movido, queda como no determinada. Que un arreglo conste como revertido no significa que alguien lo rechazara: con las dependencias suele ser efecto de fusionar o regenerar un lockfile antiguo ([ADR-045](adr/ADR-045-medicion-de-la-senal-de-arreglo-revertido.md)). Con SQLi no se ha podido medir sobre reversiones reales.
