import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Content-Security-Policy for built pages (not the dev server, whose hot reload needs a websocket).
// GitHub Pages cannot send headers, so it goes in a <meta> tag; the engine worker inherits it.
// connect-src 'none': nothing in the page or the engine may reach the network (no CSRF, no exfiltration).
// 'wasm-unsafe-eval' lets QuickJS compile; no 'unsafe-eval', so JavaScript eval stays blocked.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "connect-src 'none'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export default defineConfig({
  // GitHub Pages serves the site from /<repo>/; local dev and tests use '/'.
  base: (globalThis as any).process?.env?.BASE_PATH ?? '/', // Node's process; the project has no @types/node
  plugins: [
    react(),
    {
      name: 'content-security-policy',
      apply: 'build',
      transformIndexHtml: (html: string) => html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
    },
  ],
  worker: { format: 'es' },
  // The engine tests run whole simulations; the 5 s default is too tight on slow machines.
  test: { include: ['src/**/*.test.ts'], testTimeout: 60_000 },
} as any);
