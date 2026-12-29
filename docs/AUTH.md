# Autenticación de cuentas

MatuView incluye las pantallas de bienvenida, configuración inicial, inicio de sesión y registro, además del ciclo completo de sesión persistente. La verificación de credenciales depende del servicio oficial de cuentas.

El servidor de MatuView (`npm run server`) publica la API de cuentas en el mismo puerto que la señalización y la conecta con MatuDB. Sin las variables de MatuDB, el registro y el inicio de sesión informan que el servicio no está disponible.

## MatuDB

1. Ejecuta `infra/matudb/schema.sql` en el esquema del proyecto de MatuDB.
2. Completa en `.env`:

   ```dotenv
   MATUDB_URL=https://db.matudb.com
   MATUDB_PROJECT_ID=<id del proyecto>
   MATUDB_API_KEY=<clave de servicio>
   MATUDB_SCHEMA=main
   MATUVIEW_TOKEN_SECRET=<openssl rand -hex 32>
   ```

3. Reinicia el servidor. `/health` debe devolver `"accounts": true`.

El registro crea el usuario en **Authentication** de MatuDB y guarda su perfil en la tabla `accounts` con el mismo `id`. Las contraseñas solo las gestiona MatuDB Auth. Si un usuario existe en Authentication pero no en `accounts`, la fila se completa al iniciar sesión o al repetir el registro con la misma contraseña. Cuando se completa al iniciar sesión, `terms_version` queda como `unrecorded`.

El servidor emite sus propios tokens de acceso firmados y tokens de renovación rotativos, guardados como hash en `refresh_tokens`. La clave de MatuDB nunca sale del servidor.

## Configuración del cliente

En desarrollo, el cliente deriva la dirección de `MATUVIEW_SERVER_URL` o usa `MATUVIEW_AUTH_URL`:

```dotenv
MATUVIEW_AUTH_URL=http://127.0.0.1:4400
```

Para distribuir la aplicación, define `signaling` y, si hace falta, `accounts` en `src/main/core/official.json`. Se exige HTTPS. `http://` solo se acepta con `localhost`, `127.0.0.1` o `::1`.

El registro de un dispositivo en la señalización exige un token de cuenta válido. Cerrar, revocar o cambiar la sesión de la cuenta desconecta de inmediato a los dispositivos afectados.

## Contrato

El cliente envía y recibe JSON.

| Método | Ruta | Cuerpo | Respuesta |
| --- | --- | --- | --- |
| POST | `/v1/auth/login` | `{ email, password }` | `{ token, expiresAt, refreshToken?, user }` |
| POST | `/v1/auth/register` | `{ name, email, password, acceptTerms, language? }` | sesión, o un objeto sin `token` si falta verificar el correo |
| GET | `/v1/auth/session` | `Authorization: Bearer <token>` | `{ user, expiresAt?, token? }` |
| POST | `/v1/auth/refresh` | `{ refreshToken }` | nueva sesión `{ token, expiresAt, refreshToken?, user }` |
| POST | `/v1/auth/logout` | `Authorization: Bearer <token>` | sin contenido |
| POST | `/v1/auth/sessions/revoke` | `Authorization: Bearer <token>` | sin contenido; invalida todas las sesiones de la cuenta |
| POST | `/v1/auth/password-reset` | `{ email }` | sin contenido |
| POST | `/v1/auth/password` | `{ current, next }` con token | sin contenido; revoca las demás sesiones |
| GET | `/v1/auth/devices` | con token | `{ current, devices }` |
| POST | `/v1/auth/devices/revoke` | `{ id }` con token | sin contenido |

`user` tiene la forma `{ id, name, email, status, createdAt, lastLoginAt }`. `expiresAt` es una fecha ISO 8601 futura. Los errores pueden incluir `{ "error": { "code": "invalid_credentials" } }`; los códigos reconocidos son `invalid_credentials`, `wrong_password`, `same_password`, `device_not_found`, `email_taken`, `weak_password`, `account_disabled`, `rate_limited`, `unauthorized` y `session_revoked`.

## Ciclo de la sesión

1. Tras iniciar sesión con **Mantener sesión iniciada** (opción activa por defecto cuando hay almacén seguro) se guardan el token de acceso y, si el backend lo entrega, el `refreshToken`.
2. En cada arranque se valida la sesión guardada con `GET /v1/auth/session`. Si el token expiró y hay `refreshToken`, se intenta renovar.
3. Mientras la aplicación está abierta se revalida la sesión como máximo cada 10 minutos, y se renueva poco antes de que expire.
4. Si el backend responde `401` y la renovación no es posible, o informa `session_revoked`, se borra la sesión local y se muestra el inicio de sesión.
5. **Cerrar sesión** borra la sesión local y avisa a `/v1/auth/logout`. **Revocar todas las sesiones** solo cierra la sesión local después de que `/v1/auth/sessions/revoke` responda correctamente.

Si el backend no entrega `refreshToken`, la sesión termina al llegar `expiresAt`. Se recomienda que el backend use tokens de acceso de corta duración y rote los tokens de renovación en cada uso.

## Almacenamiento

Las contraseñas nunca se almacenan. `account.json` solo guarda el último correo recordado. Los tokens se guardan en `secrets.json`, cifrado con `safeStorage` y el almacén de credenciales del sistema operativo. Si ese almacén no existe, la sesión dura solo mientras la aplicación está abierta.

Los tokens permanecen en el proceso principal y no se exponen a la interfaz.
