<p align="center">
  <img src="public/favicon.svg" width="112" height="112" alt="Metastable logo: a ball resting in a shallow well of an energy curve" />
</p>

<h1 align="center">Metastable</h1>

<p align="center">
  <b>A reliability engineering lab.</b><br />
  Build a distributed system, break it on purpose, and watch it fail and recover, tick by tick, right in your browser.
</p>

<p align="center">
  <a href="https://wellcosta.github.io/metastable/"><img alt="Live demo" src="https://img.shields.io/badge/live%20demo-open%20the%20lab-3e7bfa?style=for-the-badge" /></a>
</p>

<p align="center">
  <a href="https://github.com/WellCosta/metastable/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/WellCosta/metastable/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="https://github.com/WellCosta/metastable/actions/workflows/pages.yml"><img alt="Pages" src="https://github.com/WellCosta/metastable/actions/workflows/pages.yml/badge.svg" /></a>
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white" />
  <img alt="No backend" src="https://img.shields.io/badge/backend-none-8b5cf6" />
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-green" /></a>
</p>

<p align="center">
  <a href="#-why-metastable">Why Metastable?</a> ·
  <a href="#-features">Features</a> ·
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-tests">Tests</a> ·
  <a href="#-how-it-works">How it works</a>
</p>

<p align="center">
  <img src="docs/demo.gif" width="860" alt="Metastable running the Retry storm scenario: the database slows down for 15 seconds and recovers, but the overloaded services never do." />
</p>

---

## 💡 Why "Metastable"?

Some outages don't end when their cause does. A slow database recovers, yet the system stays down: clients time out, retry, and the retries alone keep it overloaded. Engineers who spent a decade operating hyperscale systems gave this pattern a name, a **metastable failure**:

> "a bad state that persists even when the trigger is removed"
>
> Bronson et al., [*Metastable Failures in Distributed Systems*](https://sigops.org/s/conferences/hotos/2021/papers/hotos21-s11-bronson.pdf), HotOS '21

That's the logo too: a ball resting in a shallow dip. It looks stable, until one push sends it into the deeper well, and it can't climb back out on its own.

Metastable lets you build those systems, find the push, and test what gets them out.

## ✨ Features

- 🧱 **Drag-and-drop topologies**: clients, gateways, load balancers, services, caches, databases and queues, each with real capacity, queues and timeouts.
- 💥 **Chaos on a timeline**: kill nodes, slow them down, leak memory, drop packets or spike traffic, live or scheduled.
- ⏪ **Time travel**: pause, step ±1 or ±10 ticks, scrub back and forth. Every run is deterministic, so a seed and a scenario always replay the same way.
- 🧪 **Scripts**: model your own failure modes and controllers in sandboxed JavaScript, with per-request and per-tick hooks.
- 📊 **Before / after**: pin a run as a baseline, change one thing, and compare charts, deltas and settings side by side.
- 🔗 **Share anything**: a scenario, its live chaos and its seed fit in a link, a YAML file or a JSON export.
- 🌐 **Runs anywhere**: no backend. The engine runs in a Web Worker, entirely in your browser.

Try the built-in scenarios (retry storm, cache stampede, missing timeout, overload), or browse [`scenarios/`](https://github.com/WellCosta/metastable/blob/main/scenarios) for shared scenarios you can load, run and compare: reproductions of real incidents and what-if experiments. The first example recreates the November 2026 Microsoft 365 gateway outage, with and without adaptive overload protection. Have one of your own? Export it from the File menu and open a pull request.

## 🚀 Quick start

```bash
npm install
npm run dev          # http://localhost:5173
```

You need Node 22.12 or newer. Or skip the install and [open the live lab](https://wellcosta.github.io/metastable/).

## 🧪 Tests

```bash
npm test             # engine unit tests (determinism, time travel, preset dynamics, performance)
npm run e2e          # builds the test bundle and runs the Playwright flows (chromium, firefox, webkit)
npm run e2e -- --project=chromium   # one browser only
```

Each E2E flow records a video and screenshots under `test-results/`; the HTML report is in `playwright-report/`.

| Flow | Spec | Covers |
| --- | --- | --- |
| E2E-1 Build, run and observe (beginner) | `e2e/flow1-build-run-observe.spec.ts` | drag-and-drop canvas, node/traffic settings, live chaos, Monitor, request log, hop timeline |
| E2E-2 Time travel and determinism (advanced) | `e2e/flow2-time-travel.spec.ts` | scripts, ±1 tick, scrubbing, live chaos replay, share links, non-determinism detection |
| E2E-3 Intervention and before/after compare | `e2e/flow3-compare.spec.ts` | presets, pinned baseline, overlay charts, delta table, settings diff |

## 🔍 How it works

```
src/engine/   deterministic simulation (no DOM): sim.ts, runner.ts (snapshots + replay), scripts.ts,
              prng.ts (seeded PRNG + own ln/exp), presets.ts, worker.ts
src/ui/       React UI: Canvas (React Flow), Inspector, Monitor (uPlot), Timeline, Scripts, YAML
e2e/          Playwright flows
scenarios/    ready-to-load scenarios (YAML + share links)
```

### Determinism contract

State at any tick is a pure function of (scenario, seed, scripts, live chaos inputs, tick).
The engine snapshots every 500 ticks and replays from the nearest snapshot to show any tick.
Scripts get time only from `ctx.now`, randomness only from `ctx.random()`, and keep state only in `ctx.state`.
`Date`, `Math.random`, timers and network APIs are hidden from scripts. A state hash taken at each snapshot is
compared on replay; a mismatch flags the run as non-deterministic.

Scripts run behind the `ScriptRuntime` interface. The current runtime (`new Function` in the worker) has no
protection against infinite loops; a QuickJS-WASM runtime with an instruction budget can replace it later.

## 🔐 Security

Found a vulnerability? Please report it privately, as described in [SECURITY.md](SECURITY.md). Scripts that come with shared links or files stay off until you enable them, and run in a QuickJS sandbox with no network access.

## 📜 License

Apache License 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Release notes are in the [CHANGELOG](CHANGELOG.md).
