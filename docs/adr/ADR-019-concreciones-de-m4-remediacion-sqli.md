# ADR-019 — Concreciones de M4: remediación de SQLi con Agent Provider

- **Estado**: Aceptada
- **Fecha**: 2026-12-18
- **Relacionadas**: ADR-005, ADR-006, ADR-007, ADR-017, ADR-018; D8, D9, D11

## Contexto

M4 implementa §8.2–8.4, §10, §13.7, §15 y §18 de la especificación. Aquí se registran las decisiones sobre los puntos 🟡 y 🔍 que afectan al hito.

## Decisiones

### Proveedor y prompt

- SDK oficial `@anthropic-ai/sdk`, con endpoint fijo `https://api.anthropic.com` y autenticación solo por API key.
- Salida estructurada con `output_config.format` (`status`, `replacement`, `rationale`, `reason`). El esquema no pide consumo ni modelo (se toman de `usage`) ni líneas (las de la región enviada).
- `effort` se envía siempre (el de la configuración), porque el valor por defecto difiere entre modelos.
- Fallbacks del servidor (`server-side-fallback-2026-07-01`, `fallbacks: "default"`) solo para Opus 5.5 y Sonnet 5.5; Haiku no los admite.
- El prompt de sistema es estático; el driver y su estilo de placeholders van en el mensaje de usuario. La ruta del archivo no se envía.
- La tabla de precios vive en `domain/pricing.ts` con su fecha. Los precios coinciden con §25. Un modelo desconocido se contabiliza al precio más alto.

### Comprobaciones previas

- Antes de llamar al modelo se aplican las mismas reglas que V4. Un contexto que no se podría verificar abstiene sin gasto.
- El escaneo de secretos (gitleaks por stdin) cubre exactamente lo que se enviaría, ignora `gitleaks:allow` y, si falla, se trata como si hubiera un secreto.
- La región enviada tiene un máximo de 12 000 caracteres.
- Un segundo argumento que sea un identificador (por ejemplo, un callback declarado aparte) abstiene: no se puede saber si es un array de parámetros.

### Aplicación y verificación

- De la respuesta solo se inserta el texto de la llamada objetivo (ADR-018). Si la respuesta cambia cualquier otra cosa, se rechaza en V2.
- Varias llamadas en un mismo archivo se arreglan de la última a la primera.
- El patch de SQLi se construye de forma incremental tras verificar cada arreglo.
- V6 y V7 se ejecutan con Opengrep sobre el archivo modificado. V5 es «Not Applicable».
- Si el artefacto `proposals` no trae resultado para un hallazgo, se abstiene con `ABSTAIN_AGENT_UNAVAILABLE`.

### Workflow

- `propose` tiene `permissions: {}`, no hace checkout del repositorio analizado y es el único job con la API key.
- `proposals.json` se fija con un SHA-256 en un output del job (ADR-017) y se valida contra su esquema.
- Un job omitido arrastra a sus dependientes: `verify-static`, `verify-dynamic` y `publish` usan condiciones explícitas con `!cancelled()` y `needs.<job>.result` (resuelve el 🔍 de §10.2).
- El secreto se declara opcional en `workflow_call` (`anthropic-api-key`).

## Consecuencias

- La action empaquetada incluye el compilador de TypeScript y el SDK (unos 12 MB).
- La verificación es estática: no ejecuta la consulta contra una base de datos.
