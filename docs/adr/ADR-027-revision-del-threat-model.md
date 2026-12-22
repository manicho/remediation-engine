# ADR-027 — Revisión del threat model antes de v1.0.0

- **Estado**: Aceptada
- **Fecha**: 2026-12-20
- **Relacionadas**: ADR-002, ADR-007, ADR-017, ADR-025; §18 de la especificación

## Contexto

M5 exige contrastar §18 y ADR-017 con la implementación. La revisión encontró dos fallos, ambos corregidos, y un dato falso en el informe.

## Fallos encontrados

### El `.npmrc` del PR ejecutaba código en los jobs de confianza (T17)

`analyze` y `verify-static` ejecutan npm sobre los manifiestos del PR con `--ignore-scripts`. No bastaba. El `.npmrc` del proyecto puede indicar con `git=` qué programa usa npm para las dependencias git, y npm lo lanza. Se reprodujo con npm 11.21.3, el de los runners, y con npm 12 si el `.npmrc` añade `allow-git=all`.

El impacto era que quien controla esos jobs controla los hashes que `publish` da por buenos, y por tanto los parches. No daba acceso a la API key, que está en otro job. Afectaba solo a PRs del propio repositorio: los de forks y bots no llegan a construir parches.

Corrección, en `src/execution/npm.ts`, único punto desde el que los jobs de confianza lanzan npm:

- `--allow-git=none` siempre. También evita que npm se ejecute dentro del repositorio clonado de una dependencia git.
- Mientras npm se ejecuta, el `.npmrc` del proyecto se aparta. Solo se conservan las líneas de una lista cerrada: `legacy-peer-deps`, `strict-peer-deps`, `install-links`, `prefer-dedupe` y los registros `https` de un *scope*.
- `--workspaces=false`, para que no se lea el `.npmrc` de un directorio superior.
- `analyze` fija Node 24 igual que `verify-static`. Antes usaba el npm preinstalado en el runner, que podía no conocer `allow-git`.

### Un PR podía silenciar sus propios hallazgos (T18)

Los analizadores obedecían a comentarios y ficheros del código analizado: `nosemgrep`, `.semgrepignore`, `gitleaks:allow`, `.gitleaks.toml`, `.gitleaksignore` y `osv-scanner.toml`. Un PR podía ocultar una inyección o un secreto sin que el informe lo dijera, contra el principio de que la política viene de la rama base (T5).

Ahora se ignoran todos. Para excluir rutas está `paths.exclude`, que se lee de la rama base.

### Los minutos de Actions eran siempre cero (RF-27)

El informe mostraba «0.0 Actions minutes». Ahora cada job comunica cuánto tardó el motor y `publish` suma los minutos, redondeados hacia arriba por job. Es una estimación: no incluye la preparación del job, y el recuento exacto de GitHub exigiría el permiso `actions: read`.

## Resultado por amenaza

| ID | Estado | Evidencia |
|---|---|---|
| T1 | Mitigada | Prueba del workflow (permisos, secretos, `persist-credentials`); S13 comprueba que los tests no ven tokens. |
| T2 | Mitigada | Sin herramientas, salida con esquema; casos con inyección de prompt en el conjunto de calidad. |
| T3 | Mitigada | V4 y V7; casos negativos. |
| T4 | Aceptada | El código del PR puede falsificar un `Passed`. No puede cambiar parches. |
| T5 | Mitigada | S10; configuración desde la base. Completada con T18. |
| T6 | **Aceptada** | Inherente a Actions: quien escribe en el repositorio puede leer sus secretos. Clave dedicada y con gasto limitado. Vale también para la clave de la App. |
| T7 | Mitigada | S6. |
| T8 | Mitigada | SHA-256 en `tools.lock.json`; prueba con hash incorrecto. |
| T9 | Mitigada en parte | Lockfile, OSV en CI, bundle reproducible y atestado (ADR-026). Queda el riesgo de una dependencia comprometida antes de detectarse. |
| T10 | Mitigada | Hosts permitidos (V2) y T17. |
| T11 | Mitigada | `SKIP_REMEDIATION_BRANCH`; con App, los eventos propios no registran desenlaces (ADR-025). |
| T12 | Mitigada | S5; enmascarado; `ABSTAIN_SECRET_IN_CONTEXT`. |
| T13 | Mitigada | S2 (commit manual no sobrescrito). |
| T14 | Mitigada | Topes de §25.4; S16 comprueba el límite por PR. |
| T15 | Mitigada | S8. |
| T16 | Mitigada | Hashes como salidas de job, sin cachés (ADR-017). Ataque real ejecutado en v1.0.1 (S27, ADR-032): el artefacto falsificado llegó a `publish` y lo rechazó el hash. |
| T17 | Mitigada | Prueba de integración con npm real y un programa trampa, que falla con el código anterior. |
| T18 | Mitigada | Prueba de integración con los tres analizadores reales. |
| T19 | Mitigada | Clave de la App: solo la recibe la action que crea el token; token limitado al repositorio y a dos permisos; fallo cerrado (ADR-025). Es de larga duración. |

Ninguna amenaza queda abierta sin mitigación o aceptación explícita.

## Consecuencias

- Un proyecto cuyo arreglo obligue a npm a resolver una dependencia git recibe una abstención.
- Un falso positivo no se puede silenciar con un comentario. Como solo se informa de lo que introduce cada PR y los hallazgos no bloquean, no se repite en PRs posteriores.
- `verify-dynamic` sí usa el `.npmrc` del proyecto: ejecuta código del PR por diseño y no tiene nada que proteger.
