# ADR-003: Analizadores, reglas propias y licencias

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D6 (D19 para licencias)

## Contexto

Se necesita detectar dependencias vulnerables, cuatro clases de vulnerabilidades de código y secretos, con herramientas cuyas licencias permitan su uso en un proyecto Apache-2.0 y en repos privados de terceros.

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| CodeQL | Licencia restrictiva en repos privados. |
| Reglas del registro de Semgrep | Licencia de las reglas incompatible con redistribución/uso. |
| `npm audit` | Menos completo y sin ciclo de vida de avisos propio de OSV. |
| TruffleHog | Preferencia por gitleaks (MIT, CLI sencilla, redacción nativa). |
| `gitleaks-action` | EULA comercial; se usa el CLI. |
| Ingesta de SARIF arbitrario del usuario | Fuera del MVP. |

## Decisión

- **Dependencias:** OSV-Scanner (Apache-2.0) sobre el lockfile de la base y del head, más un `LockfileDeltaAnalyzer` propio (añadidas/cambiadas, directa/transitiva, corrección dentro del rango declarado).
- **Código** (SQLi, XSS, command injection, path traversal): motor **Opengrep** (LGPL-2.1, binario separado) con un **paquete de reglas propio** para JS/TS (Apache-2.0). Las reglas remediables llevan `remediable: true` y un `patternId`.
- **Secretos:** **gitleaks CLI** (MIT) sobre `merge-base..head` con `--redact`.
- **SARIF 2.1.0** es el formato de entrada de los adaptadores y se mapea al modelo interno `Finding`; SARIF no es el modelo de dominio.
- Las herramientas externas se invocan como **procesos separados**, descargados de upstream con versión y SHA-256 fijados; no se enlazan ni se redistribuyen.

## Consecuencias

- El proyecto asume el mantenimiento de su paquete de reglas y de sus tests de reglas.
- Cobertura limitada a las categorías soportadas (las reglas se configuran solo para ellas).
- Licencias compatibles con repos privados y con la licencia del proyecto.
- Los detalles de CLI (`osv-scanner scan source -L`, `gitleaks git/dir --redact`) se verificaron en M0 contra la ayuda de las versiones fijadas (OSV-Scanner 2.8.0, gitleaks 8.30.1).
