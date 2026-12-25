import { useState } from 'react';
import { getStaticRefreshToken, getStaticSmartPlaylists } from '../lib/auth';

export function SpotifyActionsExport({ session, busy }: { session: string; busy: boolean }) {
  const [notice, setNotice] = useState('');

  function download() {
    const lists = getStaticSmartPlaylists(session);
    if (!lists) {
      setNotice('Todavía no se puede saber de qué cuenta son las reglas. Probá cuando Spotify responda.');
      return;
    }
    if (lists.some((list) => !list.targetId)) {
      setNotice('Sincronizá tus playlists en Spotify antes de exportarlas.');
      return;
    }
    const definitions = lists.map(({ lastSync: _lastSync, trackCount: _trackCount, error: _error, ...list }) => list);
    const url = URL.createObjectURL(new Blob([JSON.stringify(definitions, null, 2) + '\n'], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'smart-playlists.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setNotice('Archivo de reglas descargado.');
  }

  async function copyToken() {
    const token = getStaticRefreshToken(session);
    if (!token) {
      setNotice('Volvé a conectar Spotify antes de copiar el token.');
      return;
    }
    try {
      await navigator.clipboard.writeText(token);
      setNotice('Token copiado. Pegalo solo en el secreto SPOTIFY_REFRESH_TOKEN de GitHub Actions.');
    } catch {
      setNotice('No se pudo copiar el token. Revisá los permisos del portapapeles.');
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <button className="btn" type="button" onClick={download} disabled={busy}>Exportar reglas</button>
      <button className="btn" type="button" onClick={() => void copyToken()}>Copiar token de renovación</button>
      <div role="status" className="basis-full empty:hidden">{notice}</div>
    </div>
  );
}
