# ADR-007: Estrategia de verificación y verificador de parametrización

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D11 (D8 para los descartes)

## Contexto

El producto no puede afirmar una corrección sin evidencia reproducible (objetivo O2). Las remediaciones del agente, además, pueden ser incorrectas o intentar «engañar» a la regla de detección (amenaza T3). Parte de la verificación exige ejecutar código no confiable (ADR-002).

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| Confiar en la confianza declarada del modelo | La confianza del modelo nunca es criterio (P2). |
| Solo re-ejecutar el analizador | Un patch que oculta el patrón pasaría; hace falta V4. |
| Aislar y ejecutar tests por cada remediación | Coste de minutos; queda como evolución. |

## Decisión

Matriz de verificaciones V1–V11 con estados `Passed`, `Failed`, `Not Run`, `Not Applicable` y siempre un `reasonCode`:

| # | Verificación | Job |
|---|---|---|
| V1 | Integridad: el patch aplica limpio sobre el SHA head analizado | `verify-static` |
| V2 | Alcance (archivos, líneas, imports, firmas; hosts `resolved` permitidos) | `verify-static` |
| V3 | Validez sintáctica (compilador de TypeScript) | `verify-static` |
| V4 | Equivalencia de parametrización (verificador propio, solo SQLi) | `verify-static` |
| V5 | Resolución del lockfile sin ejecutar scripts | `verify-static` |
| V6 | Revalidación: el hallazgo original ya no aparece | `verify-static` |
| V7 | Regresión de seguridad: ningún hallazgo nuevo en categorías soportadas | `verify-static` |
| V8–V10 | Instalación y build, typecheck, tests | `verify-dynamic` |
| V11 | Trazabilidad: el informe se genera solo desde registros de verificación | `publish` |

**Regla R (dinámicas):** `Not Run` es aceptable y se declara, salvo en saltos minor; una regresión (pasaba sin patch y falla con él) bloquea siempre; el baseline solo se ejecuta si la versión parcheada falla; los tests corren una vez sobre el conjunto de remediaciones y una regresión conjunta descarta todas (`DISCARD_COMBINED_REGRESSION`, «regresión no aislada»).

V4 es un verificador determinista propio que exige la forma canónica parametrizada de la consulta. Se recomienda (🟡) que solo la llamada objetivo pueda cambiar (diff de AST).

## Consecuencias

- Ninguna remediación se publica sin V1–V7 `Passed`.
- Verificación robusta frente a propuestas del modelo, a costa de más jobs y de mantener el verificador V4 con una tabla de casos positivos y negativos.
- La verificación dinámica puede degradar pero no falsificar a favor (ADR-002).
- El aislamiento por remediación queda como evolución futura.
