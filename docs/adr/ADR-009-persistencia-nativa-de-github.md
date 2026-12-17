# ADR-009: Persistencia nativa de GitHub y minimización de datos

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D15

## Contexto

El sistema necesita trazabilidad y evidencia, pero no puede depender de almacenamiento externo (coste, privacidad, operación). Los repositorios públicos exponen sus artefactos a terceros, de modo que todo lo persistido debe tratarse como público.

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| Rama de registros en el repositorio | Contamina el repositorio del adoptante. |
| Almacenamiento externo (base de datos, bucket) | Infraestructura y custodia de datos de terceros. |
| Sin persistencia | Sin trazabilidad ni evidencia. |

## Decisión

Persistencia **solo nativa de GitHub**, en dos niveles de durabilidad:

| Nivel | Qué | Dónde |
|---|---|---|
| Duradero | Trailers `Remediation-Run-Id`, `Remediation-Finding-Id`, `Remediation-Base-Sha` (y versión del motor) | Commits de la rama de remediación |
| Duradero | Bloque de metadatos legible por máquina en un comentario HTML | Cuerpo del segundo PR y comentario único |
| Evidencia | `remediation-run.json` (esquema versionado), SARIF crudos, patches y hash, resultados de verificación, logs de comandos truncados | Artefactos de Actions (retención configurable, 90 días por defecto) |

**Minimización de datos:** los secretos siempre se redactan; del agente se guardan el id del modelo, la versión de plantilla, el **hash** del contexto, la propuesta y el uso de tokens, sin prompts completos salvo un modo de depuración explícito y desaconsejado en repos públicos; no se copian fragmentos de código más allá del diff y del SARIF; artefactos ≤ 2 MB por ejecución.

## Consecuencias

- Cero infraestructura de almacenamiento propia.
- La evidencia caduca con la retención de artefactos; no hay consultas históricas agregadas.
- El esquema versionado de `remediation-run.json` permite un futuro plano de control o agregación externa.
- Fuera de GitHub solo salen: la función afectada (proveedor del modelo), coordenadas de paquetes (OSV.dev) y metadatos de paquetes (registro npm).
