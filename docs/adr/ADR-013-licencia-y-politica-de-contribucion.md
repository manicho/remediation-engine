# ADR-013: Licencia y política de contribución

- **Estado:** Aceptada
- **Fecha:** 2026-12-17
- **Decisiones relacionadas:** D19

## Contexto

El proyecto aspira a alta adopción, incluso en empresas, e invoca herramientas con licencias diversas (Opengrep LGPL-2.1, OSV-Scanner Apache-2.0, gitleaks MIT). Se necesita una política de contribución ligera que no obligue a firmar un acuerdo de licencia.

## Alternativas consideradas

| Alternativa | Motivo de descarte |
|---|---|
| MIT | Sin concesión explícita de patentes. |
| AGPL-3.0 | Desincentiva la adopción corporativa. |
| MPL-2.0 | Copyleft por archivo que complica la adopción. |
| CLA | Fricción para contribuidores; el DCO es suficiente. |

## Decisión

- **Apache-2.0** para el motor y para el paquete de reglas propio (`LICENSE` + `NOTICE`).
- Contribuciones mediante **DCO** (`Signed-off-by` en cada commit), sin CLA. El CI lo verifica.
- Las herramientas externas se invocan como **procesos separados descargados de upstream**: no se enlazan ni se redistribuyen.
- Las licencias de las dependencias npm se comprueban en CI.

## Concreción 🟡 tomada en M0

La comprobación de licencias (`npm run check:licenses`) lee las licencias registradas en `package-lock.json`:

- Permisivas permitidas en todo el árbol: MIT, ISC, Apache-2.0, BSD-2-Clause, BSD-3-Clause, 0BSD, BlueOak-1.0.0, CC0-1.0, Unlicense, Python-2.0.
- **MPL-2.0 solo para dependencias de desarrollo** (`dev: true` en el lockfile): actualmente 12 paquetes transitivos de herramientas de pruebas que nunca entran en el bundle. Cualquier dependencia de ejecución debe tener licencia permisiva.
- Sin licencia declarada, o licencia fuera de la lista: falla.

## Consecuencias

- Adopción alta y concesión de patentes; no se puede relicenciar fácilmente (sin CLA).
- Hay que mantener el `NOTICE` y la lista permitida de licencias.
- Si una dependencia con MPL-2.0 llegara a empaquetarse, el CI lo rechaza.
