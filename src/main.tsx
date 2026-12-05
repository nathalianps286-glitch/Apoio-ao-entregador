import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

let lastQuotaEventAt = 0;

// Google Maps Platform Error & Quota Defense
(window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
  window.setTimeout(() => {
    if (Date.now() - lastQuotaEventAt > 400) {
      window.dispatchEvent(new CustomEvent('gmp-invalid-key'));
    }
  }, 120);
};

const origError = console.error;
console.error = (...args: unknown[]) => {
  const msg = args.map((a) => String(a)).join(' ');
  if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
    lastQuotaEventAt = Date.now();
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    origError.apply(console, args);
    return;
  }
  if (
    msg.includes('InvalidKeyMapError') ||
    msg.includes('ApiNotActivatedMapError') ||
    msg.includes('RefererNotAllowedMapError') ||
    msg.includes('API key not valid') ||
    msg.includes('pass a valid API key')
  ) {
    window.dispatchEvent(new CustomEvent('gmp-invalid-key'));
    return;
  }
  origError.apply(console, args);
};

if (import.meta.env.DEV && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((regs) => {
      for (const r of regs) {
        r.unregister().catch(() => {});
      }
    })
    .catch(() => {});
}

createRoot(document.getElementById('root')!).render(<App />);
