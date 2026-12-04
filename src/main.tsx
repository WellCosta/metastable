import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { sim } from './ui/simClient';
import './ui/styles.css';

// Read-only test hooks, only in test builds (`vite build --mode test`). Production builds leave them out.
if (import.meta.env.MODE === 'test') {
  (window as any).__sim = {
    get tick() { return sim.get().tick; },
    get frontier() { return sim.get().frontier; },
    get status() { return sim.get().playing ? 'playing' : 'idle'; },
    get nondeterministic() { return sim.get().nondeterministic; },
    get inputs() { return sim.get().inputs; },
    hash: () => sim.hash().then((h) => h.hash),
    waitIdle: () => sim.waitIdle(),
  };
}

if (import.meta.env.PROD && import.meta.env.MODE !== 'test' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => undefined);
}

// Clickjacking defense. GitHub Pages cannot send the frame-ancestors or X-Frame-Options headers, and
// frame-ancestors is ignored in a <meta> CSP, so the app refuses to run inside a frame instead (OWASP's
// fallback). A framing page that blocks scripts gets an empty page, which is just as safe.
const framed = (() => { try { return window.self !== window.top; } catch { return true; } })();

if (framed) {
  const root = document.getElementById('root')!;
  root.setAttribute('data-testid', 'framed-warning');
  root.style.cssText = 'padding:24px;font:15px system-ui,sans-serif;color:#e6e8eb';
  root.append('Metastable cannot run inside another page, to protect you from clickjacking. ');
  const link = Object.assign(document.createElement('a'), { href: location.href, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open it in its own tab' });
  link.style.color = '#3e7bfa';
  root.append(link);
} else {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
