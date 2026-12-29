# Pruebas de conectividad entre redes independientes

Este plan valida la conectividad real una vez desplegados la señalización y TURN. Registra el resultado de cada caso antes de considerar lista la conectividad global.

## Preparación

- Equipo A en una red doméstica u oficina.
- Equipo B en otra red independiente, por ejemplo datos móviles compartidos desde un teléfono.
- Una cuenta de prueba por equipo.
- Instala MatuView con los instaladores de [Compilación](BUILD.md).
- Ejecuta `npm run check:server` contra los servicios desplegados.

Para el caso 4 se usa la versión de desarrollo apuntando al servidor desplegado:

```bash
MATUVIEW_SERVER_URL=wss://SIGNALING_HOST MATUVIEW_RELAY_ONLY=1 npm start
```

En PowerShell:

```powershell
$env:MATUVIEW_SERVER_URL = "wss://SIGNALING_HOST"
$env:MATUVIEW_RELAY_ONLY = "1"
npm start
```

## Casos

| # | Caso | Resultado esperado |
| --- | --- | --- |
| 1 | Iniciar sesión en A y B | Ambos aparecen **En línea** |
| 2 | **Conexión > Ejecutar diagnóstico** en ambos | Cuentas, señalización, acceso directo y relay en verde |
| 3 | A se conecta al ID de B y B acepta | Se muestra **Buscando dispositivo**, **Esperando aceptación** y solo después **Conectado**. Se abre la ventana remota maximizada. Anota si fue directa o mediante relay |
| 4 | Repetir con `MATUVIEW_RELAY_ONLY=1` | La sesión indica **Mediante relay** |
| 5 | Dejar en el servidor solo `turn:...:3478?transport=tcp` y repetir el caso 4 | La sesión funciona por TURN sobre TCP |
| 6 | Dejar solo `turns:...:5349?transport=tcp` y repetir el caso 4 | La sesión funciona por TURN sobre TLS |
| 7 | Intercambiar Windows y Linux como anfitrión | Pantalla, teclado, ratón, chat y archivos funcionan en ambos sentidos |
| 8 | Desconectar brevemente la red de A | Aparece **Reconectando…** y la sesión se recupera o termina con un error claro |
| 9 | Mantener una sesión por relay más tiempo que `MATUVIEW_TURN_TTL` | La sesión continúa |
| 10 | Terminar desde A, desde B y cerrando la ventana remota | Ambos lados quedan libres y la ventana principal continúa abierta |
| 11 | Introducir el ID propio | Se rechaza sin iniciar ninguna sesión |
| 12 | Revocar B desde **Dispositivos** en A con la misma cuenta | B pierde la sesión |
| 13 | Paquete de distribución | No hay campos para editar servidores |

Restaura la lista completa de `MATUVIEW_TURN_URLS` al terminar los casos 5 y 6.

La tabla `remote_sessions` registra `status` y `relayed` para contrastar los resultados.
