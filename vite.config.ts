import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // GitHub Pages serves the site from /<repo>/; local dev and tests use '/'.
  base: (globalThis as any).process?.env?.BASE_PATH ?? '/', // Node's process; the project has no @types/node
  plugins: [react()],
  worker: { format: 'es' },
  // The engine tests run whole simulations; the 5 s default is too tight on slow machines.
  test: { include: ['src/**/*.test.ts'], testTimeout: 60_000 },
} as any);
