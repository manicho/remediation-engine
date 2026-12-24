# ADR-044 — Limpieza de los restos de PRs cerrados

- **Estado**: Aceptada
- **Fecha**: 2026-12-24
- **Relacionadas**: ADR-002, ADR-016, ADR-024, ADR-025, ADR-029, ADR-043

## Contexto

`cleanup` cierra el PR de arreglo y borra su rama cuando termina el PR original. Depende de que GitHub lance el workflow con el evento `closed`, y no siempre lo hace: [ADR-029](ADR-029-pr-cerrado-durante-la-ejecucion.md) recoge las mediciones. Falla cuando el PR se cierra sin fusionar con un conflicto o después de que cambie su rama base. El PR de arreglo y su rama se quedaban hasta que alguien los quitaba a mano.

## Decisión

Al final de `publish`, cuando ya se ha publicado y registrado todo lo de su propio PR, el motor busca las ramas `remediation-engine/pr-<N>` de otros PRs. Si el PR original está cerrado o fusionado, cierra el PR de arreglo con el mismo comentario que `cleanup` y borra la rama.

Se hace en `publish` porque ya tiene los permisos necesarios y no ejecuta código del PR. No cambian ni el workflow ni los permisos de quien usa el motor.

### Qué no se toca

Es más estricta que `cleanup`, porque actúa sobre PRs ajenos a la ejecución. Ante cualquiera de estos casos no cambia nada, tampoco el PR de arreglo:

- El PR original sigue abierto.
- El PR original se cerró hace menos de 10 minutos. Su propia limpieza puede estar en marcha, y es la que registra el desenlace.
- La rama tiene algún commit que no es del motor, con la misma comprobación que `cleanup`.
- Alguien ha cambiado la rama de destino del PR de arreglo, por ejemplo para fusionar los arreglos en otra.

### Límites

- Solo en ejecuciones completas (`FULL`): nunca en PRs de forks ni de bots de dependencias.
- Como máximo 30 ramas, 150 peticiones y 30 segundos por ejecución. Si hay más ramas, cada ejecución empieza por una distinta.
- Un error se anota en el log y no hace fallar la ejecución.
- Usa siempre `GITHUB_TOKEN`, también en modo App. GitHub no lanza workflows por lo que hace ese token, así que el cierre no provoca otra ejecución.

Lo que se retira aparece en el resumen del job y en el log.

## Consecuencias

- Los restos duran hasta la siguiente ejecución completa del motor en el repositorio, en cualquier PR. Sin actividad, se quedan.
- Un PR de arreglo retirado así no genera `remediation-outcome.json` ni `remediation-fix-states.json`: esos registros los escribe `cleanup`, que no llegó a ejecutarse. `remediation-run.json` tampoco cambia, para no romper a quien valida su esquema en una versión de corrección.
- Si una regla del repositorio impide borrar la rama, se cierra el PR de arreglo y la rama se queda.
- S39 provoca un cierre sin ejecución y comprueba que la ejecución de otro PR limpia los restos.

## Alternativas

- **`pull_request_target`**: se ejecuta también con conflictos, pero exige cambiar el workflow de quien usa el motor.
- **Una ejecución programada**: también exige cambiar el workflow.
- **Limpiar en `cleanup`**: así solo se limpiaría al cerrar otro PR, y su tiempo es menor.
