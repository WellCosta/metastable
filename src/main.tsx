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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
