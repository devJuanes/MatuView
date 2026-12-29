# Despliegue en la nube y STUN/TURN

MatuView incluye el servidor de señalización, la API de cuentas y la emisión de credenciales TURN temporales. La conectividad global solo puede darse por funcionando después de desplegar esta infraestructura y completar [las pruebas entre redes](CONNECTIVITY-TEST.md).

Sustituye `SIGNALING_HOST` y `TURN_HOST` por los dominios reales de MatuByte.

## Datos pendientes

| Dato | Uso |
| --- | --- |
| Acceso a un VPS Linux | Ejecutar la señalización y coturn |
| `SIGNALING_HOST` con registro DNS | HTTPS y WSS |
| `TURN_HOST` con registro DNS e IP pública | STUN y TURN |
| `MATUDB_API_KEY` de servicio guardada solo en el servidor | Acceso a MatuDB |

## Puertos

| Servicio | Puerto | Exposición |
| --- | --- | --- |
| Nginx | 80/TCP y 443/TCP | Pública |
| API y señalización | 43871/TCP | Solo `127.0.0.1` |
| STUN y TURN | 3478 UDP/TCP | Pública |
| TURN sobre TLS | 5349/TCP | Pública si se usa `turns:` |
| Retransmisión TURN | 49152–65535/UDP | Pública |

## 1. API y señalización con PM2

La API HTTP y la señalización WebSocket comparten un mismo proceso porque ambas consultan la presencia de los dispositivos en memoria. Por eso PM2 ejecuta una sola instancia.

```bash
git clone <repositorio> /opt/matuview
cd /opt/matuview
npm ci --omit=dev
sudo npm install -g pm2
```

Guarda la configuración en `/etc/matuview/server.env`, con propietario el usuario que ejecutará PM2 y permisos `600`. Toma [.env.example](../.env.example) como base:

```env
MATUVIEW_ENV=production
MATUVIEW_HOST=127.0.0.1
MATUVIEW_PORT=43871
MATUVIEW_TRUST_PROXY=true

MATUDB_URL=<url de MatuDB>
MATUDB_PROJECT_ID=<proyecto>
MATUDB_API_KEY=<clave de servicio>
MATUDB_SCHEMA=main
MATUVIEW_TOKEN_SECRET=<openssl rand -hex 32>

MATUVIEW_STUN_URLS=stun:TURN_HOST:3478
MATUVIEW_TURN_URLS=turn:TURN_HOST:3478?transport=udp,turn:TURN_HOST:3478?transport=tcp,turns:TURN_HOST:5349?transport=tcp
MATUVIEW_TURN_SECRET=<openssl rand -hex 32>
MATUVIEW_TURN_TTL=3600
MATUVIEW_TURN_EXTERNAL_IP=<IP pública de TURN>
MATUVIEW_TURN_MIN_PORT=49152
MATUVIEW_TURN_MAX_PORT=65535
```

```bash
npm run server:setup -- check   # valida la configuración y que 43871 esté libre
npm run pm2:start
pm2 save
pm2 startup                     # ejecuta el comando que indique
```

Administración:

```bash
npm run pm2:restart
npm run pm2:stop
npm run pm2:logs
pm2 status
```

Si cambias `MATUVIEW_PORT` o `MATUVIEW_HOST`, vuelve a aplicar el archivo con `pm2 delete matuview-server && npm run pm2:start`. PM2 reinicia el proceso ante fallos con espera progresiva. Los secretos se leen desde el archivo de entorno y no se guardan en la lista de procesos de PM2.

## 2. Nginx

```bash
npm run server:setup -- nginx SIGNALING_HOST /tmp/matuview.conf
sudo mv /tmp/matuview.conf /etc/nginx/conf.d/matuview.conf
sudo chown root:root /etc/nginx/conf.d/matuview.conf
sudo nginx -t && sudo systemctl reload nginx
```

Antes de recargar debe existir el certificado en `/etc/letsencrypt/live/SIGNALING_HOST/`. Si aún no existe, emítelo con `sudo certbot certonly --standalone -d SIGNALING_HOST` o con `webroot` en `/var/www/html`. El sitio es independiente y publica la página de MatuView en `/`, la API, las descargas y el WebSocket.

## 3. STUN y TURN con coturn

WebRTC intenta primero una conexión directa con STUN y recurre a TURN cuando no es posible.

```bash
cd infra/coturn
node ../../scripts/server-setup.js coturn turnserver.generated.conf
# La imagen oficial ejecuta coturn como nobody (65534).
sudo chown 65534 turnserver.generated.conf
docker compose up -d
```

Para `turns:` descomenta el volumen de certificados en `infra/coturn/docker-compose.yml` y permite que ese usuario lea el certificado. Si no vas a usar TLS, quita `turns:` de `MATUVIEW_TURN_URLS`. Si coturn está detrás de NAT 1:1, usa `MATUVIEW_TURN_EXTERNAL_IP=IP_PUBLICA/IP_PRIVADA`.

El servidor genera credenciales temporales por dispositivo y sesión. El cliente las renueva antes de que caduquen.

### Cortafuegos (ufw)

```bash
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 3478
sudo ufw allow 5349/tcp
sudo ufw allow 49152:65535/udp
```

No abras 43871. Si el proveedor de nube tiene un cortafuegos propio, abre allí los mismos puertos.

## 4. Comprobar el despliegue

```bash
npm run check:server -- wss://SIGNALING_HOST stun:TURN_HOST:3478 "turn:TURN_HOST:3478?transport=tcp" "turns:TURN_HOST:5349?transport=tcp"
```

La reserva real de un relé se comprueba en **Configuración > Conexión > Ejecutar diagnóstico**.

## 5. Distribución

Escribe el dominio oficial en `src/main/core/official.json` y genera los instaladores según [Compilación](BUILD.md):

```json
{
  "signaling": "wss://SIGNALING_HOST",
  "accounts": "",
  "website": "https://matubyte.com/",
  "updateKey": "<clave pública generada con npm run release -- keygen>"
}
```

## 6. Publicar una actualización

Desde el equipo donde se compila:

```bash
npm run release -- bump patch
npm run build:all
npm run release -- publish --notes=$'Mejoras de rendimiento\nCorrecciones menores'
```

`publish` firma la versión, sube los instaladores a GitHub Releases y la registra en la tabla `app_releases`. El servidor revisa esa tabla cada 15 segundos, descarga los instaladores a `server/data/releases` y avisa al instante a las aplicaciones conectadas. La página de descargas usa esa misma versión.

- `--mandatory` al publicar, o `npm run release -- mandatory 1.0.1`, obliga a actualizar.
- `npm run release -- mandatory 1.0.1 off` vuelve a hacerla opcional.
- `npm run release -- withdraw 1.0.1` la retira.

La clave de firma está en `~/.config/matuview-release/signing.pem`. Guarda una copia de seguridad: sin ella las aplicaciones instaladas no aceptarán nuevas versiones.

## Desarrollo

Localmente `npm run server` escucha en el puerto 4400 y `npm start` se conecta a `ws://127.0.0.1:4400`. Si defines `MATUVIEW_PORT`, el cliente de desarrollo usa ese mismo puerto. Las compilaciones de distribución ignoran estas variables.
