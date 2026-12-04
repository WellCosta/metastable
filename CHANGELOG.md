# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security

- Scripts in shared links and imported files stay off until you enable them, with their code shown for review. Before, opening a link ran its scripts straight away.
- Scripts run in a QuickJS (WebAssembly) sandbox instead of `new Function`: no network, storage, page or host globals, and a deterministic operation budget that stops runaway scripts. Scripts could previously reach the worker's network APIs.
- A Content Security Policy (`connect-src 'none'`, no JavaScript `eval`) applies to the page and the engine worker, so the app cannot send requests anywhere.
- Scenarios from links, files, the YAML editor and saved storage go through one strict decoder: known fields only, finite numbers in range, unique ids and valid references, size limits, and no YAML anchors or aliases. A malformed or hostile scenario is refused with a message instead of hanging or crashing the engine.
- The app refuses to run inside a frame, so it cannot be clickjacked (GitHub Pages cannot send `frame-ancestors` or `X-Frame-Options` headers).

### Added

- A GitHub icon in the header and a Help menu with an About dialog (version, license, links to the source, issues, discussions, release notes and security policy).
- Open Graph and X (Twitter) tags, and a social preview image served with the site, so shared links show a proper card.
- A demo GIF and a shared-scenarios section in the README.

### Fixed

- The gateway's leaky-bucket limiter now holds its rate. Before, it only spaced out requests that were already queued, so traffic arriving one request at a time passed straight through and the limit never applied (1,500 req/s in, ~1,480 req/s out at a 700 req/s limit, and no 429s). Runs and replays of scenarios that use a leaky-bucket gateway, including what their scripts observe, change accordingly.

## [0.1.0] - 2026-12-03

First public release.

### Added

- Deterministic, browser-only distributed-systems simulator: clients, gateways, load balancers, services, caches, databases and queues, with capacity, queues, timeouts, retries, circuit breakers and rate limiting.
- Chaos actions, live or scheduled: kill, restart, slow down, memory leak, packet drop and traffic spikes.
- Time travel: step by 1 or 10 ticks, scrub the timeline, and replay any tick exactly from a seed. A state hash flags non-deterministic runs.
- Sandboxed scripts with per-request and per-tick hooks, for modelling failure modes and overload controllers.
- Monitor tab with charts, a request log with per-hop timelines, and a pinned baseline with before and after comparison.
- Sharing and import/export: share links, YAML, JSON and telemetry CSV.
- Built-in scenarios (retry storm, cache stampede, missing timeout, overload) and a reproduction of the November 2026 Microsoft 365 gateway outage, with adaptive and proportional overload protection variants in `scenarios/`.
- Metastable branding, a File and Share menu bar, a single play, pause and replay button, and a run-complete overlay.
- GitHub Pages deployment of the live demo, and Playwright end-to-end tests for the main flows and for regressions.

### Fixed

- A half-open circuit breaker counted its own rejections as failures, so recovery depended on luck.
- Dragging a node could make the canvas look cleared: nodes blinked out of view on every frame while a run played, and a press that missed pulled the whole topology away.
- The playback bar stretched to fill the window after importing a scenario file.

[Unreleased]: https://github.com/WellCosta/metastable/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/WellCosta/metastable/releases/tag/v0.1.0
