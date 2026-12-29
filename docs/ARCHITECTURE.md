# Arquitectura

## Componentes

| Componente | Responsabilidad |
| --- | --- |
| Proceso principal (`src/main`) | Identidad, configuración, conexión WebSocket, estado de sesión, consentimiento, entrada nativa y acceso a archivos |
| Preload (`src/preload/`) | Puentes restringidos para la ventana principal, la ventana remota y el indicador |
| Interfaz (`src/renderer`) | Vistas, `RTCPeerConnection` y canales de datos |
| Servidor (`server`) | Registro de dispositivos, solicitudes y retransmisión de señales y API de cuentas con MatuDB |

## Flujo de una sesión

1. Cada cliente se autentica firmando un desafío (`challenge`) con su clave Ed25519 y presentando el token de su cuenta. El servidor lo registra en `devices` y vincula la sesión de cuenta con ese dispositivo.
2. Al escribir un ID, la interfaz consulta su disponibilidad con `device.lookup`. El visitante envía `session.request` con el ID del anfitrión. El propio ID se rechaza en la interfaz, en el proceso principal y en el servidor.
3. El servidor comprueba que el destino esté registrado, en línea y libre.
4. El anfitrión acepta o rechaza la solicitud.
5. El servidor emite a cada participante un `sessionId`, un token propio y los servidores ICE.
6. El anfitrión elige la pantalla y envía la oferta SDP firmada. El visitante responde con la respuesta firmada.
7. Ambos intercambian candidatos ICE firmados.
8. La pantalla viaja como vídeo WebRTC. Chat, entrada y archivos usan canales de datos prenegociados.
9. La sesión solo pasa a **Conectado** cuando el enlace WebRTC y los canales de datos están establecidos.
10. Si el enlace falla, se renuevan las credenciales ICE y se reintenta ICE hasta dos veces. Si se cae la señalización, una sesión establecida espera hasta 20 segundos para reanudarse.
11. Cualquiera de los dos puede terminar la sesión.

## Ventanas

La ventana principal conserva el panel de MatuView. Cuando el servidor confirma una solicitud saliente, `RemoteWindows` abre una ventana de escritorio remoto identificada por el `requestId` de la sesión. Esa ventana aloja el enlace WebRTC del visitante, y solo ella puede enviar señales o mover datos de la sesión. Cerrar la ventana finaliza la sesión; finalizar la sesión cierra la ventana. El anfitrión mantiene su sesión en la ventana principal. La arquitectura admite una sesión simultánea por dispositivo.

## Control remoto

El visitante solicita control mediante una señal firmada. El anfitrión decide en un diálogo nativo. Solo después de esa aprobación el proceso principal inyecta eventos.

| Sistema | Mecanismo | Requisitos |
| --- | --- | --- |
| Windows | `SendInput` | Las ventanas elevadas solo se controlan si MatuView se ejecuta con el mismo nivel de privilegios |
| macOS | Eventos de Quartz | Permisos de Grabación de pantalla y Accesibilidad |
| Linux X11 | XTest | `libX11` y `libXtst` |
| Linux Wayland | Portal XDG `RemoteDesktop` | `python3` con PyGObject y un diálogo de permiso del compositor |

Al iniciar se comprueba que el mecanismo esté disponible en el equipo. **Configuración > Seguridad y privacidad** explica los permisos que pide cada sistema.

La acción Ctrl + Alt + Supr solo se ofrece para anfitriones Linux. Windows reserva esa combinación a servicios del sistema.

Las teclas se transmiten por posición física (`KeyboardEvent.code`). Si ambos equipos usan distribuciones de teclado distintas, algunos símbolos pueden diferir.

## Transferencia de archivos

El receptor acepta cada archivo, salvo que haya elegido aceptar automáticamente los de dispositivos autorizados. Los datos se envían en bloques de 16 KB con control de flujo y se verifican con SHA-256. Se permite una transferencia simultánea en cada dirección y un tamaño máximo configurable de hasta 4 GB. Los archivos recibidos se guardan únicamente dentro de la carpeta elegida por el usuario.

## Datos locales

En la carpeta de datos de la aplicación: `identity.json`, `settings.json`, `secrets.json`, `account.json`, `devices.json`, `history.json` y `transfers.json`. Esta carpeta es `%APPDATA%\MatuView` en Windows y `~/.config/MatuView` en Linux.
