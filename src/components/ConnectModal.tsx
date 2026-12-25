import { useEffect, useState } from 'react';
import { invalidClientIdMessage, isStaticMode, isValidClientId, preferredClientId, redirectUri, startLogin } from '../lib/auth';
import { load, save } from '../lib/storage';
import { Modal } from './Modal';

export function ConnectModal({ onClose }: { onClose(): void }) {
  const [clientId, setClientId] = useState(() => load('clientId', preferredClientId));
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isStaticMode()) return;
    fetch('/api/config')
      .then((r) => r.json())
      .then((c) => c.spotifyClientId && setClientId((current) => current || c.spotifyClientId))
      .catch(() => {});
  }, []);

  const connect = async () => {
    const id = clientId.trim();
    if (!id) return;
    if (!isValidClientId(id)) {
      setError(invalidClientIdMessage);
      return;
    }
    try {
      save('clientId', id);
      await startLogin(id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Modal title="Conectar con Spotify" onClose={onClose}>
      <ol className="mb-4 list-decimal space-y-2 pl-5 text-sm text-neutral-300">
        <li>
          Entra a{' '}
          <a className="text-accent underline" href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer">
            developer.spotify.com/dashboard
          </a>{' '}
          y crea una app marcando “Web API”. Spotify exige que el dueño de la app tenga Premium.
        </li>
        <li>
          En “Redirect URIs” registra exactamente:
          <div className="mt-1 flex gap-2">
            <code className="field flex-1 break-all">{redirectUri()}</code>
            <button
              className="btn"
              onClick={() => navigator.clipboard?.writeText(redirectUri()).then(() => setCopied(true))}
            >
              {copied ? '¡Copiado!' : 'Copiar'}
            </button>
          </div>
        </li>
        <li>Si vas a entrar con una cuenta distinta a la del dueño, agrégala en “User Management”.</li>
        <li>Pega aquí el Client ID. No hace falta el Client Secret.</li>
      </ol>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void connect();
        }}
      >
        <input className="field flex-1" aria-label="Client ID" aria-invalid={Boolean(error)} aria-describedby={error ? 'client-id-error' : undefined} placeholder="Client ID" value={clientId} onChange={(e) => (setClientId(e.target.value), setError(''))} />
        <button className="btn-primary" disabled={!clientId.trim()}>
          Conectar
        </button>
      </form>
      {error && <p id="client-id-error" role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
      <p className="mt-3 text-xs text-neutral-500">
        {isStaticMode()
          ? 'La sesión queda guardada en este navegador. Para sincronizar con la app cerrada, configurá GitHub Actions.'
          : 'La sesión queda guardada solo en este navegador. Las playlists se sincronizan mientras la app esté abierta (y al volver a abrirla).'}
      </p>
    </Modal>
  );
}
