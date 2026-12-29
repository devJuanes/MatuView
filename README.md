# MatuView

MatuView es una aplicación de acceso y asistencia remota para computadores, propiedad de **MatuByte S.A.S.**

## Requisitos

- Node.js 22.12 o superior
- Windows 10/11, macOS o Linux (X11 o Wayland)

## Instalación

```bash
npm ci
npm run setup
```

`npm run setup` descarga el binario de Electron si todavía no está instalado.

## Ejecución

Inicia el servidor de señalización en una terminal:

```bash
npm run server
```

Por defecto escucha en `ws://0.0.0.0:4400` y expone `http://127.0.0.1:4400/health`.

Abre la aplicación en otra terminal:

```bash
npm start
```

Copia el ID de otro equipo y pulsa **Conectar**. El escritorio remoto se abre en una ventana propia maximizada y la ventana principal sigue disponible.

Los endpoints se administran de forma centralizada en `src/main/core/config.js` y la interfaz no permite cambiarlos. En desarrollo la aplicación usa `ws://127.0.0.1:4400` o el valor de `MATUVIEW_SERVER_URL`. Las compilaciones de distribución usan `src/main/core/official.json`.

Para habilitar el registro y el inicio de sesión, configura MatuDB en `.env` según [Autenticación de cuentas](docs/AUTH.md).

### Probar con dos instancias en el mismo equipo

Cada perfil tiene su propia identidad y sus propios datos:

```bash
npm start -- --profile=oficina
npm start -- --profile=casa
```

Copia el ID de una instancia, pégalo en la otra y pulsa **Conectar**.

### Sandbox en Linux

En Ubuntu 24.04 y versiones posteriores, AppArmor restringe los espacios de nombres de usuario que usa el sandbox de Chromium. Si el proyecto está en un sistema de archivos Linux, habilita el ayudante del sandbox:

```bash
sudo chown root:root node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

En particiones NTFS no es posible aplicar setuid. Mueve el proyecto a un sistema de archivos Linux o crea un perfil de AppArmor para el binario de Electron. Solo para una prueba local temporal puedes usar:

```bash
npm start -- --no-sandbox
```

## Servidor de señalización

Las variables están descritas en `.env.example`. Para ejecutar el servidor en la nube con PM2 en el puerto 43871, sigue [Despliegue](docs/DEPLOYMENT.md).

```bash
cp .env.example .env
npm run server
```

Con MatuDB configurado, los dispositivos registrados se guardan en la tabla `devices`. Sin MatuDB se usa `server/data/devices.json`.

## Compilación

```bash
npm run build:linux
npm run build:win
```

`build:win` genera un instalador `.exe` y `build:linux` genera AppImage y `.deb`. Antes define los endpoints oficiales. Consulta [Compilación](docs/BUILD.md).

## Pruebas

```bash
npm test
```

## Documentación

- [Arquitectura](docs/ARCHITECTURE.md)
- [Seguridad](docs/SECURITY.md)
- [Autenticación de cuentas](docs/AUTH.md)
- [Preferencias e idiomas](docs/PREFERENCES.md)
- [Despliegue en la nube con PM2 y STUN/TURN](docs/DEPLOYMENT.md)
- [Compilación e instaladores](docs/BUILD.md)
- [Pruebas de conectividad](docs/CONNECTIVITY-TEST.md)

## Estructura

```text
ecosystem.config.js        Proceso de PM2 del servidor
electron-builder.config.js Configuración de instaladores
build/                     Iconos de los instaladores
src/
  main/            Proceso principal de Electron (identidad, sesiones, captura, entrada, archivos)
    core/
    services/
      input/       Backends nativos: Windows, macOS, X11 y Wayland
  preload/         APIs limitadas expuestas a las ventanas
  shared/          Protocolo, validación y criptografía compartidos con el servidor
  renderer/        Interfaz en HTML, CSS y JavaScript sin frameworks
    modules/       Navegación de entrada, autenticación, estado de cuenta y tema
    views/         Bienvenida, inicio de sesión y registro
    js/ui
    js/views
    js/rtc         WebRTC, captura de entrada y transferencia de archivos
    styles/
    assets/
server/            Servidor Node.js de señalización WebSocket
infra/coturn/      Configuración de referencia para TURN
infra/server/      Plantilla de proxy Nginx
infra/matudb/      Esquema de base de datos
scripts/           Arranque, empaquetado, preparación y comprobación del servidor, iconos
tests/             Pruebas unitarias y de integración
docs/              Documentación técnica
```
