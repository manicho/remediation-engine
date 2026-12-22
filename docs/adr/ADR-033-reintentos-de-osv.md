# ADR-033 — Reintentos de la consulta a OSV

- **Estado**: Aceptada
- **Fecha**: 2026-12-22
- **Relacionadas**: ADR-016, ADR-028 (S14 en la aceptación de v1.0.1); §24.4 de la especificación

## Contexto

La especificación (§24.4) pide reintentar las consultas al registro de npm y a OSV.dev antes de abstenerse con `ABSTAIN_REGISTRY_UNREACHABLE`. El registro sí se reintenta, porque `npm view` hereda los reintentos de npm (`fetch-retries`, 2 por defecto) y el motor no los desactiva. La consulta `querybatch` a OSV, en cambio, se hacía una sola vez.

En la aceptación de v1.0.1, S14 falló por eso: un error de red momentáneo (`fetch failed`) hizo que el motor se abstuviera en vez de proponer la subida minor. El resultado era seguro, pero un adoptante habría perdido un arreglo válido por un corte de un segundo.

## Decisión

La consulta a OSV (`VersionCatalog`, `src/remediation/registry.ts`) se intenta hasta **3 veces**:

- Se reintentan los errores de red, el tiempo agotado y las respuestas 429 y 5xx. Las demás respuestas, como 400, se dan por definitivas: repetirlas no cambiaría nada.
- Cada intento tiene un límite de 30 s, para que una petición colgada también se reintente en vez de bloquear el job.
- Entre intentos se espera 1 s y luego 2 s.
- Si los tres fallan, el error y la abstención son los de antes, y el informe lo explica igual.

Son 3 intentos en lugar de los «2 intentos» del texto de §24.4, para igualar lo que ya hace npm con el registro (1 + 2 reintentos). En el peor caso, OSV añade 3 s de espera y 90 s de límites por paquete, dentro del tiempo del job `analyze`.

## Consecuencias

- Un corte breve de OSV ya no se convierte en una abstención.
- Una caída larga de OSV o del registro sigue terminando en `ABSTAIN_REGISTRY_UNREACHABLE`, y la siguiente ejecución del PR vuelve a intentarlo.
- Pruebas unitarias en `test/unit/remediation-verification.test.ts`: reintento tras un error de red y tras 429, rendición a los tres intentos, ningún reintento ante 400, límite de tiempo en cada intento y esperas crecientes. Cuatro de ellas fallan sin el cambio.
