# Seguridad y privacidad

El análisis completo está en el [threat model](MVP-IMPLEMENTATION.md#18-seguridad-privacidad-y-threat-model) y su [revisión antes de v1.0.0](adr/ADR-027-revision-del-threat-model.md).

## Separación de jobs

| Job | Código del PR | API key | Escritura en el repositorio |
| --- | --- | --- | --- |
| `analyze` | Lo lee como datos | No | No |
| `propose` | No lo descarga | Sí | No |
| `verify-static` | Lo lee como datos | No | No |
| `verify-dynamic` | **Lo ejecuta** | No | No |
| `publish`, `cleanup` | No lo descargan; leen por la API, como texto, los archivos que cambia un arreglo | No | Sí |

- `publish` solo acepta parches cuyo SHA-256 registró un job de confianza antes de que se ejecutara código del PR.
- Los jobs de confianza ejecutan npm sin scripts, sin dependencias git y sin las opciones del `.npmrc` del PR que podrían lanzar programas.
- Los analizadores externos se descargan con versión y SHA-256 fijados.

## Qué sale de GitHub

| Destino | Datos |
| --- | --- |
| Anthropic | La función con la inyección y los imports de su archivo. Nada si gitleaks o el detector propio del motor encuentran un posible secreto en ellos ([ADR-031](adr/ADR-031-detector-propio-de-secretos.md), [límites de la detección](limitaciones.md)). El modelo por defecto exige que tu organización de Anthropic retenga los datos 30 días ([cómo fijar otro](configuracion.md#modelo-y-retención-de-datos)). |
| OSV.dev | Nombres y versiones de paquetes. |
| Registro npm | Nombres de paquetes. |

`verify-dynamic` ejecuta tu instalación, tu build y tus tests, que pueden conectarse a donde quieran.

## Riesgos que debes conocer

- **Quien puede escribir en el repositorio puede leer sus secretos de Actions**, también la API key y la clave de la App. Es propio de GitHub Actions. Usa una API key exclusiva, con límite de gasto, e instala la App solo donde haga falta.
- **El código de un PR puede falsificar el resultado de sus tests.** No puede cambiar los parches, pero un `Passed` de build o tests no sustituye a la revisión.
- **Un arreglo de SQLi puede ser incorrecto** si el valor interpolado es un fragmento de SQL y el modelo no lo reconoce. Las comprobaciones garantizan que solo cambia la llamada, no la intención del código. Si activas el [reparto por clase](configuracion.md#reparto-por-clase-de-caso), solo añade las clases que los datos respaldan: los modelos más baratos publicaron arreglos de este tipo ([ADR-038](adr/ADR-038-modelos-claude-5-6.md)).
- **La clave de la App no caduca.** Rótala si sospechas de una filtración.

## Secretos detectados

El valor nunca aparece en comentarios, logs ni artefactos. El motor no lo elimina del código: quitarlo no basta, porque sigue en el historial. Revócalo y crea otro.

Para informar de una vulnerabilidad del motor, consulta [SECURITY.md](../SECURITY.md).
