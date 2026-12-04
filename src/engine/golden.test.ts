// Golden snapshot: the refactor oracle for the engine (see docs/adr/0001-script-contract.md).
//
// Runs a fixed set of scenarios and records what users and scripts observe: the per-second
// buckets, the request log, script state and script errors. A refactor must leave this file's
// snapshot unchanged. It deliberately does not use Runner.hash(), which hashes internal state:
// moving state between modules changes that hash without changing behaviour.
//
// When a case fails, `buckets` points at the first second whose output changed, and
// `summary` shows the size of the change. Only update the snapshot (vitest -u) for a
// deliberate behaviour change, landed on its own with a CHANGELOG entry.

import { beforeAll, describe, expect, it } from 'vitest';
import { defaultPolicy, makeEdge, makeNode } from './defaults';
import { presetById } from './presets';
import { Runner } from './runner';
import { initScripting } from './scripts';
import { summarize } from './summary';
import { fromYaml } from '../ui/share';
import type { ChaosAction, NodeCfg, Scenario, ScriptCfg, Wave } from './types';

beforeAll(() => initScripting());

// ---------- digest helpers ----------

/** FNV-1a, 32 bit, as 8 hex chars. Collisions do not matter here: it only flags change. */
function fnv(text: string, h = 0x811c9dc5): number {
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}
const hex = (h: number) => h.toString(16).padStart(8, '0');
const round = (x: number) => Math.round(x * 1000) / 1000;

function observe(sc: Scenario, seconds: number) {
  const r = new Runner(sc);
  r.seek(Math.round((seconds * 1000) / sc.tickMs));
  const series = r.visibleSeries();
  let logHash = 0x811c9dc5;
  for (const e of r.log) logHash = fnv(JSON.stringify(e), logHash);
  const summary = Object.fromEntries(Object.entries(summarize(series)).map(([k, v]) => [k, round(v)]));
  const scriptState = Object.fromEntries(Object.entries(r.sim.s.scriptState).map(([id, st]) => [id, hex(fnv(JSON.stringify(st)))]));
  const out = {
    summary,
    buckets: series.map((b) => `${b.index}:${hex(fnv(JSON.stringify(b)))}`),
    log: { entries: r.log.length, hash: hex(logHash) },
    scriptState,
    scriptErrors: r.scriptErrors(),
    nondeterministic: r.nondeterministic,
  };
  r.dispose();
  return out;
}

// ---------- scenario builders ----------

const preset = (id: string, seconds: number): Scenario => {
  const s = presetById(id)!.build();
  s.durationMs = seconds * 1000;
  return s;
};
const node = (s: Scenario, id: string): NodeCfg => s.nodes.find((n) => n.id === id)!;

/** overload-rate-limit with the limiter on: client → gw → lb → api-1, api-2. */
function gatewayStack(seconds: number, algo: 'token' | 'leaky'): Scenario {
  const s = preset('overload-rate-limit', seconds);
  node(s, 'gw').gateway = { enabled: true, algo, ratePerSec: 700, burst: 100, respBytes: 512 };
  return s;
}

function withWave(wave: Partial<Wave>, seconds = 30): Scenario {
  const s = preset('overload-rate-limit', seconds);
  node(s, 'client').client!.wave = { shape: 'steady', rps: 300, peakRps: 1100, startMs: 5000, durationMs: 10000, points: [], ...wave };
  return s;
}

/** Fire-and-forget path: client → api → queue → worker → db. */
function queuePipeline(seconds: number): Scenario {
  const c = makeNode('client', 'client');
  c.client!.wave = { shape: 'spike', rps: 300, peakRps: 900, startMs: 5000, durationMs: 8000, points: [] };
  const api = makeNode('service', 'api');
  const q = makeNode('queue', 'q');
  q.queue = { partitions: 3, capacity: 3000, consumerRate: 400 };
  const worker = makeNode('service', 'worker');
  worker.service!.cpuModel = 'linear';
  const db = makeNode('database', 'db');
  db.database = { pool: 20, readMs: 10, maxQueue: 100, slowK: 4 };
  return {
    version: 1, name: 'Queue pipeline', seed: 'golden-queue', tickMs: 10, durationMs: seconds * 1000,
    nodes: [c, api, q, worker, db],
    edges: [makeEdge('e1', 'client', 'api'), makeEdge('e2', 'api', 'q'), makeEdge('e3', 'q', 'worker'), makeEdge('e4', 'worker', 'db')],
    chaos: [], scripts: [],
  };
}

// Scripts that, between them, touch every member of the ADR-0001 contract.
const CONTRACT_TICK = `
var METRICS = ['p50','p95','p99','throughput','goodput','errorRate','retries','attempts','cpu','queue','memory','arrivals','myMetric'];
function onTick(ctx) {
  if (ctx.tick % 100 !== 0) return;
  var s = ctx.state;
  s.samples = s.samples || [];
  var row = { now: ctx.now, tick: ctx.tick, r: ctx.random() };
  for (var i = 0; i < METRICS.length; i++) {
    row['w_' + METRICS[i]] = ctx.metrics.window(METRICS[i], 3000, TARGET);
    row['r_' + METRICS[i]] = ctx.metrics.rate(METRICS[i], 3000, TARGET);
  }
  var n = ctx.node(TARGET);
  row.node = [n.id, n.up, n.queue, n.slotsUsed, n.memoryMB];
  s.samples.push(row);
  ctx.emit('myMetric', ctx.tick);
  if (ctx.tick === 500) { ctx.node(TARGET).set(SET_A); ctx.schedule(2500, 'restore', { by: 'tick', at: ctx.tick }); }
  if (ctx.tick === 1500) ctx.log('checkpoint ' + n.queue);
}
function restore(ctx, data) {
  ctx.state.restored = { data: data, now: ctx.now };
  ctx.node(TARGET).set(SET_B);
}`;

const CONTRACT_REQUEST = `
function onRequest(ctx, req) {
  var s = ctx.state;
  s.n = (s.n || 0) + 1;
  s.kb = (s.kb || 0) + req.payloadKB;
  s.keys = (s.keys || 0) + req.key;
  s.attempts = (s.attempts || 0) + req.attempt;
  s.low = (s.low || 0) + (req.priority === 'low' ? 1 : 0);
  s.types = s.types || {};
  s.types[req.type] = (s.types[req.type] || 0) + 1;
  if (req.id % 37 === 0) return { reject: 503 };
  if (req.id % 5 === 0) return { cpuMultiplier: 2.5 };
}`;

function contractScripts(target: string, setA: object, setB: object): ScriptCfg[] {
  const head = `var TARGET = ${JSON.stringify(target)}; var SET_A = ${JSON.stringify(setA)}; var SET_B = ${JSON.stringify(setB)};`;
  return [
    { id: 'observer', name: 'Observer', nodeId: null, code: head + CONTRACT_TICK },
    { id: 'gatekeeper', name: 'Gatekeeper', nodeId: target, code: CONTRACT_REQUEST },
  ];
}

// ---------- cases ----------

const yamlFiles = import.meta.glob('../../scenarios/*.yaml', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

const CASES: Array<[string, () => Scenario, number]> = [
  // presets, as shipped
  ['preset missing-timeout', () => preset('missing-timeout', 40), 40],
  ['preset retry-storm', () => preset('retry-storm', 45), 45],
  ['preset cache-stampede', () => preset('cache-stampede', 45), 45],
  ['preset overload-rate-limit', () => preset('overload-rate-limit', 45), 45],
  // shared scenarios (with scripts). They diverge from each other at 64 s and the outage peaks
  // around 80 s; the adaptive one runs scripts ~3x slower, so it stops earlier to keep CI fast.
  ...Object.entries(yamlFiles).map(([path, text]): [string, () => Scenario, number] => {
    const name = path.split('/').pop()!;
    const seconds = name.includes('adaptive') ? 40 : 80;
    return [`file ${name}`, () => { const s = fromYaml(text); s.durationMs = Math.min(s.durationMs, seconds * 1000); return s; }, seconds];
  }),

  // cache: eviction policy, TTL jitter, coalescing
  ...(['lru', 'lfu'] as const).map((policy): [string, () => Scenario, number] => [`cache ${policy} under eviction pressure`, () => {
    const s = preset('cache-stampede', 30);
    node(s, 'client').client!.keys = { count: 400, zipfS: 0.8 };
    node(s, 'cache').cache = { capacity: 40, policy, ttlMs: 8000, ttlJitterPct: 30, coalesce: true, hitMs: 1 };
    s.chaos = [{ atMs: 12000, type: 'kill', target: 'cache', value: 0, durationMs: 2000 }];
    return s;
  }, 30]),

  // calls: breaker on the client policy and on edge policies, backoff, jitter, retry budget
  ['breaker, backoff, jitter and retry budget', () => {
    const s = preset('retry-storm', 45);
    node(s, 'client').client!.policy = defaultPolicy({
      timeoutMs: 500,
      retry: { maxRetries: 3, backoff: 'exponential', baseMs: 100, maxMs: 2000, jitter: 'full', budgetPct: 10 },
      breaker: { enabled: true, errorThreshold: 0.3, windowMs: 2000, openMs: 1000, minRequests: 10 },
    });
    for (const e of s.edges) if (e.target === 'db') e.policy = defaultPolicy({
      timeoutMs: 150,
      retry: { maxRetries: 2, backoff: 'exponential', baseMs: 20, maxMs: 200, jitter: 'none', budgetPct: 0 },
      breaker: { enabled: true, errorThreshold: 0.5, windowMs: 1000, openMs: 500, minRequests: 5 },
    });
    return s;
  }, 45],
  ['retries without backoff, unlimited budget', () => {
    const s = preset('retry-storm', 40);
    for (const e of s.edges) if (e.target === 'db') e.policy = defaultPolicy({ timeoutMs: 100, retry: { maxRetries: 2, backoff: 'none', baseMs: 50, maxMs: 2000, jitter: 'none', budgetPct: 0 }, breaker: defaultPolicy().breaker });
    return s;
  }, 40],

  // gateway: token and leaky bucket. Known bug, recorded as-is: the leaky bucket only spaces out
  // requests that are already queued, so an empty queue forwards every arrival at once and the
  // limit never applies. Fixing it changes this snapshot on purpose, in its own change.
  ['gateway token bucket', () => gatewayStack(45, 'token'), 45],
  ['gateway leaky bucket', () => gatewayStack(45, 'leaky'), 45],

  // load balancer algorithms and health checks
  ...(['least', 'p2c', 'rr'] as const).map((algo): [string, () => Scenario, number] => [`lb ${algo} with a dead backend`, () => {
    const s = preset('overload-rate-limit', 30);
    node(s, 'lb').lb = { algo, healthCheckMs: 1500 };
    s.chaos = [{ atMs: 8000, type: 'kill', target: 'api-2', value: 0, durationMs: 6000 }];
    return s;
  }, 30]),

  // traffic: every wave shape, closed loop, request mix
  ['wave ramp', () => withWave({ shape: 'ramp' }), 30],
  ['wave step', () => withWave({ shape: 'step' }), 30],
  ['wave daily', () => withWave({ shape: 'daily', durationMs: 20000 }), 30],
  ['wave custom', () => withWave({ shape: 'custom', points: [[0, 100], [6000, 900], [9000, 200], [20000, 1200]] }), 30],
  ['closed loop users', () => {
    const s = preset('overload-rate-limit', 30);
    Object.assign(node(s, 'client').client!, { loop: 'closed', users: 300, thinkMs: 80 });
    return s;
  }, 30],

  // service: CPU models, bulkhead, memory leak crash and restart
  ['service cpu models and bulkhead', () => {
    const s = preset('overload-rate-limit', 40);
    Object.assign(node(s, 'api-1').service!, { cpuModel: 'linear', cpuPerKB: 0.3, bulkhead: 8 });
    Object.assign(node(s, 'api-2').service!, { cpuModel: 'quadratic', cpuPerKB: 0.01, bulkhead: 8 });
    return s;
  }, 40],

  // queue kind and fire-and-forget calls
  ['queue pipeline', () => queuePipeline(30), 30],

  // every chaos type, plus base packet loss
  ['all chaos types', () => {
    const s = preset('overload-rate-limit', 40);
    s.edges.find((e) => e.id === 'e-lb-api1')!.lossPct = 1;
    const chaos: ChaosAction[] = [
      { atMs: 4000, type: 'slow', target: 'api-1', value: 4, fraction: 0.5, durationMs: 6000 },
      { atMs: 6000, type: 'drop', target: 'e-lb-api2', value: 20, durationMs: 5000 },
      { atMs: 8000, type: 'spike', target: '*', value: 2, durationMs: 4000 },
      { atMs: 14000, type: 'kill', target: 'api-2', value: 0, durationMs: 0 },
      { atMs: 18000, type: 'restart', target: 'api-2', value: 0, durationMs: 0 },
      { atMs: 20000, type: 'leak', target: 'api-1', value: 4096, durationMs: 0 },
    ];
    s.chaos = chaos;
    return s;
  }, 40],

  // the script contract (ADR-0001): every ctx member, both hooks, scheduled handlers
  ['script contract on a database', () => {
    const s = preset('missing-timeout', 40);
    node(s, 'client').client!.mix.push({ name: 'POST /report', weight: 0.3, priority: 'low', payloadP50KB: 16, payloadP99KB: 128 });
    s.scripts = contractScripts('db', { cpuMultiplier: 1.8, leakKB: 0 }, { cpuMultiplier: 1 });
    return s;
  }, 40],
  ['script contract on a leaky gateway', () => {
    const s = gatewayStack(40, 'leaky');
    s.scripts = contractScripts('gw', { gatewayRate: 300 }, { gatewayRate: null });
    return s;
  }, 40],
  ['script contract on a service', () => {
    const s = preset('overload-rate-limit', 40);
    s.scripts = contractScripts('api-1', { cpuMultiplier: 1.5, leakKB: 64 }, { leakKB: 0, cpuMultiplier: 1 });
    return s;
  }, 40],
];

describe('golden snapshot: refactors must not change what users and scripts observe', () => {
  for (const [name, build, seconds] of CASES) {
    it(name, () => {
      const o = observe(build(), seconds);
      expect(o.nondeterministic).toBeNull();
      expect(o).toMatchSnapshot();
    });
  }
});
