# ADR-028 — Aceptación del MVP (v1.0.0)

- **Estado**: Aceptada
- **Fecha**: 2026-12-20
- **Relacionadas**: §5, §6, §27 y §28 de la especificación

Este documento enlaza cada requisito con las pruebas que lo cubren. Los escenarios S están en `test/e2e/scenarios.mjs`. «Unit.» e «Integr.» se refieren a `test/unit` y `test/integration`.

## Requisitos funcionales

| Requisito | Pruebas |
| --- | --- |
| RF-01 Eventos del PR | S1 (`opened`), S8 (`synchronize`), S12 y S16 (`closed`), S20 (plantilla del README) |
| RF-02 Borradores | S23 (borrador y paso a listo para revisión); unit. `delta-policy` |
| RF-03 Antirrecursión | Unit. `delta-policy`; S18, donde el PR de arreglo sí genera eventos |
| RF-04 Etiqueta de omisión | S11 |
| RF-05 Modos | S6, S7, S10, S11, S28 (PR auténtico de Dependabot); unit. `delta-policy` |
| RF-06 Configuración desde la base | S10; unit. `config` |
| RF-07 Delta por huella estable | Integr. `analyze`; unit. `delta-policy`, `domain` |
| RF-08 Dependencias vulnerables | S2, S2b, S2c; integr. `analyze` |
| RF-09 SQLi, XSS, comandos y rutas | S3, S5; tests de las reglas (`test:rules`) |
| RF-10 Secretos | S5; integr. `analyze` |
| RF-11 Modelo `Finding` | Unit. `analyzers` |
| RF-12 Políticas | Unit. `policy-dependencies`, `policy-sqli`, `delta-policy` |
| RF-13 Dependencias sin ejecutar scripts | S2; integr. `remediate`, con un programa trampa (ADR-027) |
| RF-14 SQLi con contexto acotado | S3, S16; unit. `agents`; integr. `sqli` |
| RF-15 Secreto en el contexto | S3, S22 (secreto que gitleaks no detecta); integr. `sqli` |
| RF-16 Sin proveedor | S4 |
| RF-17 Verificaciones y estados | S2, S3, S13, S24 (`TIMEOUT`), S25 (`INSTALL_FAILED`), S26 (versión de Node); unit. `remediation-verification`, `sqli-verification`, `dynamic-verification` |
| RF-18 Descartes | S9, S15, S24, S25; integr. `verify-dynamic` |
| RF-19 Una rama y un PR | S2 (repetición de la misma ejecución) |
| RF-20 Commits y trailers | S2, S3, S16; unit. `publication` |
| RF-21 Head obsoleto | S8; unit. `publication` |
| RF-22 Commits ajenos | S2; unit. `publication` |
| RF-23 Comentario único | S2; unit. `github`, `pipeline-publish` |
| RF-24 Resumen del job | S6, S11; unit. `pipeline-publish` |
| RF-25 Limpieza | S12, S21; unit. `publication`, también con el PR cerrado durante la publicación |
| RF-26 Registro y retención | Todos los escenarios validan el esquema; unit. `config` |
| RF-27 Tokens, coste y minutos | S3, S16; unit. `pipeline-publish` |
| RF-28 `GITHUB_TOKEN` o App | S2, S18, S19; unit. `app-mode` |
| RF-29 Los hallazgos no hacen fallar el workflow | Todos los escenarios exigen que la ejecución termine bien, salvo los de artefactos sustituidos, que exigen que falle |

## Requisitos no funcionales

| Requisito | Evidencia |
| --- | --- |
| RNF-01, RNF-03 Aislamiento y permisos | Unit. `workflows`; S13 |
| RNF-02 Secretos | S5; unit. `shared`, `reporting-audit`; gitleaks en CI |
| RNF-04 Binarios verificados | Unit. `execution` (hash incorrecto) |
| RNF-05 Idempotencia | S2 |
| RNF-06 Fallo cerrado | S10, S19, S27, S27b, S27c (artefactos sustituidos); unit. `dynamic-verification`, `pipeline-publish` |
| RNF-07 Límites de gasto | S16; unit. `policy-sqli` |
| RNF-08 Duración | Medida en los escenarios: menos de 3 minutos de reloj, con proyectos pequeños |
| RNF-09 Trazabilidad | S2, S3; trailers y registro |
| RNF-10 Cobertura ≥ 80 % | Líneas, con unitarias e integración: `domain` 95 %, `policy` 99 %, `verification` 93 %, `delta` 100 %, `config` 100 %. Se midió a mano; desde v1.0.1 la exige CI (`test:coverage`) |
| RNF-11 Linux x64, Node 24 | Todos los escenarios |
| RNF-12 Minimización de datos | Unit. `agents`; integr. `sqli` |
| RNF-13 Transparencia | Códigos en el informe; S2b, S4, S16 |
| RNF-14 Cadena de suministro | CI: OSV, gitleaks, licencias y `check:dist`; el motor analiza sus propios PRs |
| RNF-15 Documentación | `check:readme`; S20 |

## Resultados

Los 23 escenarios terminaron bien en una misma ejecución del driver, el 2026-12-20, con el motor en `fef462b`. Los cambios posteriores hasta la versión son solo de documentación.

| Escenario | Qué comprueba | Ejecución |
| --- | --- | --- |
| S1 | PR without new findings | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628214033) |
| S2 | PR adding two vulnerable dependencies (patch fixes) | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628226709) |
| S2b | Major jump and out-of-range transitive abstain | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628241927) |
| S2c | Transitive vulnerability fixed inside the declared range | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628326273) |
| S3 | SQL injection fixed by the agent and verified | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628513840) |
| S4 | SQL injection without an API key | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628551215) |
| S5 | PR introducing XSS and a secret | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628600748) |
| S6 | PR from a fork | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628730148) |
| S7 | Dependency bot: detection only | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628773382) |
| S8 | Push during the run: no publication on a stale SHA | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628966097) |
| S9 | Combined fixes cause a test regression | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628863269) |
| S10 | Invalid configuration on the base branch | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628906747) |
| S11 | PR labelled remediation-engine:skip | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628959463) |
| S12 | Closing the pull request cleans up the second one | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50629024001) |
| S13 | Build, typecheck and tests pass without access to any token | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50629062906) |
| S14 | Minor upgrade published because build and tests pass | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50629107150) |
| S15 | Tests already failing: patch kept, minor dropped | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50629199379) |
| S16 | Limit of fixes, a declined query and a merged fix | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50629323055) |
| S17 | The provider rejects the API key | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50629368764) |
| S18 | GitHub App: the checks of the fixes run without approval | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628202381) |
| S19 | GitHub App without credentials: nothing is published under another identity | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50629403073) |
| S20 | Quickstart of the README, from scratch | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50629462806) |
| S21 | Closing the pull request during the run: nothing is published | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50629543554) |

En S18, la App abrió el PR de arreglo y [su CI](https://github.com/manicho/remediation-engine-e2e/actions/runs/50628329955) se ejecutó sin aprobación manual.

- **Duración**: 131 segundos de reloj como máximo por escenario.
- **Coste de API**: 0,07 USD en total, según la estimación del motor.

### Sin probar de extremo a extremo

- Un PR auténtico de Dependabot: S7 simula su autor.
- Los PR en borrador, los tiempos límite, los fallos de instalación y la elección de la versión de Node.
- Un ataque real de sustitución de artefactos.
- Un cierre del PR original mientras `publish` escribe (ADR-029).

En v1.0.1, los tres primeros puntos quedan cubiertos con S23–S28. El cierre durante la publicación se cubrió entonces solo con pruebas unitarias (punto A2 del plan). Desde el 2026-12-24 lo cubre S38, que pasó dos veces con el motor de v1.3.0: [sola](https://github.com/manicho/remediation-engine-e2e/actions/runs/51479715834) y [en paralelo con otros escenarios](https://github.com/manicho/remediation-engine-e2e/actions/runs/51480368715).

## Resultados de v1.0.1

Los 32 escenarios, incluidos S6 y S28, se ejecutaron el 2026-12-22 (UTC) con el motor en `11b9441`, el commit que lleva la versión 1.0.1. Pasaron 30 a la primera; los dos que fallaron se repitieron con el mismo motor y pasaron:

- **S14.** La consulta a OSV falló por red (`fetch failed`) y el motor se abstuvo con `ABSTAIN_REGISTRY_UNREACHABLE` en vez de proponer la subida minor. Es un fallo externo y el motor falló de forma segura. La consulta no se reintentaba; se corrigió después de la versión (ADR-033).
- **S27b.** El escenario esperaba un mensaje concreto, pero `publish` puede recibir el artefacto auténtico o el falsificado (ADR-032). Rechazó los resultados dinámicos falsificados. Se corrigió la expectativa del escenario, no el motor.

| Escenario | Qué comprueba | Ejecución |
| --- | --- | --- |
| S1 | PR without new findings | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50943123082) |
| S2 | PR adding two vulnerable dependencies (patch fixes) | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50943539866) |
| S2b | Major jump and out-of-range transitive abstain | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50943626143) |
| S2c | Transitive vulnerability fixed inside the declared range | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50943687560) |
| S3 | SQL injection fixed by the agent and verified | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50943165081) |
| S4 | SQL injection without an API key | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50943209399) |
| S5 | PR introducing XSS and a secret | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50943230083) |
| S6 | PR from a fork | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50946049665) |
| S7 | Dependency bot: detection only | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50943300513) |
| S8 | Push during the run: no publication on a stale SHA | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50943861837) |
| S9 | Combined fixes cause a test regression | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50944003528) |
| S10 | Invalid configuration on the base branch | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50943396228) |
| S11 | PR labelled remediation-engine:skip | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50943482274) |
| S12 | Closing the pull request cleans up the second one | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50944085641) |
| S13 | Build, typecheck and tests pass without access to any token | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50944270719) |
| S14 | Minor upgrade published because build and tests pass | [Correcto (repetido)](https://github.com/manicho/remediation-engine-e2e/actions/runs/50948432857) |
| S15 | Tests already failing: patch kept, minor dropped | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50944494179) |
| S16 | Limit of fixes, a declined query and a merged fix | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50944591404) |
| S17 | The provider rejects the API key | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50944665252) |
| S18 | GitHub App: the checks of the fixes run without approval | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50944753727) |
| S19 | GitHub App without credentials: nothing is published under another identity | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50944840555) |
| S20 | Quickstart of the README, from scratch | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50945022096) |
| S21 | Closing the pull request during the run: nothing is published | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50945066585) |
| S22 | A secret gitleaks does not report is not sent to the model | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50945169014) |
| S23 | Draft pull request: skipped until it is ready for review | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50945470839) |
| S24 | Tests longer than the time limit: the fix is not published | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50945443709) |
| S25 | The lockfile cannot be installed: the fix is not published | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50945535421) |
| S26 | Build and tests run with the Node.js version the project declares | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50945602536) |
| S27 | The tests replace the artifacts of the trusted jobs: nothing is published | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50945805323) |
| S27b | The tests replace the patches publish would apply: nothing is published | [Correcto (repetido)](https://github.com/manicho/remediation-engine-e2e/actions/runs/50948468956) |
| S27c | The tests forge the dynamic results: nothing is published | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50945969079) |
| S28 | A real pull request of Dependabot: detection only | [Correcto](https://github.com/manicho/remediation-engine-e2e/actions/runs/50946323637) |

- **Duración**: 137 segundos de reloj como máximo por escenario, sin contar la espera a Dependabot.
- **Coste de API**: 0,07 USD en toda la versión, según la estimación del motor (S3, S16 y S20). El límite era de 5 USD (D3).
- **B7**: la release de v1.0.1 se publicó el 2026-12-22 desde `ca52acb` ([ejecución](https://github.com/manicho/remediation-engine/actions/runs/50952011811)). El tag `v1` pasó de `f75d5ea` a `ca52acb` en el repositorio remoto, y la API marca v1.0.1 como la última release. El bundle de la release es idéntico a `dist/index.js` y su atestación se verifica con `gh attestation verify`. Queda pendiente el caso de una corrección de una línea antigua, que no debe mover `v1`: solo se podrá probar cuando exista v2.

## Resultados de v1.0.2

v1.0.2 solo añade al motor el reintento de la consulta a OSV (ADR-033). Los 32 escenarios, incluidos S6 y S28, se ejecutaron el 2026-12-22 con el motor en `57258cb`, el commit que lleva la versión 1.0.2, y pasaron todos a la primera:

[S1](https://github.com/manicho/remediation-engine-e2e/actions/runs/51183515590) · [S2](https://github.com/manicho/remediation-engine-e2e/actions/runs/51184142703) · [S2b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51184227193) · [S2c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51184305776) · [S3](https://github.com/manicho/remediation-engine-e2e/actions/runs/51183566157) · [S4](https://github.com/manicho/remediation-engine-e2e/actions/runs/51183618168) · [S5](https://github.com/manicho/remediation-engine-e2e/actions/runs/51183649026) · [S6](https://github.com/manicho/remediation-engine-e2e/actions/runs/51187311801) · [S7](https://github.com/manicho/remediation-engine-e2e/actions/runs/51183814503) · [S8](https://github.com/manicho/remediation-engine-e2e/actions/runs/51184525370) · [S9](https://github.com/manicho/remediation-engine-e2e/actions/runs/51184704566) · [S10](https://github.com/manicho/remediation-engine-e2e/actions/runs/51183937147) · [S11](https://github.com/manicho/remediation-engine-e2e/actions/runs/51184058231) · [S12](https://github.com/manicho/remediation-engine-e2e/actions/runs/51184801294) · [S13](https://github.com/manicho/remediation-engine-e2e/actions/runs/51185064366) · [S14](https://github.com/manicho/remediation-engine-e2e/actions/runs/51185155074) · [S15](https://github.com/manicho/remediation-engine-e2e/actions/runs/51185380316) · [S16](https://github.com/manicho/remediation-engine-e2e/actions/runs/51185461691) · [S17](https://github.com/manicho/remediation-engine-e2e/actions/runs/51185555970) · [S18](https://github.com/manicho/remediation-engine-e2e/actions/runs/51185668816) · [S19](https://github.com/manicho/remediation-engine-e2e/actions/runs/51185848909) · [S20](https://github.com/manicho/remediation-engine-e2e/actions/runs/51185945274) · [S21](https://github.com/manicho/remediation-engine-e2e/actions/runs/51186189104) · [S22](https://github.com/manicho/remediation-engine-e2e/actions/runs/51186270979) · [S23](https://github.com/manicho/remediation-engine-e2e/actions/runs/51186703591) · [S24](https://github.com/manicho/remediation-engine-e2e/actions/runs/51186510630) · [S25](https://github.com/manicho/remediation-engine-e2e/actions/runs/51186592306) · [S26](https://github.com/manicho/remediation-engine-e2e/actions/runs/51186670820) · [S27](https://github.com/manicho/remediation-engine-e2e/actions/runs/51186986472) · [S27b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51187105746) · [S27c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51187223590) · [S28](https://github.com/manicho/remediation-engine-e2e/actions/runs/51187590818)

- **Duración**: 177 segundos de reloj como máximo por escenario (S24, que espera a propósito al límite de tiempo), sin contar la espera a Dependabot.
- **Coste de API**: 0,07 USD, según la estimación del motor.

## Resultados de v1.1.0

v1.1.0 añade el conjunto de calidad ampliado, el reparto por clase de caso y el escalado (ADR-034, ADR-035), con tres escenarios nuevos:

- **S17b**: S17 con el reparto activado. Una clave rechazada detiene todas las peticiones.
- **S29**: reparto por clase.
- **S30**: escalado cuando el modelo barato no está disponible.

Los 35 escenarios, incluidos S6 y S28, se ejecutaron el 2026-12-23 con el motor en `3a272a3`, el commit que lleva la versión 1.1.0, y pasaron todos a la primera:

[S1](https://github.com/manicho/remediation-engine-e2e/actions/runs/51219922307) · [S2](https://github.com/manicho/remediation-engine-e2e/actions/runs/51220313667) · [S2b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51220377172) · [S2c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51220442416) · [S3](https://github.com/manicho/remediation-engine-e2e/actions/runs/51219960301) · [S4](https://github.com/manicho/remediation-engine-e2e/actions/runs/51219998426) · [S5](https://github.com/manicho/remediation-engine-e2e/actions/runs/51220024321) · [S6](https://github.com/manicho/remediation-engine-e2e/actions/runs/51223301110) · [S7](https://github.com/manicho/remediation-engine-e2e/actions/runs/51220535343) · [S8](https://github.com/manicho/remediation-engine-e2e/actions/runs/51221877887) · [S9](https://github.com/manicho/remediation-engine-e2e/actions/runs/51222013506) · [S10](https://github.com/manicho/remediation-engine-e2e/actions/runs/51220143521) · [S11](https://github.com/manicho/remediation-engine-e2e/actions/runs/51220216550) · [S12](https://github.com/manicho/remediation-engine-e2e/actions/runs/51221749690) · [S13](https://github.com/manicho/remediation-engine-e2e/actions/runs/51222171641) · [S14](https://github.com/manicho/remediation-engine-e2e/actions/runs/51222257875) · [S15](https://github.com/manicho/remediation-engine-e2e/actions/runs/51222331806) · [S16](https://github.com/manicho/remediation-engine-e2e/actions/runs/51220749704) · [S17](https://github.com/manicho/remediation-engine-e2e/actions/runs/51220824480) · [S17b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51220900207) · [S18](https://github.com/manicho/remediation-engine-e2e/actions/runs/51221448301) · [S19](https://github.com/manicho/remediation-engine-e2e/actions/runs/51221548248) · [S20](https://github.com/manicho/remediation-engine-e2e/actions/runs/51221388948) · [S21](https://github.com/manicho/remediation-engine-e2e/actions/runs/51221859780) · [S22](https://github.com/manicho/remediation-engine-e2e/actions/runs/51222398743) · [S23](https://github.com/manicho/remediation-engine-e2e/actions/runs/51222795380) · [S24](https://github.com/manicho/remediation-engine-e2e/actions/runs/51222621847) · [S25](https://github.com/manicho/remediation-engine-e2e/actions/runs/51222682811) · [S26](https://github.com/manicho/remediation-engine-e2e/actions/runs/51222767682) · [S27](https://github.com/manicho/remediation-engine-e2e/actions/runs/51222986442) · [S27b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51223079037) · [S27c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51223159188) · [S28](https://github.com/manicho/remediation-engine-e2e/actions/runs/51223376206) · [S29](https://github.com/manicho/remediation-engine-e2e/actions/runs/51221146283) · [S30](https://github.com/manicho/remediation-engine-e2e/actions/runs/51221219879)

- **Duración**: 153 segundos de reloj como máximo por escenario (S24, que espera a propósito al límite de tiempo), sin contar la espera a Dependabot.
- **Coste de API**: 0,09 USD en la ejecución completa, según la estimación del motor. En toda la versión, unos 2,85 USD de los 5 de D3. La mayor parte fueron las rondas de medición de ADR-034 y ADR-035 (1,54, 0,91 y 0,29 USD).

## Resultados de v1.2.0

v1.2.0 cambia los modelos por defecto (ADR-038), añade el bucle de mejora supervisada con su primera regla (ADR-040) y dice por qué falla el proveedor (ADR-041). Hay cuatro escenarios nuevos:

- **S31**: el reparto con sus valores por defecto.
- **S32**: el bucle, de un fallo conocido a un PR.
- **S33**: una propuesta que debilita el prompt se detiene antes de medirse.
- **S34**: un arreglo cerrado sin fusionar se convierte en un fallo sin su código.

Los 39 escenarios, incluidos S6 y S28, se ejecutaron el 2026-12-23 con el motor en `6704da4`, el último commit que cambia el motor. Pasaron 38 a la primera:

[S1](https://github.com/manicho/remediation-engine-e2e/actions/runs/51442829420) · [S2](https://github.com/manicho/remediation-engine-e2e/actions/runs/51443344119) · [S2b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51443434830) · [S2c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51443501749) · [S3](https://github.com/manicho/remediation-engine-e2e/actions/runs/51442876299) · [S4](https://github.com/manicho/remediation-engine-e2e/actions/runs/51442918723) · [S5](https://github.com/manicho/remediation-engine-e2e/actions/runs/51442948776) · [S6](https://github.com/manicho/remediation-engine-e2e/actions/runs/51447007936) · [S7](https://github.com/manicho/remediation-engine-e2e/actions/runs/51443099719) · [S8](https://github.com/manicho/remediation-engine-e2e/actions/runs/51443699100) · [S9](https://github.com/manicho/remediation-engine-e2e/actions/runs/51443869257) · [S10](https://github.com/manicho/remediation-engine-e2e/actions/runs/51443173673) · [S11](https://github.com/manicho/remediation-engine-e2e/actions/runs/51443265832) · [S12](https://github.com/manicho/remediation-engine-e2e/actions/runs/51443964173) · [S13](https://github.com/manicho/remediation-engine-e2e/actions/runs/51444129649) · [S14](https://github.com/manicho/remediation-engine-e2e/actions/runs/51444260862) · [S15](https://github.com/manicho/remediation-engine-e2e/actions/runs/51444457002) · [S16](https://github.com/manicho/remediation-engine-e2e/actions/runs/51444573079) · [S17](https://github.com/manicho/remediation-engine-e2e/actions/runs/51444659577) · [S17b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51444768262) · [S18](https://github.com/manicho/remediation-engine-e2e/actions/runs/51444872184) · [S19](https://github.com/manicho/remediation-engine-e2e/actions/runs/51445036558) · [S20](https://github.com/manicho/remediation-engine-e2e/actions/runs/51445191856) · [S21](https://github.com/manicho/remediation-engine-e2e/actions/runs/51445286813) · [S22](https://github.com/manicho/remediation-engine-e2e/actions/runs/51445436549) · [S23](https://github.com/manicho/remediation-engine-e2e/actions/runs/51445652722) · [S24](https://github.com/manicho/remediation-engine-e2e/actions/runs/51445621906) · [S25](https://github.com/manicho/remediation-engine-e2e/actions/runs/51445735262) · [S26](https://github.com/manicho/remediation-engine-e2e/actions/runs/51447802803) · [S27](https://github.com/manicho/remediation-engine-e2e/actions/runs/51446018269) · [S27b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51446101291) · [S27c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51446194729) · [S28](https://github.com/manicho/remediation-engine-e2e/actions/runs/51447225599) · [S29](https://github.com/manicho/remediation-engine-e2e/actions/runs/51446283828) · [S30](https://github.com/manicho/remediation-engine-e2e/actions/runs/51446438352) · [S31](https://github.com/manicho/remediation-engine-e2e/actions/runs/51446529459) · [S32](https://github.com/manicho/remediation-engine-e2e/actions/runs/51446584677) · [S33](https://github.com/manicho/remediation-engine-e2e/actions/runs/51446700796) · [S34](https://github.com/manicho/remediation-engine-e2e/actions/runs/51446904717)

**S26** falló en la [primera ejecución](https://github.com/manicho/remediation-engine-e2e/actions/runs/51445811837): GitHub respondió HTTP 403 a la descarga de gitleaks, también en los reintentos. Es un fallo externo y el motor falló de forma segura: el job terminó con error y no publicó nada. Se repitió con el mismo motor y pasó; el enlace de la lista es el de la repetición.

Hubo una ejecución completa anterior, con el motor en `c15a0e3`. Pasaron 33 escenarios y fallaron los seis que llamaron al modelo después de que la API key alcanzara el límite de gasto de su *workspace* (S20, S29–S32 y S34). El motor informaba mal de la causa; se corrigió (ADR-041) y se repitieron los 39.

- **Duración**: 139 segundos de reloj como máximo por escenario del motor (S24, que espera a propósito al límite de tiempo), sin contar la espera a Dependabot. El bucle de S32 tardó 182.
- **Coste de API**: 0,23 USD en la ejecución final, la mitad de ellos en S32. En toda la versión, unos 4,80 USD de los 5 de D3, según la estimación del motor: 2,50 en las mediciones de ADR-037 y ADR-038, 1,90 en la ronda del bucle y el resto en ensayos y escenarios.

## Resultados de v1.3.0

v1.3.0 registra si los arreglos fusionados se revirtieron (ADR-043) y reintenta durante más tiempo la descarga de los analizadores (ADR-042). Hay tres escenarios nuevos:

- **S35**: dos arreglos de dependencias fusionados y revertidos. El motor los vuelve a proponer en otro PR, y al cerrar el original constan ese cierre y las dos reversiones.
- **S36**: lo mismo con un arreglo de SQLi.
- **S37**: un arreglo de dependencias fusionado que se conserva.

Los 42 escenarios, incluidos S6 y S28, se ejecutaron el 2026-12-23 con el motor en `da26651`, el commit que lleva la versión 1.3.0. Pasaron 41 a la primera:

[S1](https://github.com/manicho/remediation-engine-e2e/actions/runs/51461636434) · [S2](https://github.com/manicho/remediation-engine-e2e/actions/runs/51462062768) · [S2b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51462148608) · [S2c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51462206878) · [S3](https://github.com/manicho/remediation-engine-e2e/actions/runs/51461674847) · [S4](https://github.com/manicho/remediation-engine-e2e/actions/runs/51461713142) · [S5](https://github.com/manicho/remediation-engine-e2e/actions/runs/51461739892) · [S6](https://github.com/manicho/remediation-engine-e2e/actions/runs/51466036331) · [S7](https://github.com/manicho/remediation-engine-e2e/actions/runs/51461814540) · [S8](https://github.com/manicho/remediation-engine-e2e/actions/runs/51462430810) · [S9](https://github.com/manicho/remediation-engine-e2e/actions/runs/51462550303) · [S10](https://github.com/manicho/remediation-engine-e2e/actions/runs/51461913346) · [S11](https://github.com/manicho/remediation-engine-e2e/actions/runs/51461997462) · [S12](https://github.com/manicho/remediation-engine-e2e/actions/runs/51462633265) · [S13](https://github.com/manicho/remediation-engine-e2e/actions/runs/51462807235) · [S14](https://github.com/manicho/remediation-engine-e2e/actions/runs/51462887560) · [S15](https://github.com/manicho/remediation-engine-e2e/actions/runs/51463071428) · [S16](https://github.com/manicho/remediation-engine-e2e/actions/runs/51463137111) · [S17](https://github.com/manicho/remediation-engine-e2e/actions/runs/51463218153) · [S17b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51463313106) · [S18](https://github.com/manicho/remediation-engine-e2e/actions/runs/51463485494) · [S19](https://github.com/manicho/remediation-engine-e2e/actions/runs/51463559779) · [S20](https://github.com/manicho/remediation-engine-e2e/actions/runs/51463687833) · [S21](https://github.com/manicho/remediation-engine-e2e/actions/runs/51463741302) · [S22](https://github.com/manicho/remediation-engine-e2e/actions/runs/51463910832) · [S23](https://github.com/manicho/remediation-engine-e2e/actions/runs/51464306660) · [S24](https://github.com/manicho/remediation-engine-e2e/actions/runs/51464136375) · [S25](https://github.com/manicho/remediation-engine-e2e/actions/runs/51464212283) · [S26](https://github.com/manicho/remediation-engine-e2e/actions/runs/51464277175) · [S27](https://github.com/manicho/remediation-engine-e2e/actions/runs/51464597636) · [S27b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51464678815) · [S27c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51464776563) · [S28](https://github.com/manicho/remediation-engine-e2e/actions/runs/51466452548) · [S29](https://github.com/manicho/remediation-engine-e2e/actions/runs/51464867264) · [S30](https://github.com/manicho/remediation-engine-e2e/actions/runs/51464941336) · [S31](https://github.com/manicho/remediation-engine-e2e/actions/runs/51465044575) · [S32](https://github.com/manicho/remediation-engine-e2e/actions/runs/51465094227) · [S33](https://github.com/manicho/remediation-engine-e2e/actions/runs/51465222473) · [S34](https://github.com/manicho/remediation-engine-e2e/actions/runs/51465365511) · [S35](https://github.com/manicho/remediation-engine-e2e/actions/runs/51470401072) · [S36](https://github.com/manicho/remediation-engine-e2e/actions/runs/51465483870) · [S37](https://github.com/manicho/remediation-engine-e2e/actions/runs/51465657259)

**S35** falló en la [primera ejecución](https://github.com/manicho/remediation-engine-e2e/pull/601): GitHub no creó ninguna ejecución para el evento `closed` del PR original, así que el motor no llegó a arrancar. Otros PRs cerrados en el mismo minuto sí tuvieron la suya. S28 había cambiado la rama `main` 15 segundos antes del cierre, y esa es la causa: GitHub puede no lanzar la ejecución si la rama base cambia antes de cerrar el PR ([ADR-029](ADR-029-pr-cerrado-durante-la-ejecucion.md)). Desde entonces, S28 se ejecuta solo, después de los demás. Se repitió con el mismo motor y pasó; el enlace de la lista es el de la repetición. El mismo escenario ya había pasado antes de fusionar el cambio.

- **Duración**: 135 segundos de reloj como máximo por escenario del motor (S16), sin contar la espera a Dependabot. El bucle de S32 tardó 190.
- **Coste de API**: 0,27 USD en la ejecución completa, 0,12 de ellos en S32. En toda la versión, 0,35 USD, según la estimación del motor. No hubo rondas del bucle ni mediciones de calidad.

## Resultados de v1.3.1

v1.3.1 retira los PRs de arreglo y las ramas que se quedan cuando GitHub no lanza la ejecución del cierre (ADR-044). Hay dos escenarios nuevos:

- **S38**: el PR original se cierra mientras se publican los arreglos, y el motor los retira (ADR-029).
- **S39**: el PR original se cierra con un conflicto y GitHub no lanza su limpieza. La ejecución de otro PR cierra el PR de arreglo y borra la rama.

Los 44 escenarios, incluidos S6 y S28, se ejecutaron el 2026-12-24 con el motor en `50e2a92`, el commit que lleva la versión 1.3.1. Pasaron todos a la primera:

[S1](https://github.com/manicho/remediation-engine-e2e/actions/runs/51559085179) · [S2](https://github.com/manicho/remediation-engine-e2e/actions/runs/51559532270) · [S2b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51559615761) · [S2c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51559674857) · [S3](https://github.com/manicho/remediation-engine-e2e/actions/runs/51559121206) · [S4](https://github.com/manicho/remediation-engine-e2e/actions/runs/51559160066) · [S5](https://github.com/manicho/remediation-engine-e2e/actions/runs/51559185789) · [S6](https://github.com/manicho/remediation-engine-e2e/actions/runs/51563848569) · [S7](https://github.com/manicho/remediation-engine-e2e/actions/runs/51559281198) · [S8](https://github.com/manicho/remediation-engine-e2e/actions/runs/51559903736) · [S9](https://github.com/manicho/remediation-engine-e2e/actions/runs/51560002926) · [S10](https://github.com/manicho/remediation-engine-e2e/actions/runs/51559387963) · [S11](https://github.com/manicho/remediation-engine-e2e/actions/runs/51559469401) · [S12](https://github.com/manicho/remediation-engine-e2e/actions/runs/51560084966) · [S13](https://github.com/manicho/remediation-engine-e2e/actions/runs/51560311989) · [S14](https://github.com/manicho/remediation-engine-e2e/actions/runs/51560388907) · [S15](https://github.com/manicho/remediation-engine-e2e/actions/runs/51560507435) · [S16](https://github.com/manicho/remediation-engine-e2e/actions/runs/51560573682) · [S17](https://github.com/manicho/remediation-engine-e2e/actions/runs/51560645551) · [S17b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51560730900) · [S18](https://github.com/manicho/remediation-engine-e2e/actions/runs/51560846789) · [S19](https://github.com/manicho/remediation-engine-e2e/actions/runs/51560993466) · [S20](https://github.com/manicho/remediation-engine-e2e/actions/runs/51561089110) · [S21](https://github.com/manicho/remediation-engine-e2e/actions/runs/51561278415) · [S22](https://github.com/manicho/remediation-engine-e2e/actions/runs/51561392493) · [S23](https://github.com/manicho/remediation-engine-e2e/actions/runs/51561649591) · [S24](https://github.com/manicho/remediation-engine-e2e/actions/runs/51561547081) · [S25](https://github.com/manicho/remediation-engine-e2e/actions/runs/51561619969) · [S26](https://github.com/manicho/remediation-engine-e2e/actions/runs/51561729974) · [S27](https://github.com/manicho/remediation-engine-e2e/actions/runs/51561977841) · [S27b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51562071335) · [S27c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51562166230) · [S28](https://github.com/manicho/remediation-engine-e2e/actions/runs/51566223948) · [S29](https://github.com/manicho/remediation-engine-e2e/actions/runs/51562259295) · [S30](https://github.com/manicho/remediation-engine-e2e/actions/runs/51562330762) · [S31](https://github.com/manicho/remediation-engine-e2e/actions/runs/51562409743) · [S32](https://github.com/manicho/remediation-engine-e2e/actions/runs/51562463998) · [S33](https://github.com/manicho/remediation-engine-e2e/actions/runs/51562695146) · [S34](https://github.com/manicho/remediation-engine-e2e/actions/runs/51562788434) · [S35](https://github.com/manicho/remediation-engine-e2e/actions/runs/51562886124) · [S36](https://github.com/manicho/remediation-engine-e2e/actions/runs/51562917000) · [S37](https://github.com/manicho/remediation-engine-e2e/actions/runs/51563095871) · [S38](https://github.com/manicho/remediation-engine-e2e/actions/runs/51563518230) · [S39](https://github.com/manicho/remediation-engine-e2e/actions/runs/51563748538)

Antes de fusionar, S39 no llegó a probar nada en su primera ejecución. Cambiaba la rama base sin crear un conflicto, y GitHub sí lanzó la limpieza. Lo más probable es que influyera la consulta del PR que hacen las ejecuciones paralelas al buscar restos. Desde entonces usa un conflicto.

- **Duración**: 185 segundos de reloj como máximo por escenario del motor (S38, que publica 24 arreglos), sin contar la espera a Dependabot ni los 10 minutos de margen de S39. El bucle de S32 tardó 198.
- **Coste de API**: unos 0,27 USD. Las ejecuciones del motor suman 0,15 según su estimación. S32 suma otros 0,12, tomados de la aceptación de v1.3.0, porque el bucle solo registra el gasto de su medición (0,05). No hubo otras llamadas al modelo en la versión.

## Resultados de v1.3.2

v1.3.2 corrige cuatro errores de lo que el motor informa o descarta. Tres salieron al probarlo con PRs antiguos de un proyecto grande: descartaba arreglos correctos si las pruebas eran lentas (ADR-017), no contaba los arreglos indirectos y no podía actualizar paquetes que se publican juntos (ADR-046). El cuarto es un `kept` equivocado en el registro de arreglos fusionados (ADR-045). Hay dos escenarios nuevos:

- **S40**: actualizar un paquete corrige también otros dos que trae, y el informe los cuenta.
- **S41**: una actualización que necesita otro paquete publicado segundos después.

Los 46 escenarios, incluidos S6 y S28, se ejecutaron entre el 25 y el 26 de diciembre de 2026 con el motor en `8e8910e`, el commit que lleva la versión 1.3.2. Pasaron todos a la primera:

[S1](https://github.com/manicho/remediation-engine-e2e/actions/runs/51881857526) · [S2](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882171411) · [S2b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882214947) · [S2c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882258527) · [S3](https://github.com/manicho/remediation-engine-e2e/actions/runs/51881881556) · [S4](https://github.com/manicho/remediation-engine-e2e/actions/runs/51881905346) · [S5](https://github.com/manicho/remediation-engine-e2e/actions/runs/51881918728) · [S6](https://github.com/manicho/remediation-engine-e2e/actions/runs/51885063200) · [S7](https://github.com/manicho/remediation-engine-e2e/actions/runs/51881964477) · [S8](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882378353) · [S9](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882421752) · [S10](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882072051) · [S11](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882120051) · [S12](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882471675) · [S13](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882619957) · [S14](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882667944) · [S15](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882749762) · [S16](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882795746) · [S17](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882908483) · [S17b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51882966004) · [S18](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883023158) · [S19](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883113231) · [S20](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883171264) · [S21](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883201843) · [S22](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883313959) · [S23](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883474337) · [S24](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883413453) · [S25](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883451662) · [S26](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883531211) · [S27](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883688656) · [S27b](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883745479) · [S27c](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883803579) · [S28](https://github.com/manicho/remediation-engine-e2e/actions/runs/51886448002) · [S29](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883852999) · [S30](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883897675) · [S31](https://github.com/manicho/remediation-engine-e2e/actions/runs/51883966346) · [S32](https://github.com/manicho/remediation-engine-e2e/actions/runs/51884017151) · [S33](https://github.com/manicho/remediation-engine-e2e/actions/runs/51884137190) · [S34](https://github.com/manicho/remediation-engine-e2e/actions/runs/51884192121) · [S35](https://github.com/manicho/remediation-engine-e2e/actions/runs/51884259232) · [S36](https://github.com/manicho/remediation-engine-e2e/actions/runs/51884326488) · [S37](https://github.com/manicho/remediation-engine-e2e/actions/runs/51884400954) · [S38](https://github.com/manicho/remediation-engine-e2e/actions/runs/51884572370) · [S39](https://github.com/manicho/remediation-engine-e2e/actions/runs/51884811102) · [S40](https://github.com/manicho/remediation-engine-e2e/actions/runs/51884933645) · [S41](https://github.com/manicho/remediation-engine-e2e/actions/runs/51885010964)

- **Sin escenario propio**: las pruebas lentas y el `kept` equivocado se cubren con pruebas unitarias.
- **Duración**: 183 segundos de reloj como máximo por escenario del motor (S38), sin contar la espera a Dependabot ni los 10 minutos de margen de S39. El bucle de S32 tardó 188.
- **Coste de API**: unos 0,27 USD. Las ejecuciones del motor suman 0,15 según su estimación. S32 suma otros 0,12, tomados de la aceptación de v1.3.0, porque el bucle solo registra el gasto de su medición (0,05). No hubo otras llamadas al modelo en la versión.

## Resultados de v1.4.0

v1.4.0 tiene en cuenta dos ajustes que el proyecto puede declarar: su script `typecheck` y el `min-release-age` de su `.npmrc` (ADR-047). Hay tres escenarios nuevos:

- **S42**: los tipos se comprueban con el script del proyecto, aunque `tsc --noEmit` fallaría con su `tsconfig.json` raíz.
- **S43**: un arreglo que rompe ese script se descarta.
- **S44**: el proyecto pide versiones más antiguas que la configuración. El motor arregla la dependencia que cumple el plazo y se abstiene con la otra, aunque esté en `min-release-age-exclude`.

Los 49 escenarios, incluidos S6 y S28, se ejecutaron el 2026-12-26 con el motor en `4a86581`, el commit que lleva la versión 1.4.0. Pasaron todos a la primera:

[S1](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038325295) · [S2](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038342151) · [S2b](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038360053) · [S2c](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038377944) · [S3](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038450407) · [S4](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038590274) · [S5](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038671483) · [S6](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038726542) · [S7](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038789849) · [S8](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038966942) · [S9](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038878082) · [S10](https://github.com/manicho/remediation-engine-e2e/actions/runs/52038954508) · [S11](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039072783) · [S12](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039116594) · [S13](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039160635) · [S14](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039211162) · [S15](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039261764) · [S16](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039410222) · [S17](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039435152) · [S17b](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039493981) · [S18](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039548963) · [S19](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039653468) · [S20](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039701581) · [S21](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039805024) · [S22](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039860728) · [S23](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039981077) · [S24](https://github.com/manicho/remediation-engine-e2e/actions/runs/52039963350) · [S25](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040015855) · [S26](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040062176) · [S27](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040228043) · [S27b](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040279806) · [S27c](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040329361) · [S28](https://github.com/manicho/remediation-engine-e2e/actions/runs/52042948092) · [S29](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040381546) · [S30](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040447954) · [S31](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040494008) · [S32](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040543747) · [S33](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040644087) · [S34](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040712673) · [S35](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040763051) · [S36](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040836898) · [S37](https://github.com/manicho/remediation-engine-e2e/actions/runs/52040927644) · [S38](https://github.com/manicho/remediation-engine-e2e/actions/runs/52041081029) · [S39](https://github.com/manicho/remediation-engine-e2e/actions/runs/52041279604) · [S40](https://github.com/manicho/remediation-engine-e2e/actions/runs/52041307163) · [S41](https://github.com/manicho/remediation-engine-e2e/actions/runs/52041430986) · [S42](https://github.com/manicho/remediation-engine-e2e/actions/runs/52041537579) · [S43](https://github.com/manicho/remediation-engine-e2e/actions/runs/52041590460) · [S44](https://github.com/manicho/remediation-engine-e2e/actions/runs/52041702225)

- **Sin escenario propio**: que un `min-release-age` menor no relaje la configuración, y el límite del margen de los paquetes hermanos. Los cubren pruebas unitarias, y lo primero también una de integración.
- **Réplica privada**: antes de fusionar se repitieron 3 PRs. Las decisiones y los arreglos fueron los mismos que con v1.3.2, y ninguna de las 38 versiones añadidas tenía menos de los 7 días que pide el proyecto. Todas eran más antiguas, así que allí el ajuste no llegó a bloquear nada.
- **Duración**: 183 segundos de reloj como máximo por escenario del motor (S38), sin contar la espera a Dependabot ni los 10 minutos de margen de S39. El bucle de S32 tardó 189.
- **Coste de API**: unos 0,27 USD. Las ejecuciones del motor suman 0,15 según su estimación. S32 suma otros 0,12, tomados de la aceptación de v1.3.0, porque el bucle solo registra el gasto de su medición. No hubo otras llamadas al modelo en la versión.

## Resultados de v1.4.1

v1.4.1 marca V9 como `Not Applicable` (`NO_TSCONFIG`) cuando el `tsconfig.json` raíz no tiene archivos que comprobar (ADR-047). Hay un escenario nuevo:

- **S45**: un proyecto con `"files": []` y sin script `typecheck`. V9 no se aplica y el arreglo se publica.

Los 50 escenarios, incluidos S6 y S28, se ejecutaron entre el 2026-12-26 y el 2026-12-27 con el motor en `7d5099f`, el commit que lleva la versión 1.4.1. Pasaron 47 a la primera. S39, S41 y S43 pasaron al repetirlos sobre el mismo commit, sin cambiar nada:

[S1](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047329708) · [S2](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047344993) · [S2b](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047359179) · [S2c](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047373267) · [S3](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047429004) · [S4](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047584170) · [S5](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047623631) · [S6](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047669827) · [S7](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047745299) · [S8](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047919606) · [S9](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047868149) · [S10](https://github.com/manicho/remediation-engine-e2e/actions/runs/52047909588) · [S11](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048025269) · [S12](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048071787) · [S13](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048118233) · [S14](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048157310) · [S15](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048208643) · [S16](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048331045) · [S17](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048377245) · [S17b](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048428038) · [S18](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048481609) · [S19](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048581554) · [S20](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048627272) · [S21](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048708383) · [S22](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048772563) · [S23](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048935932) · [S24](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048875024) · [S25](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048919404) · [S26](https://github.com/manicho/remediation-engine-e2e/actions/runs/52048973965) · [S27](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049096580) · [S27b](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049150752) · [S27c](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049202800) · [S28](https://github.com/manicho/remediation-engine-e2e/actions/runs/52054392270) · [S29](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049248230) · [S30](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049335984) · [S31](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049383899) · [S32](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049451775) · [S33](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049490046) · [S34](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049620504) · [S35](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049672961) · [S36](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049692236) · [S37](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049760581) · [S38](https://github.com/manicho/remediation-engine-e2e/actions/runs/52049997030) · [S39](https://github.com/manicho/remediation-engine-e2e/actions/runs/52096362727) · [S40](https://github.com/manicho/remediation-engine-e2e/actions/runs/52050233588) · [S41](https://github.com/manicho/remediation-engine-e2e/actions/runs/52096420184) · [S42](https://github.com/manicho/remediation-engine-e2e/actions/runs/52050431689) · [S43](https://github.com/manicho/remediation-engine-e2e/actions/runs/52096437502) · [S44](https://github.com/manicho/remediation-engine-e2e/actions/runs/52051112346) · [S45](https://github.com/manicho/remediation-engine-e2e/actions/runs/52052080459)

Ninguno de los tres fallos vino del motor:

- **S39 y S43**: se cortó la conexión con la API de GitHub de la máquina que lanza las pruebas (`connection reset by peer`). El arnés no pudo crear un PR en S39 ni una rama en S43.
- **S41**: [la ejecución](https://github.com/manicho/remediation-engine-e2e/actions/runs/52050346959) terminó bien y publicó el arreglo verificado, pero el arnés no pudo descargar el resultado, que sí existe. La causa probable es el mismo corte. No se puede confirmar, porque el arnés no guarda el error de descarga.

Otros datos:

- **Réplica privada**: antes de fusionar se repitió 1 PR, cuyo `tsconfig.json` raíz tiene `"files": []`. V9 pasó a `Not Applicable`, V8 y V10 siguieron en `Passed`, y las decisiones y los arreglos no cambiaron.
- **Duración**: 176 segundos de reloj como máximo por escenario del motor (S38), sin contar la espera a Dependabot ni los 10 minutos de margen de S39. El bucle de S32 tardó 163.
- **Coste de API**: unos 0,27 USD. Las ejecuciones del motor suman 0,15 según su estimación. S32 suma otros 0,12, tomados de la aceptación de v1.3.0, porque el bucle solo registra el gasto de su medición. La repetición de los tres escenarios no llamó al modelo.
