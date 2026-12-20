# ADR-020 — En `query()` de `mysql2` los valores se enlazan como texto

- **Estado**: Aceptada (decidida por el usuario)
- **Fecha**: 2026-12-19
- **Relacionadas**: ADR-007, ADR-018, ADR-019

## Contexto

`query()` de `mysql2` interpola los parámetros en el cliente. Hasta la versión 3.16 usa `sqlstring`, que convierte un objeto en `` `clave` = valor ``: `password = ?` con `{"password":1}` genera ``password = `password` = 1``, que se cumple para cualquier fila. Desde la 3.17 el objeto se convierte en texto.

La interpolación original (`'${password}'`) convertía el valor en texto. El arreglo que exigía V4 (`[password]`) podía, por tanto, abrir una vía que antes no existía en proyectos con versiones afectadas. Los arrays se expanden en todas las versiones y producen errores de sintaxis.

## Alternativas

- `String()` solo en posiciones entre comillas, con abstención en el resto: sin cambios de comportamiento, pero dejaría de arreglar `id = ${id}`.
- Cambiar a `execute()`: cambia el método (contrario a ADR-018) y falla con `undefined`.
- Solo documentarlo: el motor podría publicar un arreglo manipulable.

## Decisión

En `query()` de `mysql2`, cada valor que sale del texto SQL se enlaza como `String(valor)`, salvo que ya sea una llamada a `String`. No se aplica a `execute()`, a `pg`, a las plantillas de `LIKE` (ya son texto) ni a los parámetros que ya existían. V4 lo exige y la plantilla pasa a `sqli-parameterize@2`.

## Consecuencias

- En posiciones entre comillas el comportamiento es el mismo que antes.
- En posiciones sin comillas, un número se compara como antes; un booleano o `null` cambian de significado (`'true'` y `'null'` en lugar de los literales SQL). El informe no lo detecta: hay que revisar el PR.
- Las funciones del conjunto de calidad se ejecutan contra PostgreSQL y MySQL en CI, con entradas normales y maliciosas, y con el escapado anterior a la 3.17.
