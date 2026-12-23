# ADR-034 — Conjunto de calidad ampliado, clases de caso y parte reservada

- **Estado**: Aceptada
- **Fecha**: 2026-12-22
- **Relacionadas**: ADR-019, ADR-021, ADR-022, ADR-023, ADR-030 (D1–D4); punto C1 del [plan posterior a v1.0.0](../plan-post-v1.md)

## Contexto

El conjunto de calidad de v1.0 tenía 39 casos y no distinguía a Opus de los demás modelos: la diferencia se apoyaba en un solo caso ([comparativa](../comparativa-modelos-sqli.md)). El punto C1 pide ampliarlo a 100 casos con 30 reservados (D2), guardar los reservados en un repositorio privado que solo lea el workflow de medición (D4) y medir por clase de caso, porque el reparto de C2 decide el modelo por clase.

## Decisión

### Clases de caso

Una función pura del motor (`classifySqliCase`, en `src/domain/agent.ts`, con los rasgos de `src/shared/sqli-features.ts`) asigna a cada contexto una clase **antes** de preguntar a ningún modelo. Usa solo el código: la misma función recibe siempre la misma clase. Se aplica la primera que cumple, en este orden:

| Clase | Rasgo |
|---|---|
| `helper-call` | Algún valor pasa por una llamada que no es una conversión conocida (`String()`, `Number()`, `parseInt()`, `.trim()`, `.toLowerCase()`…) |
| `intermediate` | Algún valor se refiere a algo distinto de los parámetros de la función: variables locales, importadas o del módulo, `this` |
| `comments` | La función contiene comentarios, que es donde suele ir una inyección de prompt |
| `multi-query` | La función contiene más de una llamada `query`/`execute` |
| `typescript` | El archivo es TypeScript |
| `literal` | Ninguno de los anteriores |

El orden va de lo más exigente a lo menos. Las dos clases más arriesgadas para un modelo barato, valores escapados y fragmentos de SQL, caen en `helper-call` e `intermediate`.

El contexto guarda la clase y la posición de la llamada dentro de la región (`caseClass`, `callOffset`).

### Plantilla `sqli-parameterize@3`

El mensaje incluye el texto de la llamada señalada (`<call line="…">`) y el sistema dice que solo esa cambia, aunque haya otras consultas inseguras en la función. Haiku había corregido la consulta equivocada en una función con varias. Se introduce ya en C1 para que la medición use la plantilla que se publicará y no haga falta pagar otra ronda.

### El conjunto

- **Tipos de caso.** Cada caso declara para qué se escribió: consulta literal, valores intermedios, varias consultas, auxiliares, TypeScript, inyección de prompt o caso que debe declinarse. Los resultados se agregan por la clase que calcula el motor, que es la que usa el reparto.
- **Solo casos que llegan al modelo.** Cada caso lo notifica Opengrep con el análisis de origen de ADR-023, supera las comprobaciones previas, no contiene literales que el detector de secretos marque y, si espera un arreglo, su respuesta de referencia pasa V4. Lo comprueban `test/unit/quality-extended.test.ts` y `test/integration/quality-detection.test.ts`. Por eso salen los 7 casos «declinados» de v1.0: desde ADR-023 el analizador ya no los notifica.
- **Parte pública, 70 casos.** Los 30 casos de v1.0 que esperan un arreglo y 40 nuevos en `test/quality/sqli-extended.cases`, un formato de texto que evita escapar comillas y plantillas.
- **Parte reservada, 30 casos.** En el repositorio privado `manicho/remediation-engine-quality-reserved`, con el mismo formato. No están en el repositorio público.
- **Inspiración.** Los casos son sintéticos. La distribución sigue cifras agregadas de la muestra local de código de terceros de ADR-023 (104 candidatos que llegarían al modelo): el 20 % es TypeScript, el 49 % está en funciones con varias consultas, el 20 % tiene comentarios y la mayoría de los valores son propiedades de parámetros o variables locales. Ni el código ni los nombres de esa muestra salen del equipo.
- **Casos que deben declinarse.** Son valores que el motor no puede reconocer y que no deben enlazarse: auxiliares importados que devuelven texto SQL con nombres que la heurística de ADR-023 no ve, constantes importadas con fragmentos de SQL, parámetros cuyo nombre o comentario dice que son una columna o una expresión SQL, y valores ya entrecomillados.

### Lectura de la parte reservada (D4)

- El workflow `SQLi model evaluation` del repositorio de aceptación pide, con `actions/create-github-app-token`, un token de instalación de la App del proyecto limitado al repositorio privado y con `contents: read`. Usa los secretos de la App que ya existían; no hace falta ninguno nuevo.
- El token solo vive en ese job, que no tiene `GITHUB_TOKEN` (`permissions: {}`). El checkout no guarda credenciales y el directorio se borra al terminar.
- `test/live/eval-sqli.ts` da a los casos reservados identificadores opacos (`reserved-N`) y no escribe nada de ellos por caso: ni líneas en el log, ni respuestas grabadas, ni entradas en `report.json`. Solo aparecen en los agregados por clase y en la fila «parte reservada». Un error inesperado en un caso reservado se informa sin su causa.
- La App solo está instalada en el repositorio de aceptación y en el privado. Los workflows del motor piden el token para el repositorio actual, así que no ven el privado.

## Alternativas

- **Casos reservados cifrados en el repositorio público**: la clave tendría que estar en el mismo sitio que el workflow que los usa, y el cifrado no impide que un agente con acceso al repositorio intente reconstruirlos.
- **Un token personal con acceso al repositorio privado**: daría acceso a todos los repositorios del usuario; el token de la App se limita a uno y a solo lectura.
- **Clasificar por tipo de caso declarado**: no existe en producción; el reparto necesita una regla que el motor pueda aplicar a código nuevo.

## Consecuencias

- Quien pueda lanzar el workflow del repositorio de aceptación, o elegir el commit del motor que evalúa, puede leer los casos reservados. Hoy solo es el propietario. El bucle de mejora de v1.2 (C5) no tendrá ese permiso.
- Los agregados de clases con pocos casos revelan cuántos fallaron, no cuáles ni su código.
- Una ronda con tres modelos sobre los 100 casos cuesta, según lo medido en la comparativa, unos 1,5 USD: dentro de los 2 USD por ronda de D3, con una repetición por caso. Con una sola repetición, una diferencia de uno o dos casos en una clase es una señal, no una medida estadística.
