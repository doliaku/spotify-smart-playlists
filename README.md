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

- Spotify se sincroniza en el servidor cada 60 s, incluso con el navegador cerrado. «Desconectar» detiene la sincronización.
- El modo demo sigue guardando los datos en el navegador y se sincroniza cada 30 s mientras la app está abierta.
- Las playlists inteligentes son espejo de sus reglas: los cambios hechos a mano en Spotify se sobrescriben.
- El año es el de publicación del álbum (una remasterización puede tener un año posterior).
- La popularidad solo existe en el modo demo: Spotify no la entrega a apps personales.
- Spotify no informa géneros: se consultan en MusicBrainz (se le envían los artistas de la lista origen). La primera
  consulta de una biblioteca grande tarda cerca de un minuto y algunos artistas no tienen género.
- Todas las tablas muestran «Género» y «Puesto en Tus más escuchados» (el mejor puesto entre los tres períodos; Spotify
  no entrega la cantidad de reproducciones).
- «Tus más escuchados» usa los primeros 50 temas de cada período y pide el permiso `user-top-read`: una sesión
  anterior tiene que desconectar y volver a conectar.
- No se copian archivos locales ni episodios.

## Publicación

Ejecuta `npm run build` en el paso de compilación y `npm start` en un proceso que siga activo aunque no haya visitas.
Publica tanto `dist/` como `dist-server/` y conserva las dependencias de producción.

Usa una sola instancia del servidor y configura `DATA_DIR` en un volumen persistente y privado. Por defecto se usa
`~/.local/share/spotify-smart-playlists`. El archivo `state.json` contiene las reglas y las credenciales de Spotify:
no lo publiques ni lo guardes en Git. Puedes cambiar el intervalo con `SYNC_INTERVAL_MS` y consultar el estado del
programador en `/api/health`.
