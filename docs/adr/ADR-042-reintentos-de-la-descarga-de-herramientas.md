# ADR-042 — Reintentos de la descarga de herramientas

- **Estado**: Aceptada
- **Fecha**: 2026-12-23
- **Relacionadas**: ADR-028 (S26 en la aceptación de v1.2.0), ADR-033

## Contexto

El motor descarga gitleaks, Opengrep y OSV-Scanner de las releases de GitHub en cada ejecución, porque no usa caché (ADR-017). La descarga se intentaba tres veces, con esperas de 1 y 2 s.

En la aceptación de v1.2.0, S26 falló por eso: GitHub respondió HTTP 403 a los tres intentos y el job terminó con `TOOL_INSTALL_FAILED`. Fue un rechazo temporal, porque el escenario pasó al repetirlo. Sin las herramientas no hay análisis, así que el PR se queda sin informe.

## Decisión

La descarga se intenta hasta **5 veces**, con esperas de 2, 4, 8 y 16 s: 30 s en total. Como antes, se reintenta cualquier error, también el 403, con el que GitHub puede rechazar descargas de forma temporal.

La comprobación del SHA-256 no cambia: un archivo que no coincide no se reintenta ni se usa.

## Consecuencias

- Un rechazo de hasta medio minuto ya no hace fallar el job. Uno más largo sí, y hay que repetir la ejecución.
- Cuando la descarga es imposible, el job tarda unos 30 s más en fallar.
