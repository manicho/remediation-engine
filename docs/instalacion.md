# Instalación

## Requisitos

- Repositorio en GitHub.com con runners Linux x64 alojados por GitHub.
- Proyecto npm con `package-lock.json` versión 2 o 3.
- Permiso de administración para cambiar los ajustes de Actions y crear secretos.

## Modo por defecto

1. En **Settings → Actions → General → Workflow permissions**, activa *Allow GitHub Actions to create and approve pull requests*. Si la opción está bloqueada, la controla la organización. Sin ella, el motor analiza y comenta, pero no puede abrir el PR de arreglo (`PUBLISH_BLOCKED_BY_RULES`).
2. Opcional: crea el secreto `ANTHROPIC_API_KEY` con `gh secret set ANTHROPIC_API_KEY`. Sin él, las inyecciones SQL solo se informan.
3. Añade a la rama por defecto el workflow del [README](../README.md#quickstart), con el SHA de la release.
4. Opcional: añade `.github/remediation-engine.yml` ([configuración](configuracion.md)).

Si una organización restringe las actions permitidas, debe admitir este repositorio y las de `actions/*`.

En los PR de Dependabot, GitHub no entrega los secretos de Actions, y el token solo tiene los permisos que pide el workflow. El motor solo detecta y deja el informe como comentario, gracias al permiso `pull-requests: write` del workflow del README. No hace falta configurar nada.

### SHA o `v1`

El SHA de una release no cambia nunca. `v1` apunta a la última versión 1.x: recibe correcciones sin hacer nada, a cambio de confiar en cada versión futura. Recomendamos el SHA. Dependabot y Renovate pueden proponer su actualización.

## Modo App

Con el modo por defecto, GitHub retiene los checks del PR de arreglo hasta que alguien los aprueba. Si lo abre una GitHub App, se ejecutan como los de cualquier PR.

1. Clona este repositorio y crea tu App. Necesitas Node.js 24 y `gh` con sesión iniciada.

   ```sh
   node scripts/create-app.mjs --repo <propietario>/<repositorio>
   ```

   El script muestra una dirección local. Ábrela en el navegador y confirma la creación en GitHub. Para crear la App en una organización, añade `--org <organización>`. Los secretos `REMEDIATION_ENGINE_APP_ID` y `REMEDIATION_ENGINE_APP_PRIVATE_KEY` se guardan en el repositorio sin mostrarse.

2. Abre el enlace de instalación que muestra el script e instala la App **solo en ese repositorio**.
3. Pasa los secretos en el workflow:

   ```yaml
   secrets:
     anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
     app-id: ${{ secrets.REMEDIATION_ENGINE_APP_ID }}
     app-private-key: ${{ secrets.REMEDIATION_ENGINE_APP_PRIVATE_KEY }}
   ```

4. En `.github/remediation-engine.yml`, en la rama por defecto:

   ```yaml
   version: 1
   publish:
     identity: github-app
   ```

Para usar la App en otro repositorio, instálala en él y crea allí los dos secretos. GitHub no permite volver a leer la clave: genera otra en la configuración de la App.

Si el comentario dice `PUBLISH_APP_UNAVAILABLE`, revisa que los dos secretos existen, que la clave sigue activa y que la App está instalada en el repositorio.

## Comprobar la release

```sh
git clone https://github.com/manicho/remediation-engine && cd remediation-engine
git checkout <sha de la release>
gh attestation verify dist/index.js --repo manicho/remediation-engine
```

El resultado confirma que el workflow de release de este repositorio generó ese bundle a partir de ese commit.

## Desinstalar

Borra el workflow, los secretos, `.github/remediation-engine.yml` y, si la creaste, la App. Cierra los PRs de arreglo abiertos y borra sus ramas `remediation-engine/pr-<N>`.
