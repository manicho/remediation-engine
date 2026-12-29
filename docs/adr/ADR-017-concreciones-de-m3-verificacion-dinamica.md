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
- V8 = `npm ci` (con scripts) + `verification.buildCommand` o `npm run build`. V9 = `node_modules/.bin/tsc --noEmit` si hay `tsconfig.json` y TypeScript (si no, `Not Applicable`/`NO_TSCONFIG`); desde v1.4.0, `npm run typecheck` si el proyecto tiene ese script ([ADR-047](ADR-047-ajustes-propios-del-proyecto.md)). V10 = `verification.testCommand` o `npm test` (el *placeholder* de `npm init` cuenta como `NO_TEST_SCRIPT`).
- Solo se verifica un proyecto npm en la raíz (`NON_ROOT_PROJECT`). Desde v1.6.0 se verifica cada proyecto con arreglos, y una regresión solo descarta los del suyo ([ADR-050](ADR-050-build-y-tests-en-subproyectos.md)).

### Regla R

- Fallo parcheado y baseline correcto → `Failed`/`REGRESSION`, desde v1.4.2 solo si vuelve a fallar al repetirlo ([ADR-048](ADR-048-version-y-repeticion-de-los-arreglos.md)); baseline también fallido (incluida su instalación) → `Failed`/`BASELINE_ALREADY_FAILING` (no bloquea).
- Baseline que no termina: si el código parcheado falló con error → `Failed`/`TIMEOUT` (bloquea); si ambos agotan el tiempo → `Not Run`/`TIMEOUT`.
- El código parcheado agota el tiempo y el baseline termina bien: solo es `Failed`/`REGRESSION` si el baseline tardó menos del 80 % del tiempo que tuvo el parcheado en ese paso; si no, `Not Run`/`TIMEOUT`. El baseline dispone de más tiempo y de la caché de npm ya llena, así que una suite lenta puede caber solo en él. Antes se contaba siempre como regresión y se descartaban arreglos correctos (corregido el 2026-12-24, visto al probar el motor con un proyecto grande).
- Cualquier `Failed` distinto de `BASELINE_ALREADY_FAILING` descarta **todas** las remediaciones (`DISCARD_COMBINED_REGRESSION`).
- La comparación es por código de salida: si la suite ya fallaba, una regresión añadida no se distingue (se declara en el informe).

### Saltos minor

- `analyze` solo los intenta en un proyecto en la raíz con comando de test; si no, `ABSTAIN_MINOR_REQUIRES_TESTS`.
- `publish` copia V8 y V10 a la remediación como **obligatorias**: sin `Passed` se descarta (`DISCARD_VERIFICATION_FAILED` o `DISCARD_VERIFICATION_NOT_RUN`).
- La cadena de parches ordena **primero los `patch`** y después los `minor`, de modo que descartar los minor deja un prefijo aplicable sin recalcular nada. Si aun así quedara una remediación detrás de una descartada, también se descarta.
- Cuando se descarta un minor y quedan otros arreglos, los `Passed` combinados pasan a `Not Run`/`VERIFIED_ON_DIFFERENT_SET` (código nuevo): se obtuvieron sobre un conjunto distinto.

### Publicación ante fallo de `verify-dynamic`

`publish` usa `!cancelled() && … && needs.verify-static.result != 'failure'`. No usa `!failure()`: si `verify-dynamic` falla, se publica igualmente con V8–V10 `Not Run` (Regla R) y sin saltos minor. El run queda en rojo por el job fallido.

## Resultados 🔍

- **`needs` y condiciones**: con `verify-static` omitido, `verify-dynamic` se omite y `publish` se ejecuta (S1, S5, S6, S10).
- **Permisos**: el job `verify-dynamic` recibe `GITHUB_TOKEN` con `Contents: read` y `Metadata: read` (log de S13).
- **`setup-node`**: sin `.nvmrc`, `.node-version` ni `engines.node` se usa `lts/*` (Node 26.15.0 en la medición). La selección por `.nvmrc` se ejercitó en v1.0.1 (S26, ADR-032).
- La verificación de sustitución de artefactos se cubría con pruebas unitarias y con la prueba del workflow. En v1.0.1 se ejecutó un ataque real (S27, S27b y S27c, ADR-032): el código del PR, con el token de runtime, subió artefactos falsificados con el nombre de los auténticos, `publish` los descargó y los rechazó por el hash.
- Timeouts e `INSTALL_FAILED` tienen escenario E2E desde v1.0.1 (S24 y S25, ADR-032). `VERIFIED_ON_DIFFERENT_SET` se cubre con pruebas unitarias; el corte por tiempo del árbol de procesos, con una prueba con procesos reales.

## Verificación en aceptación (motor `214062b`)

| Escenario | Qué comprueba | Resultado | Ejecución |
| --- | --- | --- | --- |
| S9 | regresión combinada → `DISCARD_COMBINED_REGRESSION`, sin segundo PR | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50397591164 |
| S13 | build, typecheck y tests `Passed`; el test no ve variables de token | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50397963774 |
| S14 | salto minor publicado con V8 y V10 `Passed` | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50398369202 |
| S15 | `BASELINE_ALREADY_FAILING`: se conserva el patch y se descarta el minor | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50398751431 |
| S1 | sin hallazgos | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50399062887 |
| S5 | XSS y secreto redactado | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50399210468 |
| S10 | configuración inválida | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50399380748 |
| S11 | omitido por etiqueta | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50399582396 |
| S2 | dos patches, idempotencia, commit manual no sobrescrito | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50399709609 |
| S2b | abstenciones | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50401562763 |
| S2c | transitiva en rango | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50401930318 |
| S8 | push durante la ejecución | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50402315013 |
| S12 | cierre limpia PR y rama | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50402661151 |
| S6 | PR desde fork | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50403060487 |

## Coste medido (D20)

| Ejecución | Reloj | Minutos facturables | `verify-dynamic` |
| --- | --- | --- | --- |
| Sin remediaciones (S1, S5, S10, S6) | 31–49 s | ≈ 2 | omitido |
| Con remediaciones (S2, S2b, S2c, S8, S9, S12–S15) | 71–117 s | ≈ 4 | 9–21 s |

Frente a M2 (≈ 67 s y 3 min en S2) el nuevo job añade ≈ 1 minuto facturable y 13 s en S2. Los ≈ 4 min son muy inferiores a los 16 min de §25 y RNF-08 (≤ 25 min) se cumple, pero los fixtures instalan y prueban en segundos. **§25 se mantiene como cifra de planificación** para proyectos reales: el término que domina ahí es la suite del proyecto, acotada por `verification.timeoutMinutes`. Aplicando los minutos medidos al escenario de §25.2 (90 × 2 + 10 × 4 + limpiezas) el suelo sería ≈ 320 min/mes frente a 710.

## Desviaciones

- `publish` no usa `!failure()` (ver arriba).
- Se retira `actions/cache` del workflow reutilizable, que la especificación preveía (§17.2 menciona cachés de binarios).
- `timeout-minutes` de `verify-dynamic` es fijo (35); el límite configurable lo aplica el motor.
- Códigos añadidos al Anexo A: `VERIFIED_ON_DIFFERENT_SET`.
- El ruleset «Protect main» deja de exigir `Action no-op (verify-dynamic)`.
