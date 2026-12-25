import { useEffect, useRef, useState } from 'react';
import { getStaticClientId, getStaticRefreshToken, getStaticSmartPlaylists } from '../lib/auth';

interface Props {
  session: string;
  busy: boolean;
  /** Present while showing the Spotify account. */
  account?: { disconnecting: boolean; onViewDemo(): void; onDisconnect(): void };
}

/** The hamburger menu: the account's actions and what GitHub Actions needs. Hidden while it would be empty. */
export function HeaderMenu(props: Props) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setNotice('');
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    const onPointer = (e: PointerEvent) => !root.current?.contains(e.target as Node) && close();
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  if (!props.account && !getStaticClientId() && !getStaticRefreshToken(props.session)) return null;

  return (
    <div className="relative ml-auto" ref={root}>
      <button
        className="btn"
        type="button"
        aria-label="Menú"
        aria-expanded={open}
        aria-controls="header-menu"
        onClick={() => (setOpen(!open), setNotice(''))}
      >
        ☰
      </button>
      {open && (
        <MenuItems
          {...props}
          account={props.account && {
            ...props.account,
            onViewDemo: () => (setOpen(false), props.account!.onViewDemo()),
            onDisconnect: () => (setOpen(false), props.account!.onDisconnect()),
          }}
          notice={notice}
          setNotice={setNotice}
        />
      )}
    </div>
  );
}

export function MenuItems({ session, busy, account, notice, setNotice }: Props & { notice: string; setNotice(notice: string): void }) {
  const clientId = getStaticClientId();
  const hasToken = Boolean(getStaticRefreshToken(session));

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

  async function copy(value: string | null, copied: string, missing: string) {
    if (!value) {
      setNotice(missing);
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setNotice(copied);
    } catch {
      setNotice('No se pudo copiar. Revisá los permisos del portapapeles.');
    }
  }

  return (
    <div
      id="header-menu"
      className="absolute right-0 z-20 mt-2 flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-xl border border-line bg-panel p-3 text-sm shadow-2xl"
    >
      {clientId && (
        <button
          className="btn"
          type="button"
          onClick={() => void copy(getStaticClientId(), 'Client ID copiado.', 'No hay un Client ID guardado.')}
        >
          Copiar Client ID
        </button>
      )}
      {hasToken && (
        <>
          <button
            className="btn"
            type="button"
            onClick={() => void copy(
              getStaticRefreshToken(session),
              'Token copiado. Pegalo solo en el secreto SPOTIFY_REFRESH_TOKEN de GitHub Actions.',
              'Volvé a conectar Spotify antes de copiar el token.',
            )}
          >
            Copiar token de renovación
          </button>
          <button className="btn" type="button" onClick={download} disabled={busy}>Exportar reglas</button>
        </>
      )}
      {account && (
        <>
          <button className="btn" type="button" onClick={account.onViewDemo} disabled={account.disconnecting}>
            Ver demo
          </button>
          <button className="btn" type="button" onClick={account.onDisconnect} disabled={account.disconnecting}>
            Desconectar
          </button>
        </>
      )}
      <div role="status" className="empty:hidden">{notice}</div>
    </div>
  );
}
