# ADR-018 — V4 estricto: solo puede cambiar la llamada objetivo

- **Estado**: Aceptada (aprobada por el usuario antes de M4)
- **Fecha**: 2026-12-18
- **Relacionadas**: ADR-005, ADR-007; D8, D9, D11

## Contexto

La especificación dejaba como recomendación 🟡 (§13.7, punto 7; §30.3) exigir que una remediación de SQLi modifique únicamente la llamada a la consulta. P2 solo pide no salir de la función ni superar 30 líneas, lo que permitiría que el modelo introdujera otros cambios junto a la parametrización (amenaza T3).

## Decisión

Se adopta. El **único** nodo modificado de la función es la llamada objetivo; todo lo demás debe ser estructuralmente idéntico (diff de AST con el compilador de TypeScript). Sustituye, para SQLi, la comprobación de «solo la función» de V2. El resto de P2 se mantiene (archivo, líneas, sin imports ni dependencias nuevas, sin cambios de firma).

## Consecuencias

- El modelo no puede acompañar el arreglo con otros cambios.
- Se descartan propuestas correctas que necesiten tocar algo fuera de la llamada (por ejemplo, declarar antes el array de parámetros). El arreglo debe expresarse dentro de la propia llamada, y la plantilla de prompt de M4 debe pedirlo así.
- Se implementa y se prueba en M4.
