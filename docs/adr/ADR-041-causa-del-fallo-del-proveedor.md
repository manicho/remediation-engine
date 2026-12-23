# ADR-041 — El informe dice por qué falló el proveedor

- **Estado**: Aceptada
- **Fecha**: 2026-12-23
- **Relacionadas**: ADR-018, ADR-038

## Contexto

En la primera ejecución de aceptación de v1.2.0, la API key alcanzó el límite de gasto de su *workspace*. La API respondió HTTP 400, el mismo código con el que rechaza Opus 5.6 en organizaciones con retención cero. El motor falló de forma segura, pero informó mal:

- El registro atribuyó el fallo a la retención de datos y sugirió cambiar de modelo, que no lo habría arreglado.
- El comentario del PR solo decía que no se pudo contactar con el proveedor. No mostraba el detalle, al contrario de lo que decía ADR-038.

Ejemplo: [S20](https://github.com/manicho/remediation-engine-e2e/actions/runs/51436459371).

## Decisión

1. Si el mensaje de la API habla de límites de uso o de saldo, el detalle dice que la cuenta se ha quedado sin crédito o ha alcanzado su límite de gasto.
2. Cualquier otro HTTP 400 de Opus 5.6 sigue mencionando la retención como causa posible.
3. En `ABSTAIN_AGENT_UNAVAILABLE`, el informe muestra el detalle en lugar del texto general.

El mensaje de la API solo sirve para elegir el texto. No se copia, porque lo escribe un tercero.

## Consecuencias

- Reconocer la causa depende de la redacción de la API. Si cambia, el informe vuelve a mencionar la retención como posibilidad, sin afirmarla.
- El motor sigue preguntando por las demás inyecciones del PR tras un límite de gasto. No cuesta nada: la API rechaza la petición antes de ejecutarla.
