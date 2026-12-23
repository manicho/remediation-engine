# Costes

## Medidas

Tomadas en el repositorio de aceptación, con proyectos que se instalan y prueban en segundos.

| Ejecución | Minutos facturables |
| --- | --- |
| Sin arreglos | 2 |
| Con arreglos de dependencias | 4 |
| Con arreglos de SQLi | 5 |

| Modelo | Coste por arreglo de SQLi verificado |
| --- | --- |
| `claude-opus-5-5` (por defecto) | 0,008 USD en funciones cortas; 0,03 USD en largas |
| `claude-sonnet-5-5` | 0,004–0,013 USD |
| `claude-haiku-5-5` | 0,0002–0,0009 USD |

Sonnet y Haiku cuestan menos, pero en la [comparativa](comparativa-modelos-sqli.md) produjeron arreglos erróneos que superaban las comprobaciones. Opus no produjo ninguno. La excepción medida es la clase `literal`, donde Sonnet no produjo ninguno: el [reparto por clase](configuracion.md#reparto-por-clase-de-caso) se la envía si lo activas. En el conjunto de calidad ampliado, el reparto bajó el coste por arreglo verificado de esa clase de 0,0093 a 0,0045 USD.

## Cómo estimar los tuyos

- **Actions.** GitHub factura cada job redondeado al minuto. Los repositorios públicos no pagan los runners estándar. El coste que más varía es `verify-dynamic`, que instala, compila y prueba el código arreglado. Si falla, repite lo que falló sin los arreglos, dentro de `verification.timeoutMinutes`.
- **Modelo.** Solo hay llamadas si el PR introduce una inyección que se pueda arreglar, y como máximo `codeRemediation.sqli.maxPerPullRequest` (5). Las dependencias no usan el modelo.
- **Peor caso por PR.** Unos 1,8 USD: diez peticiones de 8000 tokens de salida, el límite de `2 × codeRemediation.sqli.maxPerPullRequest` que cuenta reintentos y escalados del reparto.

## Límites de gasto

- Usa una API key exclusiva en un *workspace* de la Console con límite de gasto, o créditos prepago sin recarga automática.
- `codeRemediation.sqli.enabled: false` evita todo gasto del modelo.
- Cada informe muestra los tokens, el coste estimado y los minutos. Los minutos son una estimación que no incluye la preparación de cada job: la cifra exacta es la de la facturación de GitHub.
