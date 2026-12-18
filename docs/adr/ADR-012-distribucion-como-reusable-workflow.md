# ADR-012: Distribución como reusable workflow

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D18

## Contexto

El producto debe instalarse con el mínimo de pasos, ejecutar jobs separados por confianza (ADR-002) y no requerir infraestructura. Las actions de Node 20 se retiran de Actions en septiembre de 2026.

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| Docker container action | Arranque más lento, imagen que mantener; no necesaria para un bundle JS. |
| Una única action compuesta sin workflow reutilizable | No puede definir los jobs con permisos distintos. |
| **Reusable workflow (`workflow_call`) + JavaScript action `node24`** | **Elegida.** |

## Decisión

- **Reusable workflow** que define los jobs; cada job invoca la misma **JavaScript action** (`runs.using: node24`) con un `mode` distinto.
- Binarios externos (Opengrep, OSV-Scanner, gitleaks) con **versión fijada** y SHA-256 verificado contra sumas incluidas en cada release del motor; descarga con caché; si no coincide, el job falla.
- `verify-dynamic` usa el Node del proyecto analizado mediante `setup-node`.
- Releases semver con tag mayor móvil; la documentación recomienda fijar por SHA. Bundle construido en el CI del proyecto, con atestación cuando el plan lo permita.
- Instalación: un workflow plantilla de unas 15 líneas y activar *Allow GitHub Actions to create and approve pull requests*; clave de API, archivo de configuración y modo App son opcionales. Solo runners Linux x64. Marketplace opcional.

## Concreciones 🟡 tomadas en M0

- **`dist/` se versiona en git** (el motor se consume como action desde el repositorio) y el CI falla si no coincide con una compilación limpia (`npm run check:dist`).
- Bundle único `dist/index.js`, ESM, `platform: node`, `target: node24`, sin sourcemaps ni comentarios de licencia, para que la compilación sea determinista.
- `action.yml` define el input `mode`; el bundle de M0 despacha los seis modos como no-op. Un job de CI ejecuta la action local en cada modo y comprueba que un modo inválido falla.
- En CI, gitleaks (8.30.1) y OSV-Scanner (2.8.0) se descargan por versión fija y se verifican con SHA-256 antes de ejecutarse; las actions de terceros se fijan por SHA de commit.

## Consecuencias

- Instalación en dos pasos obligatorios; el adoptante debe fijar la versión por SHA para máxima seguridad.
- Dependencia de la disponibilidad de las releases upstream de las herramientas.
- El bundle es parte del producto y debe revisarse y atestarse como tal.
- Riesgo R-14 resuelto en M1 con `job.workflow_repository` / `job.workflow_sha`; ver [ADR-015](ADR-015-concreciones-de-m1-deteccion.md).
