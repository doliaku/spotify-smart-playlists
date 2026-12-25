import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const app = express();

app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.get('/api/config', (_req, res) => res.json({ spotifyClientId: process.env.SPOTIFY_CLIENT_ID ?? '' }));
app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

app.use(express.static(dist, { redirect: false }));
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  res.sendFile(path.join(dist, 'index.html'));
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`Listening on http://127.0.0.1:${port}`));
