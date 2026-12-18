# ADR-017 — Concreciones de M3 (verificación dinámica)

- **Estado**: Aceptada
- **Hito**: M3
- **Relacionadas**: ADR-002, ADR-007, ADR-008, ADR-016; D11, D12, D20

## Contexto

M3 implementa `verify-dynamic` (V8–V10), la Regla R, `DISCARD_COMBINED_REGRESSION` y habilita los saltos minor. Es el primer job que ejecuta código del PR. Este ADR registra las concreciones 🟡 y las verificaciones 🔍. No reabre ninguna decisión ✅.

## Integridad entre jobs (amenaza nueva, T16)

El código del PR dispone en su runner de `sudo` y puede obtener el *token de runtime* de Actions (`ACTIONS_RUNTIME_TOKEN`), que no da permisos sobre el repositorio pero sí sobre el run:

- 🔍 `actions/toolkit` borra artefactos del run con ese token (`packages/artifact/.../delete-artifact.ts`, `deleteArtifactInternal`). Código malicioso podría **sustituir** `analysis` o `candidates` antes de `publish`, que escribe en el repositorio.
- 🔍 `actions/toolkit` restaura cachés con `tar -P` (rutas absolutas, `packages/cache/src/internal/tar.ts`). Una entrada escrita desde el PR podría sobrescribir ficheros del motor en un job posterior del mismo PR.

Mitigaciones:

1. `analyze` publica `analysis-sha256` y `verify-static` `candidates-sha256` como **salidas de job**, que un job posterior no puede alterar. `verify-static`, `verify-dynamic` y `publish` exigen que los ficheros descargados coincidan (`ARTIFACT_SCHEMA_INVALID`; un valor vacío nunca coincide).
2. `dynamic-results` se descarga en un directorio propio, nunca sobre los ficheros de confianza. Su esquema admite exactamente V8, V9 y V10 con estado, código y duración: sin parches y **sin texto libre**. Los resúmenes del informe los redacta `publish`. Debe corresponder al mismo `headSha` y `combinedPatchSha256`.
3. **El workflow no usa `actions/cache`** (se retira de `analyze` y `verify-static`). Las herramientas se descargan en cada ejecución, a cambio de unos segundos.
4. Las salidas de `verify-dynamic` no se consumen. La salida de los comandos se imprime prefijada para que el runner no la interprete como comandos de workflow.

Riesgo residual (T4, sin cambios): el código del PR puede falsificar un `Passed`. No puede introducir parches.

## Concreciones 🟡

### Job `verify-dynamic`

- `permissions: contents: read`, sin secretos ni token para el motor, `persist-credentials: false`, `package-manager-cache: false`.
- Node del proyecto: `.nvmrc`, `.node-version` o `engines.node`; si no, `lts/*`.
- `timeout-minutes: 35` fijo. El presupuesto real es `verification.timeoutMinutes` (15 por defecto, máximo 30): la mitad para el código parcheado; el baseline usa el resto.
- Comandos en grupo de procesos propio, que se mata entero al agotar el tiempo o terminar.
- Antes de ejecutar, los ficheros parcheados se comparan byte a byte (SHA-256) con los verificados.
- V8 = `npm ci` (con scripts) + `verification.buildCommand` o `npm run build`. V9 = `node_modules/.bin/tsc --noEmit` si hay `tsconfig.json` y TypeScript (si no, `Not Applicable`/`NO_TSCONFIG`). V10 = `verification.testCommand` o `npm test` (el *placeholder* de `npm init` cuenta como `NO_TEST_SCRIPT`).
- Solo se verifica un proyecto npm en la raíz (`NON_ROOT_PROJECT`).

### Regla R

- Fallo parcheado y baseline correcto → `Failed`/`REGRESSION`; baseline también fallido (incluida su instalación) → `Failed`/`BASELINE_ALREADY_FAILING` (no bloquea).
- Baseline que no termina: si el código parcheado falló con error → `Failed`/`TIMEOUT` (bloquea); si ambos agotan el tiempo → `Not Run`/`TIMEOUT`.
- Cualquier `Failed` distinto de `BASELINE_ALREADY_FAILING` descarta **todas** las remediaciones (`DISCARD_COMBINED_REGRESSION`).
- La comparación es por código de salida: si la suite ya fallaba, una regresión añadida no se distingue (se declara en el informe).

### Saltos minor

- `analyze` solo los intenta en un proyecto en la raíz con comando de test; si no, `ABSTAIN_MINOR_REQUIRES_TESTS`.
- `publish` copia V8 y V10 a la remediación como **obligatorias**: sin `Passed` se descarta (`DISCARD_VERIFICATION_FAILED` o `DISCARD_VERIFICATION_NOT_RUN`).
- La cadena de parches ordena **primero los `patch`** y después los `minor`, de modo que descartar los minor deja un prefijo aplicable sin recalcular nada. Si aun así quedara una remediación detrás de una descartada, también se descarta.
- Cuando se descarta un minor y quedan otros arreglos, los `Passed` combinados pasan a `Not Run`/`VERIFIED_ON_DIFFERENT_SET` (código nuevo): se obtuvieron sobre un conjunto distinto.

### Publicación ante fallo de `verify-dynamic`

`publish` usa `!cancelled() && … && needs.verify-static.result != 'failure'`. No usa `!failure()`: si `verify-dynamic` falla, se publica igualmente con V8–V10 `Not Run` (Regla R) y sin saltos minor. El run queda en rojo por el job fallido.

## Resultados 🔍 y medición

Pendientes de la aceptación sobre el SHA fusionado; se añaden en el PR siguiente.
