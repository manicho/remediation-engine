# ADR-016 — Concreciones de M2 (remediación determinista de dependencias y segundo PR)

- **Estado**: Aceptada
- **Hito**: M2
- **Relacionadas**: ADR-003, ADR-006, ADR-008, ADR-009, ADR-012, ADR-015; D3, D6, D7, D12, D20

## Contexto

M2 implementa `DependencyRemediator`, la política P1 completa, la verificación estática (V1, V2, V5, V6, V7), la publicación mediante la API Git Data y el job `cleanup`. Este ADR registra las concreciones 🟡 y los resultados 🔍 de la implementación. No reabre ninguna decisión ✅.

## Concreciones 🟡

### Selección de la versión objetivo (P1)

- El objetivo es la **versión mínima mayor que `from`** que cumple: no es prerelease, no está deprecada y OSV no le conoce vulnerabilidades. Se consulta `npm view <pkg> time version deprecated --json` (npm 12 devuelve un array con un objeto para `time`; se normaliza) y `POST https://api.osv.dev/v1/querybatch`.
- Clasificación del salto: `patch`, `minor`, `major`. En `0.x` un salto de minor se trata como `major`, porque semver no ofrece garantías allí.
- Orden de decisión: remediación desactivada → ámbito (dev) → rango no soportado → sin versión limpia → salto mayor → minor (según `allowMinor` y M3) → antigüedad mínima → remediar.
- Hasta M3, un salto minor produce `ABSTAIN_MINOR_REQUIRES_TESTS`; con `allowMinor: false`, `ABSTAIN_MINOR_DISABLED`.
- Agrupación: una remediación por (lockfile, paquete). Si varios hallazgos comparten paquete, gana el objetivo más alto y se fusionan los `findingIds`.

### Códigos nuevos (más allá del Anexo A)

`ABSTAIN_REMEDIATION_DISABLED`, `ABSTAIN_DEV_DEPENDENCY_EXCLUDED`, `ABSTAIN_UNSUPPORTED_RANGE` (especificadores que no son caret, tilde, exacto ni dentro de rango, p. ej. `git:` o `file:`), `ABSTAIN_PATCH_TOO_LARGE` (parche > 600 KiB). Códigos de verificación nuevos: `DYNAMIC_VERIFICATION_NOT_AVAILABLE` (V8–V10 hasta M3) y `ANALYZER_FAILED`.

### Generación del parche con npm

Verificado con npm 12.0.2:

- Directas: `npm install <pkg>@<ver> --save-prefix=^|~ | --save-exact --package-lock-only --ignore-scripts --no-audit --no-fund --before=<ISO> --registry=https://registry.npmjs.org/`. Conserva el estilo del rango y el formato de `package.json`.
- Transitivas: `npm update <pkg> --package-lock-only --before=<fecha de publicación del objetivo>`. Sube a la versión más alta dentro del rango publicada hasta esa fecha; usando la fecha exacta del objetivo se aterriza en él. `npm install pkg@x --no-save --package-lock-only` no hace nada y no se usa. Si el resultado no es el objetivo → `ABSTAIN_TRANSITIVE_NOT_RESOLVABLE`.
- Desde v1.3.2, si npm no encuentra una versión que el objetivo necesita, se repite con más margen, y los demás fallos de npm tienen su propio código ([ADR-046](ADR-046-arreglos-indirectos-y-paquetes-hermanos.md)).
- npm reordena alfabéticamente `dependencies`; un `package.json` desordenado produce un parche fuera de alcance que V2 descarta (comportamiento seguro, queda registrado).

### Parches encadenados

Los parches se construyen como **cadena** en un worktree desechable del SHA de la cabeza: cada paso se confirma localmente y su diff es el de ese paso, de modo que cada diff aplica sobre el estado dejado por el anterior. `verify-static` reverifica la cadena de forma acumulativa. Si una remediación falla, es la **primera fallida** (en orden de cadena) la que se descarta; el resto se reconstruye sobre una cabeza limpia y se reverifica (bucle acotado por el número de remediaciones). Las posteriores no pueden distinguirse del daño colateral, por eso no se descartan a la vez.

### Verificación estática

- V1: el diff aplica con `git apply --check` y solo toca ficheros permitidos.
- V2 (alcance): `package.json` solo cambia en la línea del especificador del paquete directo (y nunca en estilo `in-range`); el lockfile siempre; todo `resolved` debe ser `https` y estar en `allowedRegistryHosts`.
- V5: el conjunto de problemas de `npm ls --package-lock-only --all --json` tras el parche debe ser un subconjunto del de la base.
- V6: el hallazgo desaparece (OSV-Scanner sobre el estado parcheado). Desde v1.4.2, tampoco vale que otra versión con el mismo aviso ocupe su lugar ([ADR-048](ADR-048-version-y-repeticion-de-los-arreglos.md)).
- V7: no aparecen vulnerabilidades nuevas, comparando tuplas `lockfile|paquete@versión|advisory` de la base y del parcheado. Desde v1.4.2 se compara cuántas versiones del paquete afecta cada aviso (ADR-048). V7 se limita a esta re-exploración con OSV (no re-ejecuta Opengrep/gitleaks porque el parche solo toca manifiestos).
- V8–V10: `Not Run` / `DYNAMIC_VERIFICATION_NOT_AVAILABLE`, `mandatory: false`, `remediationId: combined`, hasta M3.
- El análisis transporta `effectiveConfig`; `verify-static` comprueba que su hash coincide con `config.effectiveHash`.
- Manifiesto con SHA-256 del parche y de los ficheros resultantes (`patch.results`) en el artefacto `candidates`; `publish` lo valida y falla en cerrado.

### Publicación (API Git Data)

- `publish` aplica los diffs con un aplicador JS estricto (`applyUnifiedDiff`, sin *fuzz*) sobre los blobs de la cabeza obtenidos por la API, comprueba el SHA-256 de cada resultado contra `patch.results` y crea blobs, árboles y commits sin campos de autor (el autor es el token del workflow).
- Rama estable `remediation-engine/pr-<n>`; un commit por dependencia con trailers `Remediation-Run-Id`, `Remediation-Finding-Id`, `Remediation-Base-Sha` y `Remediation-Engine-Version`.
- Cabeza obsoleta: si el SHA de la cabeza del PR cambió durante la ejecución, `PUBLISH_SKIPPED_STALE_HEAD`.
- Commits ajenos: la punta de la rama debe llevar los trailers y `compare(base...tip)` debe mostrar solo commits con trailer y autor `Bot`; si no, `PUBLISH_SKIPPED_FOREIGN_COMMITS` y la rama no se toca.
- Idempotencia: si el árbol final coincide con el de la punta, no se hace nada (`unchanged`); no se duplican PR ni comentario.
- 401/403/422 al crear referencias o PR → `PUBLISH_BLOCKED_BY_RULES`.
- Sin remediaciones verificadas, un segundo PR previo del motor se cierra.
- Parche con más de `MAX_PATCH_BYTES` (600 KiB) → `ABSTAIN_PATCH_TOO_LARGE`.

### Workflow

- `verify-static`: `contents: read`, sin secretos ni token; instala Node 24 (`setup-node`) para un npm determinista; ejecuta npm solo con `--ignore-scripts`.
- `publish`: `needs: [analyze, verify-static]` con `if: !cancelled() && !failure() && needs.analyze.result == 'success' && mode != 'SKIP'`. `verify-static` se omite cuando `has-candidates` es falso y esto no debe omitir `publish`. El artefacto de candidatos solo se descarga si `verify-static` terminó con éxito.
- `cleanup`: evento `closed`, solo PR del mismo repositorio, grupo de concurrencia propio, `contents: write` y `pull-requests: write`; el token solo llega al paso del motor.

### Acceptance

El repositorio de aceptación necesita que Actions pueda crear PR; `test/e2e/run.mjs setup` lo configura con `PUT /repos/{repo}/actions/permissions/workflow`.

## Resultados 🔍

Verificados empíricamente en el repositorio de aceptación (commit del motor `9292aae`):

- **`needs` con jobs omitidos**: con `has-candidates` falso `verify-static` se omite y `publish` se ejecuta gracias a `!cancelled() && !failure() && …` (S1, S5, S10). Sin esa condición `publish` se omitiría.
- **Descarga de artefactos**: `download-artifact` funciona en `verify-static` con solo `contents: read` y sin token del motor. No se probó con `permissions: {}` literal, porque cada job declara los permisos mínimos que necesita.
- **Comentarios**: crear y editar el comentario único funciona con `pull-requests: write` (S1, S2).
- Un push durante la ejecución cancela la ejecución previa por la concurrencia del llamador y la rama de remediación queda enraizada en la última cabeza (S8).

## Verificación en aceptación (criterios §27, M2)

| Escenario | Resultado | Ejecución |
| --- | --- | --- |
| S2 (2 parches, commits `fix(deps)`, trailers, V1/V2/V5/V6/V7 Passed, re-ejecución sin duplicados, commit manual no sobrescrito) | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50386691691 |
| S2b (`ABSTAIN_MAJOR_UPGRADE`, `ABSTAIN_TRANSITIVE_NOT_RESOLVABLE`) | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50388368994 |
| S2c (transitiva en rango, solo lockfile) | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50387707122 |
| S8 (push durante la ejecución) | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50388782266 |
| S12 (cierre del PR limpia el segundo PR y la rama) | PASS | https://github.com/manicho/remediation-engine-e2e/actions/runs/50387971687 |
| S1, S5, S6, S10, S11 (regresión M1) | PASS | runs 50389062660, 50389222214, 50389409462, 50389648190, 50389840285 |

`ABSTAIN_RELEASE_TOO_RECENT` **no se ejecutó** en aceptación (solo pruebas unitarias de la política).

### Coste medido (D20)

S2: 67 s de reloj, ≈ 3 minutos facturables (Analyze 16 s, Verify 15 s, Publish 16 s). Una ejecución sin remediaciones: ≈ 2 minutos. La estimación de §25 (5 min sin remediaciones, 16 min con ellas) es holgada; la verificación dinámica de M3 añadirá tiempo. No se modifica §25 hasta medir M3.

## Desviaciones

- Los ítems de `propose` y secretos mencionados como pendientes en ADR-015 pertenecen a M4.
- `ABSTAIN_RELEASE_TOO_RECENT` no se puede provocar de forma determinista con datos reales del registro; se cubre con pruebas unitarias de la política y, en aceptación, con descubrimiento dinámico de un aviso reciente si existe (en otro caso se informa como no ejecutado).
- No se expone ningún reloj inyectable por inputs (amenaza T5).
