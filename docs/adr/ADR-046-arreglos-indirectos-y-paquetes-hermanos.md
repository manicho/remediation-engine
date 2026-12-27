# ADR-046 — Arreglos indirectos y paquetes publicados juntos

- **Estado**: Aceptada
- **Fecha**: 2026-12-25
- **Relacionadas**: ADR-016, ADR-017, ADR-024, ADR-043

## Contexto

El 2026-12-24 se probó el motor con 20 PRs antiguos de un proyecto npm grande, en una copia privada. Los PRs introducían 59 paquetes vulnerables y el motor los detectó todos. Sus arreglos resolvían 43, pero el informe tenía dos errores:

- **Solo contaba 35.** Al actualizar un paquete se mueven también los que trae. Si alguno de ellos era vulnerable y no tenía arreglo propio, constaba como no remediado aunque el PR de arreglo lo corrigiera.
- **Decía que no había versión corregida cuando sí la había.** npm se ejecuta con `--before` y la fecha de publicación de la versión elegida (ADR-016). Los paquetes de un mismo repositorio se publican uno tras otro y dependen de la versión exacta de los demás. Un paquete necesitaba otro publicado 21 segundos después, y npm fallaba con `ETARGET`.

## Decisión

### Arreglos indirectos

`verify-static` ya escanea el lockfile después de aplicar cada parche. Si un hallazgo nuevo de dependencias estaba en la cabeza y desaparece con un parche que no se hizo para él, se añade a los `findingIds` de esa remediación. Es una comprobación, no una suposición sobre el árbol de dependencias.

- Se atribuye al primer parche de la cadena con el que desaparece.
- Solo cuenta cuando toda la cadena se ha verificado. Si un parche falla, la cadena se reconstruye y se vuelve a comprobar.
- Si después se descarta esa remediación, el hallazgo recupera en el informe su propio motivo de abstención.
- La decisión de `decisions` no cambia: sigue diciendo por qué el motor no hizo un arreglo propio. Quien lea `remediation-run.json` debe mirar los `findingIds` de las remediaciones verificadas para saber qué está arreglado.

El comentario, el PR de arreglo, los trailers de los commits y `remediation-outcome.json` usan esos `findingIds`, así que todos dicen lo mismo.

### Paquetes publicados juntos

Primero se prueba con la fecha exacta, como hasta ahora: es lo que hace que `npm update` se quede en la versión elegida. Si npm falla porque no encuentra una versión (`ETARGET` o `ENOVERSIONS`), se repite una vez con una hora más.

La fecha nunca supera la que permite `dependencies.minReleaseAgeDays` o, desde v1.4.0, el `min-release-age` del proyecto si es más estricto ([ADR-047](ADR-047-ajustes-propios-del-proyecto.md)). El resultado pasa las mismas verificaciones, y si npm elige otra versión del paquete se abstiene igual que antes.

### Fallos de npm

Los fallos de npm que no son de red tienen un código nuevo, `ABSTAIN_UPDATE_FAILED`. Antes compartían `ABSTAIN_NO_ELIGIBLE_VERSION` o `ABSTAIN_TRANSITIVE_NOT_RESOLVABLE`, cuyo texto afirmaba algo distinto.

## Consecuencias

- Una remediación puede incluir hallazgos de paquetes distintos del que actualiza.
- Quien valide `remediation-run.json` con una copia antigua del esquema debe actualizarla para admitir el código nuevo.
- Una actualización con paquetes hermanos tarda una ejecución de npm más.
- S40 y S41 prueban los dos casos de extremo a extremo.
- En la misma réplica, repetida con el cambio en los 6 PRs afectados, el informe coincide con lo que resuelven los arreglos (28 de 28). El paquete que fallaba con `ETARGET` ya se actualiza, pero en ese proyecto V5 descarta el arreglo con razón: otra dependencia directa exige la versión exacta anterior de uno de los paquetes que se mueven. Actualizar varias dependencias a la vez queda fuera de esta decisión.

## Alternativas

- **Deducir los arreglos indirectos del diff del lockfile**: no demuestra que la versión nueva esté libre de vulnerabilidades.
- **Usar siempre la hora de margen**: `npm update` podría pasar de la versión elegida a otra publicada poco después, y el motor se abstendría en casos que hoy arregla.
- **Un ajuste de configuración para el margen**: nadie ha necesitado otro valor.
