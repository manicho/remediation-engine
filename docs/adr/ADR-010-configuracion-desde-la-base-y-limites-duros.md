# ADR-010: Configuración desde la base y límites duros

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D16

## Contexto

Si la configuración se leyera del head del PR, un PR podría relajar las políticas que lo evalúan (amenaza T5). Algunos parámetros, además, no deben poder relajarse nunca porque protegen la seguridad del producto.

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| Configuración leída del head del PR | El PR puede rebajar su propia evaluación. |
| Configuración solo en inputs del workflow | Mezcla secretos y política; difícil de versionar y revisar. |
| Todo configurable | Permitiría desactivar protecciones esenciales. |

## Decisión

- Un único archivo `.github/remediation-engine.yml`, leído **desde el SHA de la rama base** y validado con un JSON Schema versionado (`version: 1`, [`schemas/config.v1.schema.json`](../../schemas/config.v1.schema.json)).
- Ausente → valores por defecto seguros. **Inválido → fail-closed**: modo `DETECT_ONLY` con el error de configuración visible en el informe.
- El workflow del adoptante solo contiene referencias a secretos y el modo de identidad.
- La etiqueta `remediation-engine:skip` en el PR convierte la ejecución en no-op.
- **Límites duros, no configurables:** nunca saltos major (ni minor en 0.x); nunca remediar secretos; nunca auto-merge; V1–V7 obligatorias; sin permiso `workflows`; forks y bots siempre solo detección; topes absolutos (30 líneas por remediación, 5 remediaciones del agente por PR, 30 minutos de verificación dinámica); configuración siempre desde la base; ningún secreto en artefactos ni informes.
- Lo ajustable lo es **dentro de rangos** (por ejemplo `minReleaseAgeDays` 0–30, topes ≤ el límite duro).

## Consecuencias

- Los cambios de configuración solo aplican una vez fusionados en la rama base.
- Una configuración inválida nunca amplía permisos: degrada a detección.
- Se documenta en el threat model que quien tiene acceso de escritura puede leer secretos mediante workflows, por lo que se recomienda una clave dedicada con créditos prepago sin recarga automática (T6).
- En M0 el esquema v1 queda definido completo (parámetros de §22.3) con `additionalProperties: false`; la lógica de carga llega en M1.
