# ADR-006: Proveedor inicial y modelo por defecto

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D10 (coste: D20)

## Contexto

La remediación de SQLi necesita un modelo de lenguaje. Los requisitos son: coste bajo y acotado, condiciones de uso de datos aceptables para código de terceros, y salida estructurada fiable.

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| Adaptador compatible con OpenAI | Primera extensión posterior al MVP. |
| Varios proveedores a la vez | Complejidad prematura. |
| GitHub Models | Retirado para nuevos clientes en 2026. |
| Free tiers de modelos | Las condiciones permiten usar el contenido enviado para mejorar productos. |
| Modelo local en el runner | Descargas de GB, sin GPU, salida estructurada poco fiable. |

## Decisión

- Un único adaptador en el MVP: **Anthropic nativo (Claude API)**, con el modelo configurable.
- Modelo por defecto: `claude-opus-5-5` con esfuerzo (`effort`) bajo. Se medirá frente a `claude-sonnet-5-5` y `claude-haiku-5-5` con el conjunto de calidad SQLi, comparando el **coste por remediación verificada** (hito M4).
- Sin proveedor configurado: la remediación de dependencias sigue funcionando; SQLi queda en solo detección con `ABSTAIN_PROVIDER_NOT_CONFIGURED`.
- Clave dedicada con créditos prepago sin recarga automática (o límite de gasto del workspace); el coste y los tokens aparecen en el informe.

## Consecuencias

- Dependencia de un proveedor de pago para la remediación de SQLi.
- Coste de modelo estimado en ≈ $0,40/mes para el escenario de referencia; cota del peor caso por PR ≈ $1,8 (ver §25 de la especificación).
- El contrato (ADR-005) permite añadir adaptadores sin tocar el resto del sistema.
- Los detalles de la API (modelos, salida estructurada, parámetros) se consultarán en la documentación vigente al implementar M4 (🔍).
