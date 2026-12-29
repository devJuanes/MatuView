# Compilación e instaladores

Los instaladores se generan con electron-builder a partir de `electron-builder.config.js` y `scripts/build.js`.

## Preparación

1. Despliega el servidor según [Despliegue](DEPLOYMENT.md).
2. Define la URL `wss://` oficial en `src/main/core/official.json`. Sin ella la compilación se detiene.
3. Instala las dependencias exactas:

   ```bash
   npm ci
   npm run setup
   ```

## Generar

```bash
npm run build:win      # dist/MatuView-Setup-<versión>-x64.exe
npm run build:linux    # dist/MatuView-<versión>-x86_64.AppImage y dist/matuview_<versión>_amd64.deb
npm run build:all
```

Junto a cada archivo se crea su suma SHA-256. Para Linux ARM usa `npm run build:linux -- --arch=arm64`. El instalador de Windows puede generarse desde Linux sin instalar Wine.

Para comprobar el empaquetado sin un dominio real:

```bash
npm run build:linux -- --check
npm run build:win -- --check
```

Esos paquetes van a `dist/check` y apuntan a un dominio inexistente. No los distribuyas.

## Contenido

El paquete solo incluye `src/`, `ws` y `koffi` con el binario nativo de la plataforma. Las dependencias se instalan con las versiones e integridad de `package-lock.json`. Antes de empaquetar se comprueba que no haya archivos `.env`, certificados ni credenciales locales en `src/`.

La compilación se realiza en `~/.cache/matuview-build` para disponer de permisos Unix. Puede cambiarse con `MATUVIEW_BUILD_DIR`.

## Instalación y actualización

- **Windows 10/11 x64:** ejecuta el instalador. Una versión nueva sustituye a la anterior y conserva los datos del usuario. Para firmarlo define `WIN_CSC_LINK` y `WIN_CSC_KEY_PASSWORD` antes de compilar.
- **Debian/Ubuntu:** `sudo apt install ./matuview_<versión>_amd64.deb`. Para actualizar, instala la versión nueva del mismo modo.
- **AppImage:** `chmod +x` y ejecutar. En Ubuntu 24.04 o posterior puede requerir un perfil de AppArmor; en esas distribuciones se recomienda el paquete `.deb`.

No hay actualización automática porque todavía no existe un servidor de publicaciones.

## Reproducibilidad

electron-builder descarga el Electron fijado en `package-lock.json` y sus herramientas de empaquetado la primera vez. Usa la misma versión de Node.js y `npm ci` para obtener compilaciones equivalentes.
