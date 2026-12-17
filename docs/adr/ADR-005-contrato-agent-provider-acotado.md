# ADR-005: Contrato Agent Provider acotado y sin herramientas

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D9 (también D21: `ABSTAIN_SECRET_IN_CONTEXT`)

## Contexto

El código que se envía al modelo es no confiable (riesgo de prompt injection, T2) y puede contener secretos. Un agente con acceso al workspace ampliaría enormemente la superficie de ataque y de fuga.

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| Agente con workspace y herramientas de edición/ejecución | Superficie de ataque y de fuga excesivas; incompatible con `propose` sin checkout. |
| Herramientas de solo lectura | Evolución posible (D9, opción iii), no MVP. |
| **Propuesta acotada sin herramientas** | **Elegida.** |

## Decisión

El motor construye un contexto mínimo (región de la función afectada, imports, el hallazgo, el `patternId`, restricciones de P2 y una plantilla de prompt versionada). El proveedor devuelve **una propuesta estructurada de reemplazo de región o `declined`** (→ `ABSTAIN_AGENT_DECLINED`). El motor valida, aplica y calcula el diff. El job `propose` tiene la clave del modelo pero ni checkout ni token de escritura.

Garantías adicionales:

- Nunca se envía al modelo una región que solape un hallazgo de gitleaks (`ABSTAIN_SECRET_IN_CONTEXT`).
- La salida debe cumplir un esquema; ante salida inválida, un único reintento y luego `ABSTAIN_AGENT_INVALID_OUTPUT`.
- La propuesta nunca se publica sin pasar V1–V7 (incluida la equivalencia de parametrización, V4).

## Consecuencias

- Seguridad estructural a cambio de menor capacidad del agente (sin exploración del repositorio).
- El contrato es independiente del proveedor, lo que permite añadir adaptadores (ADR-006) sin tocar dominio ni verificación.
- Las propuestas inválidas o maliciosas se descartan por verificación determinista.
