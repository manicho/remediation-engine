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
