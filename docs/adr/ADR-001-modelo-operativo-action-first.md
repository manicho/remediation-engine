# ADR-001: Modelo operativo Action-first

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D1 (también D2, D3, D4 en lo que delimitan el alcance)

## Contexto

El producto debe analizar Pull Requests, remediar y verificar sin que el proyecto opere infraestructura propia. Ejecutar código no confiable de un PR exige aislamiento; construir y mantener un sandbox propio es costoso y arriesgado para un proyecto open source con coste fijo mínimo como objetivo (O4).

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| **A. Action-first** (ejecutar en runners efímeros de GitHub Actions del repo analizado) | **Elegida.** |
| B. GitHub App autoalojada con sandbox propio | Coste fijo, sandbox propio, superficie de ataque y operación continua. |
| C. Híbrido App + runners | Complejidad prematura; se deja como evolución (el núcleo debe ser agnóstico al runner). |
| D. SaaS gestionado | Coste, custodia de código de terceros y de secretos. |

## Decisión

El motor se ejecuta en **runners efímeros de GitHub Actions del repositorio analizado**, con jobs separados por nivel de confianza (ADR-002). Alcance asociado:

- **D2:** los PRs de ramas del mismo repositorio reciben el flujo completo; los PRs de forks solo detección e informe (sin secretos ni remediación).
- **D3:** ecosistema analizado = JavaScript/TypeScript con npm (`package-lock.json`).
- **D4:** solo se remedian los hallazgos **introducidos por el PR** (delta frente a la base); la deuda preexistente se informa como resumen secundario.

El núcleo se diseña con una frontera de ejecución (`execution`) para que un plano de control con GitHub App (opción C) pueda añadirse más adelante sin tocar el dominio.

## Consecuencias

- No hay servidor, base de datos ni sandbox propios; coste operativo mínimo.
- Acoplamiento a GitHub Actions y a sus límites (retención, minutos, permisos).
- Los forks no pueden recibir remediación: sin `workflow_run` ni `pull_request_target`.
- El doble análisis (merge-base y head) es necesario para calcular el delta.
