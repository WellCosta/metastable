# Metastable: agent guide

Metastable is a deterministic, browser-only distributed-systems simulator (React 18 + TypeScript + Vite).
There is no backend: the engine runs in a Web Worker and saved data lives in IndexedDB.

## Codebase structure

- `src/engine/`: the simulator. Pure TypeScript, no DOM, no React.
  - `sim/`: tick-by-tick simulation. Its interface is the `Sim` class in `sim/index.ts`; the header there maps each part to its module (traffic, calls with `retry.ts`/`breaker.ts`, jobs, chaos, scripting, telemetry). Node kinds live in `sim/nodes/`, one module each behind `NodeBehavior`. `runner.ts`: run/seek/replay on top of it.
  - `golden.test.ts`: the refactor oracle. A change to `sim/` that keeps behaviour must leave its snapshot unchanged; update it (`vitest -u`) only for a deliberate behaviour change, landed on its own.
  - `worker.ts`: the Web Worker that owns all simulation state. The UI talks to it only through the `Cmd` messages defined there.
  - `codec.ts`: the single strict decoder for every scenario from a link, file, YAML editor or storage.
  - `scripts.ts`: user scripts in a QuickJS (WebAssembly) sandbox with a deterministic operation budget.
  - `prng.ts`: deterministic randomness and math. `types.ts`: the scenario model. `presets.ts`/`defaults.ts`: built-in scenarios.
- `src/ui/`: React components. `simClient.ts` wraps the worker; `db.ts` is Dexie (IndexedDB); `share.ts` encodes links.
  - UI strings live in `src/ui/i18n/en.ts` and are read with `t('key')`. Add new strings there, not inline.
- `e2e/`: Playwright flows. `scenarios/`: shared example scenarios (YAML + link).
- `vite.config.ts`: injects the Content Security Policy `<meta>` tag at build time. `src/main.tsx`: the frame guard and the test-only `window.__sim` hooks.

## Commands

Node >= 22.12. Install with `npm ci`.

```bash
npm run dev         # Vite dev server
npm run typecheck   # tsc --noEmit
npm test            # Vitest unit + property tests (src/**/*.test.ts)
npm run e2e         # builds dist-test, then Playwright in chromium, firefox, webkit
npx playwright test e2e/flow1-build-run-observe.spec.ts --project=chromium   # one spec, one browser
```

CI (`.github/workflows/ci.yml`) runs typecheck, unit tests and all E2E specs in all three browsers. That is the merge gate.

## Before you finish a change

1. `npm run typecheck` and `npm test` always.
2. If you touched `src/ui/`, `index.html`, `src/main.tsx`, `vite.config.ts` or the worker protocol, also run the relevant E2E spec (at least in chromium). Rerun `npm run build:test` first if you are invoking Playwright directly: E2E runs against `dist-test`, not the dev server.
3. Add a line under `## [Unreleased]` in `CHANGELOG.md` for any user-visible change (Keep a Changelog sections: Added, Changed, Fixed, Security).

## Rules that must not break

- **Determinism.** A seed and a scenario must replay identically in every browser.
  - In `src/engine/`, never use `Math.random`, `Date`, timers or `Math.log/exp/pow` (or other approximated `Math` functions such as `sin`/`cos`): use `prng.ts` (`next`, `ln`, `exp`, `pow`, …). Only exactly specified IEEE operations are safe.
  - Scripts get randomness only through `ctx.random()`. Their budget counts operations, never wall-clock time.
- **Security model** (see `SECURITY.md`). Do not weaken any of its four layers without being asked:
  - Scripts from links or files stay off until the user clicks **Enable scripts**.
  - Scripts run only in the QuickJS sandbox. Never use `eval`, `new Function` or the worker's own globals for them.
  - The CSP (in `vite.config.ts`) keeps `connect-src 'none'` and no `unsafe-eval`. The app must make no network requests.
  - Every external scenario goes through `codec.ts`. If you add a scenario field, add it to the decoder (with range checks) and its tests.
- **Engine/UI boundary.** Simulation state lives only in the worker. The UI must not import `sim.ts`/`runner.ts` directly; add a `Cmd` instead.
- **Test hooks.** `window.__sim` exists only in `--mode test` builds (`src/main.tsx`). Keep it read-only and out of production.

## Naming

- Spell out words in type and interface names: `ServiceConfig`, `ScriptContext`, `LoadBalancerConfig`, not `ServiceCfg`, `ScriptCtx`, `LbCfg`. Older code still uses abbreviations (`*Cfg` in `types.ts`); don't copy them, and don't rename them unless asked.
- Give functions semantic names that say what they do or return, so a call site reads without opening the function: `applyRetryBackoff(request)`, `isCircuitOpen(node)`, not `handle(r)`, `process(x)`, `doStuff()`. Use a verb for actions and `is`/`has`/`can` for booleans.

## Writing tests

- Every change that alters behaviour must come with a test that covers it, added in the same change: a test that fails without the change and passes with it. Refactors that keep behaviour need the existing tests to still pass.
- Engine behaviour: Vitest in `src/engine/*.test.ts`. Decoder changes need a property test with `fast-check` in `codec.test.ts`.
- User flows: Playwright in `e2e/`, using helpers from `e2e/helpers.ts`. Wait on `expect(...)` or `window.__sim` state, never on fixed sleeps.
- For a UI bug, name the regression spec `e2e/bug-<short-name>.spec.ts`.

## Commits and PRs

- Short imperative subject, no prefix: `Add a Help menu and an About dialog`.
- Commit or push only when asked. Keep dependency versions pinned exactly (no `^`).
