# ADR-0001: The script contract is frozen

- Status: Accepted
- Date: 2026-12-04

## Context

User scripts live outside this repository: in share links, exported files, YAML and IndexedDB. We cannot migrate them. Engine refactors must not break them, and must not silently change what they observe.

## Decision

The surface below is a public contract. Refactors keep it identical. Changing it is a deliberate, versioned change, not a side effect.

### Hooks

| Hook | Called | Return value honoured |
|---|---|---|
| `onRequest(ctx, req)` | when a request arrives at the script's node, before that node handles it | `{ reject: number }` rejects with that status; `{ cpuMultiplier: number > 0 }` scales the request's CPU cost |
| `onTick(ctx)` | once per tick, after that tick's events | none |
| named handler `(ctx, data)` | when a `ctx.schedule` delay expires | none |

`req` has: `id`, `type`, `priority` (`'high' | 'low'`), `payloadKB`, `key`, `attempt` (1-based).

### `ctx`

- `now` (virtual ms), `tick`
- `state`: plain JSON, the only state kept across calls (captured in snapshots)
- `random()`: the script's own seeded stream, independent of engine draws
- `metrics.window(name, ms, node?)` (average) and `metrics.rate(name, ms, node?)` (slope per bucket), over finalized 1 s buckets; `node` defaults to the script's node
- `node(id?)` → `{ id, up, queue, slotsUsed, memoryMB, set({ cpuMultiplier?, leakKB?, gatewayRate? }) }`
- `emit(name, value)`: custom metric for the current bucket
- `schedule(delayMs, handler, data?)`: `data` is copied as JSON
- `log(msg)`

### Metric names

`p50`, `p95`, `p99`, `throughput`, `goodput`, `errorRate`, `retries`, `attempts`; per node: `cpu`, `queue`, `memory`, `arrivals`. Any other name reads a custom metric (0 if never emitted).

### Sandbox guarantees

No `Date`, no `Math.random` (throws), no network, storage, timers or host globals. A deterministic operation budget stops a runaway hook; the script then stays stopped.

### Ordering and determinism

For a given seed and scenario, the following are part of the contract:
- the order of hook calls within a tick
- the order of same-instant scheduled handlers relative to other events
- the values every `ctx` read returns

## Consequences

- Refactors must leave a golden snapshot unchanged. It runs scenarios with scripts that touch every member above, and records `scriptState`, custom metrics and the bucket series.
- A change that alters what scripts observe needs all of the following:
  - It lands on its own, separate from any refactor.
  - It updates this ADR.
  - It adds a `CHANGELOG.md` entry stating that script and replay results change. Example: `node().queue` starting to count a leaky gateway's queue.
- Adding to the contract (new `ctx` members, hooks or metric names) is allowed. Removing or renaming any of them is not.
