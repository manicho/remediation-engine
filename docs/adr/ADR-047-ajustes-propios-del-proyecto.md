# ADR-047 — Ajustes propios del proyecto: comprobación de tipos y antigüedad mínima

- **Estado**: Aceptada
- **Fecha**: 2026-12-26
- **Relacionadas**: ADR-010, ADR-016, ADR-017, ADR-027, ADR-046

## Contexto

La réplica privada de ADR-046 mostró dos casos en los que el motor no tenía en cuenta lo que un proyecto puede declarar:

- **Tipos (V9).** El motor ejecutaba siempre `tsc --noEmit`. Con un `tsconfig.json` raíz que tiene `"files": []`, como el de ese proyecto, falla con y sin los arreglos y V9 no aporta nada. Los proyectos que comprueban los tipos con otra configuración suelen hacerlo con un script `typecheck`, que el motor no usaba.
- **Antigüedad mínima.** npm permite exigir en el `.npmrc` que las versiones tengan unos días (`min-release-age`). El motor solo miraba `dependencies.minReleaseAgeDays`, así que podía proponer una versión más reciente de lo que el proyecto admite.

## Decisión

### Comprobación de tipos

Si `package.json` tiene un script `typecheck` que no está vacío, V9 ejecuta `npm run typecheck`. Si no lo tiene, sigue como antes: `tsc --noEmit` cuando hay `tsconfig.json` y TypeScript.

- El comando se decide a la vez que los de build y tests, antes de ejecutar código del PR.
- La Regla R no cambia: un fallo solo descarta los arreglos si el código original pasa.
- No hace falta que haya un `tsconfig.json` en la raíz.

**Ampliación del 2026-12-26, posterior a v1.4.0.** Sin ese script, V9 es `Not Applicable` (`NO_TSCONFIG`) si el `tsconfig.json` raíz tiene `"files": []` y ningún `include` ni `extends`. En ese caso `tsc --noEmit` falla siempre o, si hay `references`, pasa sin comprobar nada, y V9 constaba como `Passed` sin serlo. Con `include` o `extends` puede haber archivos que comprobar, así que se sigue ejecutando. El archivo se lee antes de ejecutar código del PR. S45 lo prueba de extremo a extremo.

### Antigüedad mínima

Se aplica el valor más alto entre `dependencies.minReleaseAgeDays` y el `min-release-age` del `.npmrc` que está junto al `package.json` que se actualiza.

- **Solo endurece.** El `.npmrc` puede venir del PR. Un valor menor, no válido o ausente deja el de la configuración, que se lee de la rama base.
- Vale para elegir la versión y para el margen de los paquetes hermanos (ADR-046).
- Si el motor se abstiene por el valor del proyecto, el detalle de `ABSTAIN_RELEASE_TOO_RECENT` lo dice.
- **ADR-027 no se relaja.** El motor lee ese número y nada más. npm sigue sin ver la línea, porque `min-release-age` no entra en la lista de ajustes que se conservan.

### `min-release-age-exclude` no se aplica

npm permite eximir paquetes de esa espera. El motor no lo tiene en cuenta: también espera con ellos.

npm aplica la excepción paquete a paquete, pero el motor resuelve cada actualización con una sola fecha (`--before`). Si eximiera al paquete que arregla, esa fecha dejaría entrar versiones recientes de otros paquetes que el proyecto no exime. Ignorar la excepción solo puede retrasar un arreglo.

## Consecuencias

- En los proyectos con script `typecheck`, V9 puede descartar arreglos que rompen los tipos y que antes pasaban.
- El proyecto de la réplica no tiene ese script, así que con v1.4.0 V9 sigue fallando en él con y sin los arreglos, sin bloquear nada. Con la ampliación pasa a `Not Applicable`.
- Ese script consume parte de `verification.timeoutMinutes`. Si es lento, puede quedar menos tiempo para los tests.
- Con un `min-release-age` muy alto el motor se abstiene casi siempre. Quien abre el PR puede provocarlo, pero el hallazgo sigue en el informe con su motivo.
- Un PR que quita `min-release-age` del `.npmrc` vuelve al valor de la configuración. Para que un mínimo no dependa del PR hay que ponerlo en `dependencies.minReleaseAgeDays`.
- S42, S43 y S44 lo prueban de extremo a extremo.

## Alternativas

- **Un ajuste `verification.typecheckCommand`**: obligaría a configurar lo que el proyecto ya declara. Se puede añadir si alguien usa otro nombre de script.
- **Pasar `min-release-age` a npm**: no serviría, porque npm da prioridad a `--before`, que el motor necesita para que npm elija la versión decidida. Además ampliaría la lista de ADR-027.
- **Aplicar `min-release-age-exclude` solo al elegir la versión**: deja pasar versiones recientes de otros paquetes, como se explica arriba.
- **Leer también el `.npmrc` de la rama base**: evitaría que un PR quitara el mínimo, pero la configuración del motor ya sirve para eso.
