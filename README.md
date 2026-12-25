# spotify-smart-playlists

Playlists inteligentes para Spotify, al estilo del viejo iTunes: eliges una lista origen ("Canciones que te gustan" o
cualquier playlist), defines reglas (artista, año/época, título, álbum, duración, fecha agregado, con grupos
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

- La sincronización corre en el navegador: cada 30 s mientras la app está abierta, y al volver a abrirla.
- Las reglas y la sesión se guardan en ese navegador.
- Las playlists inteligentes son espejo de sus reglas: los cambios hechos a mano en Spotify se sobrescriben.
- El año es el de publicación del álbum (una remasterización puede tener un año posterior).
- La popularidad solo existe en el modo demo: Spotify no la entrega a apps personales.
- No se copian archivos locales ni episodios.

## Publicación

`dist/` es un sitio estático; el servidor Express solo lo sirve y expone `/api/config`.
