# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- A GitHub icon in the header and a Help menu with an About dialog (version, license, links to the source, issues, discussions, release notes and security policy).
- Open Graph and X (Twitter) tags, and a social preview image served with the site, so shared links show a proper card.
- A demo GIF and a shared-scenarios section in the README.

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
