# Preferencias e idiomas

## Flujo de inicio

1. Primera ejecución: **Bienvenida** → **Configuración inicial** → **Inicio de sesión** → **Panel**.
2. Si se cierra la aplicación a mitad del asistente, la siguiente ejecución lo retoma.
3. Una vez completado, el inicio abre el panel si hay una sesión válida o el inicio de sesión en caso contrario.

## Almacenamiento

| Archivo | Contenido |
| --- | --- |
| `settings.json` | Preferencias no sensibles: configuración inicial, tema, idioma, bloqueo, inactividad, política entrante. |
| `secrets.json` | Hash del PIN y tokens de sesión, cifrados con `safeStorage` cuando está disponible. |
| `account.json` | Último correo recordado. |

`src/main/core/preferences.js` es el punto único para leer y modificar preferencias. Separa los cambios generales (`settings:update`) de los de seguridad (`security:update`).

## Idiomas

Las traducciones viven en `src/renderer/locales/`. El proceso principal y la interfaz comparten los mismos archivos. Los mensajes que se guardan en el historial o viajan entre equipos se registran como `@clave`, de modo que se muestran en el idioma activo.

Para agregar un idioma:

1. Copia `en.json` como `<código>.json` y traduce sus valores, conservando las claves y los marcadores `{nombre}`.
2. Añade una entrada en `src/renderer/locales/index.json` con `code`, `name`, `locale` y opcionalmente `greeting`.
3. Ejecuta `npm test` para comprobar que no faltan claves ni marcadores.

Los selectores de idioma se generan a partir de `index.json`. Si falta una clave, se usa el idioma indicado en `fallback`.

## Tema

Los colores se definen como variables CSS en `src/renderer/styles/variables.css`. El tema activo se aplica con `data-theme` en el elemento raíz y `nativeTheme` sincroniza los diálogos nativos y la opción **Automático**.
