# Comparativa inicial de modelos para la remediación de SQLi

Medición de §26.3 (M4): coste por remediación **verificada** (D10, ADR-006).

## Método

- Conjunto de calidad de `test/quality/sqli-cases.ts`: 23 casos, 20 parametrizables (incluidos uno con inyección de prompt y varios en TypeScript) y 3 que deben declinarse (identificador, expresión SQL y subconsulta).
- Plantilla `sqli-parameterize@1`, `effort` bajo, una ejecución por caso y modelo.
- «Verificada» significa que la propuesta supera V1–V4, V6 y V7 del producto, con Opengrep real.
- Reproducible con `test/live/eval-sqli.ts` desde el workflow `SQLi model evaluation` del repositorio de aceptación.
- Ejecución: [run 50433401947](https://github.com/manicho/remediation-engine-e2e/actions/runs/50433401947), 2026-12-19, commit `061733b`.

## Resultados

| Modelo | Verificadas | Declinadas como se esperaba | Descartadas | Errores | Tokens entrada/salida | Coste total | Coste por verificada | Mediana (s) |
|---|---|---|---|---|---|---|---|---|
| `claude-opus-5-5` | 20/20 | 3/3 | 0 | 0 | 24 739 / 3 080 | 0,1606 USD | 0,00803 USD | 1,8 |
| `claude-sonnet-5-5` | 20/20 | 3/3 | 0 | 0 | 24 739 / 2 810 | 0,0776 USD | 0,00388 USD | 2,1 |
| `claude-haiku-5-5` | 20/20 | 3/3 | 0 | 0 | 24 739 / 3 597 | 0,0043 USD | 0,00021 USD | 1,3 |

El coste por verificada incluye el de los casos declinados. Gasto total de la medición: 0,2424 USD.

## Conclusiones y límites

- En este conjunto, Haiku 5.5 es unas 38 veces más barato que Opus 5.5 por remediación verificada, con el mismo resultado.
- El conjunto **no discrimina** entre modelos: todos aciertan todo. Son funciones cortas y con una sola consulta, y hay una única muestra por caso. No permite concluir que la calidad sea igual en código real.
- El valor por defecto no cambia (`claude-opus-5-5`, ADR-006). Antes de cambiarlo conviene ampliar el conjunto con casos más difíciles (funciones largas, varias consultas, constructores dinámicos) y repetir la medición; el cambio se registraría en un ADR nuevo.
- Quien quiera reducir el coste hoy puede usar `agent.model: claude-haiku-5-5`; V4 protege la corrección con cualquier modelo.
