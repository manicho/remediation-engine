# ADR-015 — Concreciones de M1 (detección de punta a punta)

- **Estado**: Aceptada
- **Hito**: M1
- **Relacionadas**: ADR-002, ADR-003, ADR-009, ADR-010, ADR-011, ADR-012; D20 (costes)

## Contexto

M1 implementa detección, delta, informe y comentario único. Varias decisiones 🟡 y 🔍 de la especificación se concretaron al implementar. Este ADR las agrupa; no reabre ninguna decisión ✅.

## Concreciones 🟡

### Distribución (ADR-012, riesgo R-14 resuelto)

- 🔍 Verificado en la documentación oficial de contextos: el workflow reutilizable hace checkout del motor con `repository: ${{ job.workflow_repository }}` y `ref: ${{ job.workflow_sha }}` en `engine/` y ejecuta `uses: ./engine`. Así la action corre exactamente en el SHA del workflow invocado. El PR se descarga por SHA en `target/` con `fetch-depth: 0` y `persist-credentials: false`.
- Un job cuyo `needs` incluye un job omitido se omite por defecto. `publish` usa `if: needs.analyze.result == 'success' && needs.analyze.outputs.mode != 'SKIP'`; las ejecuciones `SKIP` las informa `analyze` (job summary y `remediation-run.json`). Los hitos posteriores usarán `!cancelled() && !failure()` donde haga falta.
- Salidas de `analyze`: `mode`, `has-candidates`, `has-sqli-candidates`, `retention-days`; la retención se pasa a `upload-artifact`.
- Actions de terceros fijadas por SHA (checkout, cache, upload-artifact, download-artifact).

### Herramientas externas (ADR-003, ADR-012)

- `tools/tools.lock.json` fija versión, URL y SHA-256: Opengrep 2.2.0, OSV-Scanner 2.8.0, gitleaks 8.30.1. El SHA-256 se verifica antes de extraer o ejecutar y de nuevo en cada uso de la caché; una suma incorrecta produce `TOOL_CHECKSUM_MISMATCH` (con prueba).
- Se añadieron activos `darwin-arm64` solo como comodidad de desarrollo; Linux x64 sigue siendo la única plataforma soportada.
- Opengrep: las pruebas de reglas se ejecutan con `opengrep test --config <dir> <dir>`; el fichero de prueba comparte nombre base con el YAML y usa anotaciones `// ruleid:` y `// ok:`. Los ids del SARIF llevan como prefijo la ruta del directorio de reglas y los metadatos no viajan en el SARIF, por lo que `RuleCatalog` lee los YAML del paquete propio y empareja por sufijo. No existe `--metrics`.
- gitleaks se ejecuta con `--redact`; el SARIF incluye correos del autor en las huellas, así que el mapeador solo conserva `commitSha` y el hallazgo no lleva fragmento. La evidencia en bruto de gitleaks nunca se guarda.
- OSV-Scanner: códigos de salida 0 limpio, 1 vulnerabilidades, 128 sin paquetes; las rutas se resuelven con `realpath`.

### Huellas y delta

- Código: `sha256(ruleId|file|normalizedSnippet|occurrenceIndex)`.
- Dependencia: `sha256("dep"|lockfile|name|version|advisoriosOrdenados)`; es «nuevo» solo si `lockfile|name@version` fue añadido o cambiado por el PR.
- Secreto: `sha256("secret"|ruleId|file|commitSha|locationKey)`, porque `--redact` oculta el valor.
- El análisis de la base solo se ejecuta si la cabeza tiene hallazgos.

### Configuración (ADR-010)

- Leída de `base.sha` con `git show`; tope de 64 KB; YAML con esquema `core` y `maxAliasCount: 20`; validada con Ajv (2020-12, estricto). Inválida → valores por defecto + `DETECT_ONLY_CONFIG_INVALID` (fail-closed). Retención ≤ 90 días en repositorios públicos.
- `paths.exclude` se aplica a Opengrep (`--exclude`) y al descubrimiento de lockfiles, no a gitleaks.

### Implementación (ADR-011)

- Sin Octokit ni `@actions/core`: cliente GitHub propio basado en `fetch` (reintentos con espera) y comandos de workflow propios. Dependencias de ejecución: solo `ajv` y `yaml`.
- En M1 todo hallazgo recibe `DETECT_ONLY_CATEGORY` (o el código `DETECT_ONLY_*` del modo).
- Comentario único con marcador `<!-- remediation-engine:summary -->`; se localiza por marcador **y** `user.type === 'Bot'` para evitar secuestros. Todo texto controlado por el atacante va en code spans con `|` escapado; tabla limitada a 50 filas.
- PR de fork: ninguna llamada a la API, solo job summary. Un 403/404 al comentar degrada a `summary-only`.
- Un fallo de analizador no falla `analyze`; `publish` informa el resultado parcial y termina en fallo.
- La evidencia en bruto solo se guarda si pesa ≤ 512 KB; el artefacto completo ≤ 2 MB.

### Pruebas y aceptación

- Los fixtures de integración generan secretos y lockfiles vulnerables en tiempo de ejecución; no se versiona ninguno.
- Repositorio de aceptación público `manicho/remediation-engine-e2e`, con secret scanning y push protection. Un driver local abre los PR (los PR creados con `GITHUB_TOKEN` no disparan workflows); `e2e.yml` requiere el secreto `E2E_TOKEN`, que debe configurar el responsable del repositorio.
- S11 crea el PR, añade la etiqueta y empuja un commit nuevo, porque el evento `opened` aún no lleva la etiqueta.
- S6 se ejecuta con un fork real temporal en la organización `The-Software-Factory-Company` (aprobado por el responsable). El fork lo crea y borra el driver; borrarlo exige el scope `delete_repo`, de modo que puede requerir borrado manual.

## Medición de costes (D20)

Ejecuciones reales en el repositorio de aceptación (runners Linux, repositorio público):

| Escenario | Duración total | Jobs | Minutos facturables |
|---|---|---|---|
| S1 (SQLi nueva, sin secretos) | 31–35 s | analyze 11 s + publish 9–11 s | ≈ 2 (redondeo de 1 min por job) |
| S5 (secreto) | 49 s | — | ≈ 2 |
| S10 | 46 s | — | ≈ 2 |
| S11 (omitido) | 15 s | solo analyze | ≈ 1 |

La estimación de la sección 25 (≈ 5 min por ejecución) es notablemente superior a la medición de detección. Se mantiene como cota superior para M2+ (propuesta y verificación dinámica aún no existen) y se revisará con datos de esos hitos.

## Consecuencias

- Las concreciones quedan fijadas; cambiarlas requiere un ADR posterior.
- Pendiente para M2: declarar el secreto `anthropic-api-key` en el workflow, `propose`, candidatos y verificación estática.
