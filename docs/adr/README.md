# Architecture Decision Records

Registro de decisiones de arquitectura de Remediation Engine. Cada ADR recoge contexto, alternativas, decisión y consecuencias; las decisiones `Dn` provienen de la sección 30 de [`../MVP-IMPLEMENTATION.md`](../MVP-IMPLEMENTATION.md).

| ADR | Título | Decisiones |
|---|---|---|
| [ADR-001](ADR-001-modelo-operativo-action-first.md) | Modelo operativo Action-first | D1 (D2–D4) |
| [ADR-002](ADR-002-separacion-de-jobs-por-nivel-de-confianza.md) | Separación de jobs por nivel de confianza | D1, D11 |
| [ADR-003](ADR-003-analizadores-reglas-propias-y-licencias.md) | Analizadores, reglas propias y licencias | D6 |
| [ADR-004](ADR-004-remediacion-determinista-vs-agente.md) | Remediación determinista frente a agente | D5, D7, D8 |
| [ADR-005](ADR-005-contrato-agent-provider-acotado.md) | Contrato Agent Provider acotado sin herramientas | D9 |
| [ADR-006](ADR-006-proveedor-inicial-y-modelo-por-defecto.md) | Proveedor inicial y modelo por defecto | D10 |
| [ADR-007](ADR-007-estrategia-de-verificacion.md) | Estrategia de verificación | D11 |
| [ADR-008](ADR-008-ciclo-de-vida-segundo-pr-e-identidad.md) | Ciclo de vida del segundo PR e identidad de publicación | D12, D13, D14 |
| [ADR-009](ADR-009-persistencia-nativa-de-github.md) | Persistencia nativa de GitHub y minimización de datos | D15 |
| [ADR-010](ADR-010-configuracion-desde-la-base-y-limites-duros.md) | Configuración desde la base y límites duros | D16 |
| [ADR-011](ADR-011-lenguaje-de-implementacion.md) | Lenguaje de implementación | D17 |
| [ADR-012](ADR-012-distribucion-como-reusable-workflow.md) | Distribución como reusable workflow | D18 |
| [ADR-013](ADR-013-licencia-y-politica-de-contribucion.md) | Licencia y política de contribución | D19 |
| [ADR-014](ADR-014-idiomas-y-modo-de-implementacion.md) | Idiomas de documentación y modo de implementación | D21, D22 |
| [ADR-015](ADR-015-concreciones-de-m1-deteccion.md) | Concreciones de M1 (detección de punta a punta) | R-14, D20 |
| [ADR-016](ADR-016-concreciones-de-m2-remediacion-de-dependencias.md) | Concreciones de M2 (remediación de dependencias y segundo PR) | D3, D6, D7, D12, D20 |
| [ADR-017](ADR-017-concreciones-de-m3-verificacion-dinamica.md) | Concreciones de M3 (verificación dinámica) | D11, D12, D20 |
| [ADR-018](ADR-018-v4-estricto-solo-la-llamada-objetivo.md) | V4 estricto: solo puede cambiar la llamada objetivo | D8, D9, D11 |
| [ADR-019](ADR-019-concreciones-de-m4-remediacion-sqli.md) | Concreciones de M4: remediación de SQLi | D8, D9, D11 |
| [ADR-020](ADR-020-texto-en-query-de-mysql2.md) | Valores como texto en `query()` de `mysql2` | D8, D9 |
| [ADR-021](ADR-021-limites-hallados-con-codigo-de-terceros.md) | Límites hallados con código de terceros | D8, D9 |
| [ADR-022](ADR-022-mejora-supervisada-y-reparto-de-modelos.md) | Mejora supervisada y reparto de modelos | D9, D10 |
| [ADR-023](ADR-023-origen-de-los-valores-en-sqli.md) | Origen de los valores interpolados en SQL | D6, D8, D11 |
| [ADR-024](ADR-024-registro-de-abstenciones-y-desenlaces.md) | Registro de abstenciones, desenlaces y errores del proveedor | D10, D12, D15 |
| [ADR-025](ADR-025-modo-app.md) | Modo App: uso del token y fallo cerrado | D13 |
| [ADR-026](ADR-026-pipeline-de-release.md) | Pipeline de release | D18 |
| [ADR-027](ADR-027-revision-del-threat-model.md) | Revisión del threat model antes de v1.0.0 | D11, D16, D20 |
| [ADR-028](ADR-028-aceptacion-del-mvp.md) | Aceptación del MVP (v1.0.0) | D20, D21 |
| [ADR-029](ADR-029-pr-cerrado-durante-la-ejecucion.md) | PR original cerrado durante la ejecución | D12 |
| [ADR-030](ADR-030-decisiones-previas-al-plan-post-v1.md) | Decisiones previas al plan posterior a v1.0.0 (D1–D5) | D10, D20 |
| [ADR-031](ADR-031-detector-propio-de-secretos.md) | Detector propio de secretos en el contexto del modelo | D9, D21 |
| [ADR-032](ADR-032-escenarios-del-bloque-b.md) | Escenarios de aceptación del bloque B | D11, D13 |
| [ADR-033](ADR-033-reintentos-de-osv.md) | Reintentos de la consulta a OSV | D3 |
| [ADR-034](ADR-034-conjunto-de-calidad-ampliado.md) | Conjunto de calidad ampliado, clases de caso y parte reservada | D9, D10 |
| [ADR-035](ADR-035-reparto-y-escalado-de-modelos.md) | Reparto de modelos por clase de caso, escalado y resiliencia | D9, D10, D20 |
| [ADR-036](ADR-036-senal-de-arreglo-revertido-aplazada.md) | Señal de arreglo revertido: se aplaza | D10, D12 |
| [ADR-037](ADR-037-casos-que-deben-declinarse.md) | Más casos que deben declinarse en el conjunto de calidad | D9, D10 |
| [ADR-038](ADR-038-modelos-claude-5-6.md) | Modelos Claude 5.6: nuevos valores por defecto | D9, D10, D20 |
| [ADR-039](ADR-039-descartes-tras-v1-v6-o-v7.md) | Un descarte de V1, V6 o V7 no escala | D9, D10 |
| [ADR-040](ADR-040-bucle-de-mejora-supervisada.md) | Bucle de mejora supervisada | D9, D10, D11 |
| [ADR-041](ADR-041-causa-del-fallo-del-proveedor.md) | El informe dice por qué falló el proveedor | D9 |
| [ADR-042](ADR-042-reintentos-de-la-descarga-de-herramientas.md) | Reintentos de la descarga de herramientas | D3 |
| [ADR-043](ADR-043-senal-de-arreglo-revertido.md) | Señal de arreglo revertido | D12, D15 |
| [ADR-044](ADR-044-restos-de-prs-cerrados.md) | Limpieza de los restos de PRs cerrados | D12 |
| [ADR-045](ADR-045-medicion-de-la-senal-de-arreglo-revertido.md) | Medición de la señal de arreglo revertido con historiales reales | D10, D12 |
| [ADR-046](ADR-046-arreglos-indirectos-y-paquetes-hermanos.md) | Arreglos indirectos y paquetes publicados juntos | D7, D11 |
| [ADR-047](ADR-047-ajustes-propios-del-proyecto.md) | Ajustes propios del proyecto: comprobación de tipos y antigüedad mínima | D7, D11 |
| [ADR-048](ADR-048-version-y-repeticion-de-los-arreglos.md) | Qué versión se propone y cuándo se repite una comprobación | D7, D11, D12 |
| [ADR-049](ADR-049-actualizar-la-dependencia-directa.md) | Actualizar la dependencia directa que trae una vulnerable | D7, D11 |
| [ADR-050](ADR-050-build-y-tests-en-subproyectos.md) | Build, tipos y tests en los subproyectos | D7, D11 |
| [ADR-051](ADR-051-punto-y-coma-final-en-sqli.md) | Punto y coma final en las consultas SQL | D8 |

Las concreciones 🟡 tomadas durante la implementación se registran en la sección «Concreciones» del ADR correspondiente. D20 (costes) se documenta en la sección 25 de la especificación y se validará por medición en M1.
