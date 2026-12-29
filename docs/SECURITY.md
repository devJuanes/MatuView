# Seguridad

## Identidad

Al primer arranque se genera un par de claves Ed25519. El ID de 9 dígitos se deriva de la clave pública y persiste entre reinicios. La clave privada se cifra con `safeStorage` cuando el sistema operativo ofrece un almacén de secretos; de lo contrario se guarda en un archivo con permisos restringidos.

Un ID corto facilita el uso, pero la identidad criptográfica real es la huella de la clave. MatuView recuerda la clave de cada equipo con el que establece una sesión y bloquea conexiones posteriores si esa clave cambia. Compara las huellas cuando autorices un dispositivo.

## Comunicaciones

- La aplicación exige `wss://` para servidores públicos. `ws://` solo se admite en localhost y redes privadas.
- Todas las señales de sesión están firmadas con Ed25519 y llevan un número de secuencia, de modo que la huella DTLS de WebRTC no puede ser sustituida en tránsito.
- El vídeo, el chat, la entrada y los archivos usan el cifrado DTLS-SRTP de WebRTC.
- Cada participante recibe un token de sesión independiente y el servidor verifica también la firma de cada señal.
- Las renegociaciones deben conservar la huella DTLS original de la sesión.
- Las compilaciones de distribución solo usan `wss://` y `https://`, y los endpoints no pueden cambiarse desde la interfaz.
- TURN usa credenciales temporales emitidas por el servidor; el secreto compartido permanece en el servidor.

## Consentimiento

- La política de acceso entrante se aplica en el proceso principal (`session-manager.js`). Una sesión entrante solo empieza después de haber sido aprobada allí.
- El control remoto requiere un permiso adicional en un diálogo de la aplicación. El proceso principal descarta cualquier evento si ese permiso no está activo.
- Durante una sesión entrante, la barra superior de MatuView y un icono en la bandeja del sistema permiten revocar el control y terminar. Si la ventana de la aplicación no está disponible, no se habilita el control.
- El atajo `Ctrl+Alt+Shift+X` (Cmd en macOS) termina inmediatamente una sesión entrante. Solo se anuncia si el sistema permitió registrarlo.
- Autorizar un dispositivo vincula su clave. Por sí solo no concede acceso automático. La autorización puede retirarse en cualquier momento desde **Mis dispositivos** o desde **Configuración > Seguridad y privacidad**. Con la política `authorized`, retirar la autorización termina la sesión en curso de ese dispositivo.
- Por defecto los archivos recibidos se aceptan uno por uno. La aceptación automática solo puede aplicarse a dispositivos autorizados y se omite mientras MatuView está bloqueado, salvo para dispositivos de confianza.

## Acceso remoto entrante

| Política | Comportamiento |
| --- | --- |
| `ask` | Toda solicitud se muestra y debe aceptarse manualmente. Es la opción predeterminada. |
| `pin` | Además de aceptar, el proceso principal exige y verifica el PIN local. |
| `authorized` | Solo se admiten solicitudes de dispositivos vinculados y autorizados; luego se aceptan manualmente. |
| `deny` | Se rechazan todas las solicitudes. |

El **acceso de confianza** se activa por dispositivo en **Configuración > Acceso de confianza** y exige el PIN si hay uno configurado. Solo puede concederse a un dispositivo cuya clave ya se conoce. Un dispositivo de confianza se conecta sin confirmación, recibe el control remoto al iniciar la sesión y envía archivos que se guardan automáticamente. Funciona aunque MatuView esté bloqueado con PIN. La política `deny` lo impide y retirar la autorización o olvidar la clave del dispositivo lo desactiva. En escritorios Wayland el sistema sigue exigiendo su propio permiso de captura.

Relajar una política más estricta (`pin` o `deny`) o desactivar el bloqueo exige introducir el PIN actual.

## PIN local y bloqueo

- El PIN (4 a 8 dígitos) es independiente de la contraseña de la cuenta y no reemplaza el inicio de sesión.
- Solo se conserva un hash `scrypt` con sal aleatoria dentro de `secrets.json`.
- Tras cinco intentos fallidos se aplica una espera progresiva, de 30 segundos hasta 15 minutos, que persiste entre reinicios.
- El bloqueo se controla en el proceso principal: mientras está activo, las llamadas IPC que no sean imprescindibles se rechazan y el control remoto concedido se revoca, excepto el de un dispositivo de confianza. La sesión de la cuenta se mantiene.
- Si hay un PIN y el bloqueo está habilitado, MatuView se abre bloqueado cuando restaura una sesión guardada. El bloqueo automático usa el tiempo de inactividad del sistema.
- **¿Olvidaste tu PIN?** cierra la sesión de la cuenta y elimina el PIN.

## Endurecimiento de Electron

- `contextIsolation: true`, `nodeIntegration: false` y `sandbox: true`.
- La interfaz se sirve desde el protocolo propio `app://matuview` con una política de seguridad de contenido estricta.
- Se bloquean la navegación, las ventanas emergentes, los permisos y las descargas inesperadas.
- Las llamadas IPC comprueban el origen y validan sus argumentos.

## Límites conocidos

- Las actualizaciones se firman con una clave Ed25519 que se guarda fuera del servidor. La aplicación solo instala versiones firmadas con esa clave y comprueba el tamaño y el hash de cada instalador.
- Las direcciones STUN/TURN que WebRTC necesita se entregan a la interfaz durante cada sesión, aunque no se muestran al usuario.
- Si el sistema no ofrece un almacén de secretos, el hash del PIN queda en `secrets.json` sin cifrado adicional, aunque con permisos restringidos. Un PIN corto protegido solo por `scrypt` puede atacarse sin conexión si alguien copia ese archivo.
- El bloqueo local protege la interfaz de MatuView; no sustituye el bloqueo de la sesión del sistema operativo.
- En Wayland la inactividad del sistema puede no estar disponible en todos los compositores.
- Revocar un dispositivo desde la cuenta cierra su sesión y lo desvincula. Para bloquearlo por completo, un administrador debe establecer `devices.revoked_at`.
- Sin MatuDB, el servidor usa un registro JSON de dispositivos pensado solo para desarrollo y pruebas.
