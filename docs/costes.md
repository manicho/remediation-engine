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
| `claude-opus-5-6` (por defecto) y `claude-opus-5-5` | 0,008 USD en la mayoría; hasta 0,10 USD en la función más larga del conjunto |
| `claude-sonnet-5-6` | 0,004 USD en la mayoría; hasta 0,05 USD en la más larga |
| `claude-haiku-5-5` | 0,0002–0,0009 USD |

El modelo devuelve la función entera, así que el coste crece con su longitud. Sonnet y Haiku cuestan menos, pero en la [comparativa](comparativa-modelos-sqli.md) produjeron arreglos erróneos que superaban las comprobaciones: Sonnet 5.6, uno en 90 intentos; Opus 5.6, ninguno en 60. Si activas el [reparto por clase](configuracion.md#reparto-por-clase-de-caso), la clase `typescript` va primero a Sonnet 5.6, que ahí cuesta el 48,5 % por arreglo verificado.

## Cómo estimar los tuyos

- **Actions.** GitHub factura cada job redondeado al minuto. Los repositorios públicos no pagan los runners estándar. El coste que más varía es `verify-dynamic`, que instala, compila y prueba el código arreglado. Lo hace una vez por cada proyecto con arreglos. Si falla, repite lo que falló sin los arreglos. Todo cabe dentro de `verification.timeoutMinutes`.
- **Modelo.** Solo hay llamadas si el PR introduce una inyección que se pueda arreglar, y como máximo `codeRemediation.sqli.maxPerPullRequest` (5). Las dependencias no usan el modelo.
- **Peor caso por PR.** Unos 1,8 USD: diez peticiones de 8000 tokens de salida, el límite de `2 × codeRemediation.sqli.maxPerPullRequest` que cuenta reintentos y escalados del reparto.

## Límites de gasto

- Usa una API key exclusiva en un *workspace* de la Console con límite de gasto, o créditos prepago sin recarga automática.
- `codeRemediation.sqli.enabled: false` evita todo gasto del modelo.
- Cada informe muestra los tokens, el coste estimado y los minutos. Los minutos son una estimación que no incluye la preparación de cada job: la cifra exacta es la de la facturación de GitHub.
