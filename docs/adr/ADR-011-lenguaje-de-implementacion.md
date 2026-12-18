# ADR-011: Lenguaje de implementación

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D17

## Contexto

Remediar SQLi exige extraer regiones de código y comprobar sintaxis y equivalencia de parametrización sobre JavaScript/TypeScript con alta fidelidad. El motor, además, forma parte de la cadena de suministro de los repositorios que protege.

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| Go | Sin la API oficial del compilador de TypeScript; AST de menor fidelidad. |
| Python | Ídem; además, otro runtime en los runners. |
| **TypeScript sobre Node.js LTS** | **Elegida.** |

## Decisión

**TypeScript `strict` sobre Node.js LTS**, usando la **API oficial del compilador de TypeScript** para V3, V4 y la extracción de regiones. Un único paquete con módulos internos cuyos límites se fuerzan por lint, y un único artefacto invocado en distintos modos. Disciplina de supply chain: pocas dependencias npm, lockfile, bundle cerrado, autoanálisis del repositorio en CI (OSV-Scanner y gitleaks).

## Concreciones 🟡 tomadas en M0

Las librerías concretas eran recomendaciones de diseño, no decisiones. En M0 se concretó:

| Tema | Concreción | Motivo |
|---|---|---|
| Versión de TypeScript | **6.0.x** (`~6.0.3`), no 7.x | TypeScript 7 (port nativo) no expone la API JavaScript clásica (`main`/`types` ausentes en el paquete) que exigen V3/V4, y `typescript-eslint` limita su peer a `<6.1.0`. Reevaluar cuando la API de TypeScript 7 sea estable y esté soportada por el tooling. |
| Node | 24 (`.nvmrc`, `engines.node >=24`) | Coincide con `runs.using: node24` de la action. |
| Módulos | `type: module` (ESM); bundle ESM con esbuild | Node 24 ejecuta la action en ESM. |
| Límites entre módulos | **`eslint-plugin-boundaries`** (v7, regla `boundaries/dependencies`), grafo de dependencias de §12 | Opción 1 de las dos recomendadas en §11.1 (la otra era `dependency-cruiser`). |
| Resolución de imports | Los imports relativos usan **extensión `.ts` explícita** (`allowImportingTsExtensions`); una regla `no-restricted-imports` prohíbe los que no la llevan | El plugin solo resuelve imports con extensión: sin ella, una violación pasaría sin ser detectada (falso negativo). Se verificó con violaciones deliberadas. |
| Módulo `shared` | Importable por todos los módulos salvo `domain` | §12 indica que `domain` no depende de nada; `shared` agrupa utilidades transversales. |
| Pruebas | Vitest; esquemas validados con Ajv (draft 2020-12, modo estricto) como dependencia de desarrollo | Ajv pasará a dependencia de ejecución cuando los consumidores validen artefactos (M1). |
| Formato | Prettier | — |
| Dependencias de ejecución | **Ninguna** en M0 | Mínimo de dependencias; `@actions/core`, Octokit, etc. se añadirán cuando se necesiten. |
| Comprobaciones de CI | Scripts propios sin dependencias (`scripts/check-*.mjs`) para Conventional Commits, DCO, correos, licencias, README y `dist/`, en lugar de `commitlint` | Reduce la superficie de supply chain propia (T9). |
| Scripts de instalación | `npm ci --ignore-scripts` | esbuild funciona sin su `postinstall` (el binario llega como dependencia opcional por plataforma). |

## Consecuencias

- AST de máxima fidelidad y un solo lenguaje para motor, verificadores y esquemas.
- La disciplina de dependencias exige revisar cada actualización y mantener el autoanálisis.
- La fijación a TypeScript 6.x es una deuda explícita a revisar.
