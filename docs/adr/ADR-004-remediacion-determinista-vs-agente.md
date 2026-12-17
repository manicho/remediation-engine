# ADR-004: Remediación determinista frente a agente

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D5, D7, D8

## Contexto

Las categorías remediables tienen naturaleza distinta: actualizar una dependencia es un cálculo con reglas claras; reescribir una consulta SQL requiere entender el código. Usar un modelo para todo aumenta coste y riesgo; no usarlo nunca impediría validar el contrato de agente que Fase B necesitará.

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| Todo determinista | No valida el Agent Provider, que Fase B requerirá. |
| Todo con agente | Coste y riesgo innecesarios en dependencias. |
| Codemod primero y agente como respaldo para SQLi | Posible evolución, no MVP. |
| Depender de la remediación guiada de OSV-Scanner | Experimental. |

## Decisión

- **Dependencias:** envoltorio determinista propio sobre el CLI de npm (`--package-lock-only --ignore-scripts`, `--before` para la antigüedad mínima), en un job sin secretos, sin LLM. Solo directas, y transitivas únicamente por actualización del lockfile dentro de rangos declarados (sin tocar `package.json` ni `overrides`).
- **SQLi:** solo el patrón concatenación o template literal en `query`/`execute` de `pg` y `mysql2` → consulta parametrizada, mediante el `AgentProvider`.
- **XSS, command injection, path traversal y secretos:** solo detección.
- Ambos métodos implementan el mismo contrato interno `Remediator`, que produce un `Patch`.
- **Políticas (D8):** P1 dependencias (versión mínima corregida; patch automático; minor solo sin parche, paquete ≥ 1.0 y V8/V10 `Passed`; major nunca; 0.x minor = major; antigüedad mínima 3 días), P2 SQLi (solo reglas con `remediable: true`; abstención ante identificadores, múltiples sentencias o consulta construida en otro lugar; ≤ 30 líneas; ≤ 5 por PR; la confianza del modelo nunca es criterio) y P3 (una verificación obligatoria `Failed`/`Not Run` descarta esa remediación; sin PR vacío; nunca auto-merge).

## Consecuencias

- Postura conservadora: más abstenciones, con códigos estables y explicados.
- El contrato de agente se valida de punta a punta en el MVP con una sola clase de código.
- Mantenimiento de dos remediadores con verificaciones distintas.
