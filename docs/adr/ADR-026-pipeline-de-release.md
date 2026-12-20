# ADR-026 — Pipeline de release

- **Estado**: Aceptada
- **Fecha**: 2026-12-20
- **Relacionadas**: ADR-001, ADR-011, ADR-015; R-13, R-14

## Contexto

Los adoptantes ejecutan el workflow reutilizable y `dist/index.js` directamente desde este repositorio, en el commit que fijan. La release debe demostrar que ese bundle es el que produce el código de ese commit.

## Decisión

Subir un tag `vX.Y.Z` lanza `release.yml`, con tres jobs separados por permisos:

1. **`build`** (`contents: read`): comprueba que el commit está en `main`, que el tag coincide con `package.json` y que `CHANGELOG.md` tiene notas de esa versión. Ejecuta los tests, regenera el bundle y exige que sea idéntico al versionado.
2. **`attest`** (`id-token`, `attestations`): atesta con `actions/attest` la procedencia del `dist/index.js` versionado. No ejecuta código del repositorio.
3. **`publish`** (`contents: write`): crea la release como borrador con el bundle adjunto, la publica y mueve el tag mayor. No instala dependencias.

Lanzado a mano, el workflow es un ensayo: construye y atesta, pero no publica.

- **Tag mayor**: `v1` apunta a la última `v1.x.y`. No tiene release propia, para que siga siendo compatible con las releases inmutables de GitHub. Un parche de una línea anterior no lo mueve hacia atrás.
- **Fijado**: se recomienda usar el SHA de la release. `v1` es una comodidad, y quien lo usa confía en cada versión futura.
- **Notas**: se extraen de `CHANGELOG.md`. Si no hay sección, la release falla.

## Alternativas

- **Crear el tag desde el workflow**: haría falta dar a un disparo manual el poder de publicar. Con el tag, la acción que publica es explícita.
- **Construir `dist/` solo en la release**: impediría usar o revisar un commit cualquiera y que cada PR compruebe el bundle.
- **Firmar con una clave propia**: añade un secreto que custodiar. La atestación usa la identidad del workflow.

## Consecuencias y límites

- Verificación: `gh attestation verify dist/index.js --repo manicho/remediation-engine`.
- La atestación cubre el bundle, no el resto del repositorio. Lo demás queda fijado por el SHA del commit.
- GitHub no comprueba la atestación al ejecutar el workflow: es una comprobación manual de quien lo adopta.
