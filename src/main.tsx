import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { callbackPath, completeLogin } from './lib/auth';
import { save } from './lib/storage';

async function start() {
  // Spotify only accepts loopback redirect URIs written as an IP address.
  if (window.location.hostname === 'localhost') {
    window.location.replace(window.location.href.replace('//localhost', '//127.0.0.1'));
    return;
  }
  let loginError: Error | null = null;
  if ([callbackPath(), `${callbackPath()}/`].includes(window.location.pathname)) {
    try {
      await completeLogin(window.location.search);
      save('mode', 'spotify');
    } catch (error) {
      loginError = error instanceof Error ? error : new Error(String(error));
    }
    window.history.replaceState(null, '', import.meta.env.BASE_URL);
  }
  createRoot(document.getElementById('root')!).render(<App loginError={loginError} />);
}

void start();
