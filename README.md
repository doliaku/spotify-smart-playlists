# spotify-smart-playlists

Playlists inteligentes para Spotify, al estilo del viejo iTunes: eliges una lista origen ("Canciones que te gustan" o
cualquier playlist), defines reglas (artista, género, año/época, título, álbum, duración, fecha agregado, tus más escuchados, con grupos
“todas/cualquiera” anidados, orden y límite por temas, minutos u horas) y la app mantiene en tu cuenta una
playlist que se actualiza sola.

## Uso

```bash
npm install
npm run build
npm start          # http://127.0.0.1:3000
npm test
```

La app arranca en **modo demo**, sin cuenta de Spotify.

## Conectar Spotify

1. En https://developer.spotify.com/dashboard crea una app con "Web API". El dueño de la app necesita Spotify Premium.
2. Registra como Redirect URI `http://127.0.0.1:3000/callback` (local) o `https://TU-DOMINIO/callback`.
   Spotify no acepta `localhost`.
3. Si entra una cuenta distinta a la del dueño, agrégala en "User Management" (hasta 5).
4. En la app, "Conectar con Spotify" y pega el Client ID (o arranca el servidor con `SPOTIFY_CLIENT_ID=...`).
   Se usa OAuth con PKCE: no hace falta el Client Secret.

## Límites

- Spotify se sincroniza en el servidor cada 60 s, incluso con el navegador cerrado. «Desconectar», en el menú ☰, detiene la sincronización.
- El modo demo sigue guardando los datos en el navegador y se sincroniza cada 30 s mientras la app está abierta.
- Las playlists inteligentes son espejo de sus reglas: los cambios hechos a mano en Spotify se sobrescriben.
- El año es el de publicación del álbum (una remasterización puede tener un año posterior).
- La popularidad solo existe en el modo demo: Spotify no la entrega a apps personales.
- Spotify no informa géneros: se consultan en MusicBrainz (se le envían los artistas de la lista origen). La primera
  consulta de una biblioteca grande tarda cerca de un minuto y algunos artistas no tienen género.
- Todas las tablas muestran «Género»: el del artista, según MusicBrainz.
- «Tus más escuchados» usa los primeros 50 temas de cada período y pide el permiso `user-top-read`: una sesión
  anterior tiene que desconectar y volver a conectar.
- La portada (automática con las tapas, foto de Wikimedia Commons o imagen propia) se genera en el navegador al guardar
  y se sube a Spotify cuando la playlist ya existe, con la app abierta. Pide el permiso `ugc-image-upload`: una sesión
  anterior tiene que desconectar y volver a conectar. La miniatura queda guardada solo en ese navegador.
- La portada automática no se regenera cuando cambian los temas: vuelve a guardar la playlist para actualizarla.
- Buscar foto envía el texto buscado a Wikimedia; revisa la licencia de cada foto antes de compartirla.
- No se copian archivos locales ni episodios.

## Publicación

Ejecuta `npm run build` en el paso de compilación y `npm start` en un proceso que siga activo aunque no haya visitas.
Publica tanto `dist/` como `dist-server/` y conserva las dependencias de producción.

Usa una sola instancia del servidor y configura `DATA_DIR` en un volumen persistente y privado. Por defecto se usa
`~/.local/share/spotify-smart-playlists`. El archivo `state.json` contiene las reglas y las credenciales de Spotify:
no lo publiques ni lo guardes en Git. Puedes cambiar el intervalo con `SYNC_INTERVAL_MS` y consultar el estado del
programador en `/api/health`.

La columna y las reglas de **Reproducciones** cuentan las escuchas recientes observadas al sincronizar,
no el historial completo de Spotify. Si ya habías conectado tu cuenta, desconectala y volvé a conectarla
una vez para conceder `user-read-recently-played`. En GitHub Actions, reemplazá también el secreto
`SPOTIFY_REFRESH_TOKEN` con el token nuevo.

### GitHub Pages + GitHub Actions

El sitio de este repositorio se publicará en **https://doliaku.github.io/spotify-smart-playlists/**.
No necesita un servidor: la sesión y las reglas de la app se guardan en el navegador, y GitHub Actions puede
sincronizar una copia de las reglas cada 30 minutos aunque la app esté cerrada.

1. En [Settings → General](https://github.com/doliaku/spotify-smart-playlists/settings#danger-zone), si usás
   GitHub Free, el repositorio debe ser público para usar Pages. Antes de cambiar la visibilidad, revisá el
   contenido y el historial: el código y los archivos del repositorio serán públicos. En
   [Settings → Pages](https://github.com/doliaku/spotify-smart-playlists/settings/pages), seleccioná **GitHub Actions**
   como fuente. Ejecutá [Deploy GitHub Pages](https://github.com/doliaku/spotify-smart-playlists/actions/workflows/deploy-pages.yml)
   sobre `main` si el despliegue del merge no se ejecutó.
2. En tu [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), guardá exactamente
   `https://doliaku.github.io/spotify-smart-playlists/callback` en **Redirect URIs**. Abrí el sitio, elegí
   **Conectar con Spotify** e ingresá el Client ID de esa misma app. Si el repositorio tiene el secreto
   `SPOTIFY_CLIENT_ID` al publicar, el sitio lo incluye y conecta con un clic (**Usar otro Client ID** permite usar
   otra app). El Client ID queda visible en el sitio publicado; no es una contraseña.
3. Guardá y sincronizá tus reglas en el sitio para que se creen los destinos. En el menú **☰** de la barra superior,
   usá **Exportar reglas** y reemplazá `smart-playlists.json` en `main` con el archivo descargado. Volvé a exportar
   y actualizar el archivo si cambiás, borrás o volvés a crear una lista. Si el repositorio es público, el JSON también
   lo es: incluye nombres, IDs de origen y destino y reglas, pero nunca credenciales.
4. En [Settings → Secrets and variables → Actions](https://github.com/doliaku/spotify-smart-playlists/settings/secrets/actions),
   creá dos **repository secrets**: `SPOTIFY_CLIENT_ID` con tu Client ID y `SPOTIFY_REFRESH_TOKEN` con lo que copia
   **Copiar token de renovación** (en el mismo menú; **Copiar Client ID** copia el otro valor). No pegues el token en el JSON, el historial ni en un comentario.
5. Verificá que [GitHub Actions](https://github.com/doliaku/spotify-smart-playlists/settings/actions) esté habilitado y
   ejecutá [Sync Spotify playlists](https://github.com/doliaku/spotify-smart-playlists/actions/workflows/sync-playlists.yml)
   con **Run workflow** sobre `main`. Los próximos intentos se programan a los minutos 0 y 30 de cada hora (UTC);
   GitHub puede retrasarlos. Si Spotify rechaza el token, reconectá la cuenta y reemplazá el secreto con el nuevo.
   Para detener la sincronización al desconectar del navegador, deshabilitá también el workflow o eliminá el secreto.

Para probar el artefacto localmente, ejecutá `npm run build:pages`. `npm run sync:ci` ejecuta la sincronización
con las mismas variables de entorno; `SMART_PLAYLISTS_FILE` permite usar otro archivo de reglas.
Las reproducciones se acumulan por separado en el navegador y en `play-counts.json` en GitHub Actions.
El workflow guarda ese archivo en Git; no contiene credenciales, pero incluye el ID de la cuenta,
URIs de temas y horarios de escucha que serán visibles si el repositorio es público. Para ejecuciones locales, `PLAY_COUNTS_FILE`
permite cambiar la ruta del archivo.
