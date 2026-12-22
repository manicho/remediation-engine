# ADR-031 — Detector propio de secretos en el contexto del modelo

- **Estado**: Aceptada
- **Fecha**: 2026-12-21
- **Relacionadas**: ADR-019, ADR-021, ADR-030 (D5); punto A1 del [plan posterior a v1.0.0](../plan-post-v1.md); T12

## Contexto

Antes de enviar una función al modelo, el motor pregunta a gitleaks si contiene un secreto. Gitleaks descarta los valores con poca entropía o que contienen una palabra común. Repetida la prueba con gitleaks 8.30.1, no detectó 41 de 3000 valores aleatorios de 32 caracteres (1,4 %), casi todos con una palabra común o sin dígitos. La prueba de integración de SQLi fallaba de vez en cuando por lo mismo: su token aleatorio a veces no se detectaba.

El plan proponía marcar un literal de texto de al menos 20 caracteres, sin espacios y con entropía de Shannon de al menos 3,5 bits por carácter, sin lista de palabras, y limitaba la subida de abstenciones a 2 puntos sobre la muestra local de código de terceros (D5).

## Medición del criterio del plan

Muestra local de ADR-023 (305 repositorios públicos, sin ejecutar su código ni publicar nombres): 1169 hallazgos de SQLi, de los que 104 llegan a la comprobación de secretos. Gitleaks no marca ninguno.

Con el criterio del plan tal cual, 53 de los 104 contextos pasaban a abstenerse: **+51 puntos**. Lo que marcaba eran rutas de módulos, nombres de tablas en *snake_case*, rutas de URL y fragmentos de SQL sin espacios. Todos superan 3,5 bits con facilidad. No cumplía D5.

## Decisión

El detector propio (`src/shared/secret-literals.ts`) se aplica en `analyze` al texto exacto que se enviaría al modelo, además de gitleaks. Si cualquiera de los dos lo marca, el motor se abstiene con `ABSTAIN_SECRET_IN_CONTEXT`. Los hallazgos de secretos del informe siguen siendo los de gitleaks.

Concreción del criterio:

1. Solo cuenta el texto de los literales de cadena y de las partes de las plantillas. Los nombres de módulo de `import`, `export … from`, `require()` e `import()` se omiten por su posición en el árbol sintáctico.
2. Cada literal se divide en tramos de caracteres de token: letras, dígitos y `+ / = _ -`, los alfabetos de base64, hexadecimal y la mayoría de las claves. Así se encuentra un secreto dentro de `Bearer …`, de una URL o de una cadena de conexión.
3. Un tramo es un posible secreto si tiene al menos 20 caracteres, una entropía de al menos 3,5 bits por carácter **y** parece aleatorio: la clase del carácter (mayúscula, minúscula, dígito u otro) cambia en al menos el 30 % de los pasos, o la entropía llega a 4,3 bits. Las palabras, los identificadores y las rutas cambian de clase mucho menos.

No hay lista de palabras excluidas.

## Resultado

| | Criterio del plan | Criterio adoptado |
|---|---|---|
| Contextos de la muestra que pasan a abstenerse | 53 de 104 (+51 puntos) | 1 de 104 (**+0,96 puntos**) |
| Valores que gitleaks no detectó | 41 de 41 | 41 de 41 |
| Valores de 32 caracteres con una palabra común (20 000) | 100 % | 99,94 % |
| Claves base64 y base64url de 24 bytes | 100 % | 100 % |

El único contexto que se abstiene contiene una constante con el alfabeto completo, que tiene una entropía de casi 6 bits. Cumple D5.

Los valores que gitleaks no detectó se guardan en `test/fixtures/secrets/gitleaks-misses.json`: son aleatorios, no secretos. Las pruebas unitarias exigen que se marquen todos, y que no se marque ninguna función del conjunto de calidad. La de integración comprueba con gitleaks real que no lo detecta y que el motor se abstiene igualmente. El escenario S22 hace lo mismo en el repositorio de aceptación.

## Consecuencias y límites

- Más abstenciones donde hay datos aleatorios de verdad: hashes, UUID y datos en base64 en el código. Es el coste aceptado de no enviar un secreto.
- No es infalible. Un valor de 20 caracteres con una palabra de 8 letras queda por debajo de los umbrales en torno al 6 % de las veces, y una clave hexadecimal corta puede no llegar a 3,5 bits. Para que un secreto llegue al modelo tienen que fallar los dos detectores.
- Un secreto fuera de un literal, por ejemplo en un comentario, solo lo puede detectar gitleaks.
- Cambiar los umbrales exige medir otra vez con la muestra local y un ADR nuevo.
