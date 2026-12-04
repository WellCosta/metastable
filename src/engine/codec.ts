// Strict decoder for scenarios that come from outside: share links, imported files, YAML, saved data.
// Anything that passes is a fresh copy with only known keys, finite numbers in range, unique ids and
// valid references, so the engine never sees a type it does not expect. Nothing here throws.

import type { InputEvent, Scenario } from './types';

export const LIMITS = {
  fileChars: 1_000_000, // imported file
  linkChars: 20_000, // compressed share link (the largest shipped scenario is about 10 000)
  decodedChars: 1_000_000, // share link after decompression
  nodes: 200,
  edges: 1000,
  chaos: 500,
  scripts: 20,
  inputs: 10_000,
  scriptChars: 50_000,
  str: 200,
  durationMs: 3_600_000,
  ticks: 1_000_000,
  errors: 20,
};

type S =
  | { t: 'num'; min: number; max: number; int?: boolean }
  | { t: 'str'; max: number }
  | { t: 'bool' }
  | { t: 'enum'; v: readonly string[] }
  | { t: 'nullable'; of: S }
  | { t: 'arr'; of: S; max: number }
  | { t: 'tuple'; of: S[] }
  | { t: 'obj'; f: Record<string, S>; opt?: Record<string, S> };

const num = (min: number, max: number): S => ({ t: 'num', min, max });
const int = (min: number, max: number): S => ({ t: 'num', min, max, int: true });
const str = (max = LIMITS.str): S => ({ t: 'str', max });
const bool: S = { t: 'bool' };
const oneOf = (...v: string[]): S => ({ t: 'enum', v });
const obj = (f: Record<string, S>, opt: Record<string, S> = {}): S => ({ t: 'obj', f, opt });
const MS = 3_600_000;

const policy = obj({
  timeoutMs: { t: 'nullable', of: num(0, MS) },
  retry: obj({ maxRetries: int(0, 100), backoff: oneOf('none', 'exponential'), baseMs: num(0, MS), maxMs: num(0, MS), jitter: oneOf('none', 'full'), budgetPct: num(0, 1000) }),
  breaker: obj({ enabled: bool, errorThreshold: num(0, 1), windowMs: num(0, MS), openMs: num(0, MS), minRequests: int(0, 1e6) }),
});
const hw = obj({ size: oneOf('S', 'M', 'L', 'custom'), cores: int(1, 1024), memoryMB: num(1, 1e7), workerSlots: int(1, 1e6) });
const client = obj({
  wave: obj({
    shape: oneOf('steady', 'ramp', 'step', 'spike', 'daily', 'custom'),
    rps: num(0, 1e5), peakRps: num(0, 1e5), startMs: num(0, MS), durationMs: num(0, MS),
    points: { t: 'arr', of: { t: 'tuple', of: [num(0, MS), num(0, 1e5)] }, max: 1000 },
  }),
  loop: oneOf('open', 'closed'),
  users: int(0, 1e5),
  thinkMs: num(0, MS),
  mix: { t: 'arr', max: 50, of: obj({ name: str(), weight: num(0, 1e6), priority: oneOf('high', 'low'), payloadP50KB: num(0, 1e6), payloadP99KB: num(0, 1e6) }) },
  keys: obj({ count: int(1, 1e6), zipfS: num(0, 10) }),
  policy,
});
const service = obj({
  cpuCostMs: num(0.01, 1e6), cpuModel: oneOf('constant', 'linear', 'quadratic'), cpuPerKB: num(0, 1e6), slowK: num(0, 1000),
  maxQueue: int(0, 1e6), baseMemMB: num(0, 1e7), restartMs: num(0, MS), bulkhead: int(0, 1e6),
});
const database = obj({ pool: int(1, 1e6), readMs: num(0.01, 1e6), maxQueue: int(0, 1e6), slowK: num(0, 1000) });
const cache = obj({ capacity: int(0, 1e7), policy: oneOf('lru', 'lfu'), ttlMs: num(0, MS), ttlJitterPct: num(0, 1000), coalesce: bool, hitMs: num(0, 1e6) });
const gateway = obj({ enabled: bool, algo: oneOf('token', 'leaky'), ratePerSec: num(0, 1e6), burst: num(0, 1e6), respBytes: num(0, 1e9) });
const lb = obj({ algo: oneOf('rr', 'least', 'p2c'), healthCheckMs: num(0, MS) });
const queue = obj({ partitions: int(1, 1000), capacity: int(0, 1e7), consumerRate: num(0, 1e6) });

const KINDS = ['client', 'gateway', 'lb', 'service', 'cache', 'database', 'queue'] as const;
const node = obj({ id: str(100), kind: oneOf(...KINDS), label: str(), x: num(-1e6, 1e6), y: num(-1e6, 1e6) }, { hw, client, service, database, cache, gateway, lb, queue });
const edge = obj({ id: str(100), source: str(100), target: str(100), latencyMs: num(0, 1e5), latencyP99Ms: num(0, 1e5), bandwidthMBps: num(0.001, 1e6), lossPct: num(0, 100), policy });
const CHAOS = ['kill', 'restart', 'slow', 'spike', 'leak', 'drop'] as const;
const chaos = obj({ atMs: num(0, MS), type: oneOf(...CHAOS), target: str(100), value: num(-1e6, 1e6) }, { fraction: num(0, 1), durationMs: num(0, MS) });
const script = obj({ id: str(100), name: str(), nodeId: { t: 'nullable', of: str(100) }, code: str(LIMITS.scriptChars) });
const scenario = obj({
  name: str(), seed: str(), tickMs: int(1, 1000), durationMs: num(1, LIMITS.durationMs),
  nodes: { t: 'arr', of: node, max: LIMITS.nodes }, edges: { t: 'arr', of: edge, max: LIMITS.edges },
}, { version: num(1, 1), chaos: { t: 'arr', of: chaos, max: LIMITS.chaos }, scripts: { t: 'arr', of: script, max: LIMITS.scripts } });

const REQUIRED_BY_KIND: Record<(typeof KINDS)[number], string[]> = {
  client: ['client'], gateway: ['gateway'], lb: ['lb'], service: ['hw', 'service'], cache: ['cache'], database: ['hw', 'database'], queue: ['queue'],
};

type Failure = { ok: false; errors: string[] };
export type ScenarioResult = { ok: true; scenario: Scenario } | Failure;
export type InputsResult = { ok: true; inputs: InputEvent[] } | Failure;

class Errs {
  list: string[] = [];
  add(path: string, msg: string) {
    if (this.list.length < LIMITS.errors) this.list.push(`${path || 'scenario'}: ${msg}`);
    else if (this.list.length === LIMITS.errors) this.list.push('…and more');
  }
}

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};

function check(s: S, v: unknown, path: string, e: Errs): any {
  switch (s.t) {
    case 'num':
      if (typeof v !== 'number' || !Number.isFinite(v)) { e.add(path, 'must be a finite number'); return undefined; }
      if ((s.int && !Number.isInteger(v)) || v < s.min || v > s.max) { e.add(path, `must be ${s.int ? 'a whole number ' : ''}between ${s.min} and ${s.max}`); return undefined; }
      return v;
    case 'str':
      if (typeof v !== 'string') { e.add(path, 'must be a string'); return undefined; }
      if (v.length > s.max) { e.add(path, `must be at most ${s.max} characters`); return undefined; }
      return v;
    case 'bool':
      if (typeof v !== 'boolean') { e.add(path, 'must be true or false'); return undefined; }
      return v;
    case 'enum':
      if (typeof v !== 'string' || !s.v.includes(v)) { e.add(path, `must be one of ${s.v.join(', ')}`); return undefined; }
      return v;
    case 'nullable':
      return v === null ? null : check(s.of, v, path, e);
    case 'arr': {
      if (!Array.isArray(v)) { e.add(path, 'must be a list'); return undefined; }
      if (v.length > s.max) { e.add(path, `has ${v.length} items, at most ${s.max} allowed`); return undefined; }
      return v.map((x, i) => check(s.of, x, `${path}[${i}]`, e));
    }
    case 'tuple': {
      if (!Array.isArray(v) || v.length !== s.of.length) { e.add(path, `must be a list of ${s.of.length} values`); return undefined; }
      return v.map((x, i) => check(s.of[i], x, `${path}[${i}]`, e));
    }
    case 'obj': {
      if (!isPlain(v)) { e.add(path, 'must be an object'); return undefined; }
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(s.f)) out[k] = check(s.f[k], Object.hasOwn(v, k) ? v[k] : undefined, path ? `${path}.${k}` : k, e);
      for (const k of Object.keys(s.opt ?? {})) {
        if (Object.hasOwn(v, k) && v[k] !== undefined) out[k] = check(s.opt![k], v[k], path ? `${path}.${k}` : k, e);
      }
      return out;
    }
  }
}

function dupes(items: Array<{ id: string }>, path: string, e: Errs) {
  const seen = new Set<string>();
  items.forEach((x, i) => { if (seen.has(x.id)) e.add(`${path}[${i}].id`, `duplicate id "${x.id}", ids must be unique`); seen.add(x.id); });
}

function checkAction(a: { type: string; target: string }, path: string, nodes: Set<string>, edges: Set<string>, e: Errs) {
  const ok = a.type === 'drop' ? edges.has(a.target) : nodes.has(a.target) || (a.type === 'spike' && a.target === '*');
  if (!ok) e.add(`${path}.target`, `"${a.target}" is not a ${a.type === 'drop' ? 'link' : 'node'} in this scenario`);
}

export function parseScenario(raw: unknown): ScenarioResult {
  const e = new Errs();
  try {
    if (!isPlain(raw)) return { ok: false, errors: ['scenario: must be an object'] };
    const v = check(scenario, raw, '', e);
    if (e.list.length) return { ok: false, errors: e.list };
    v.version = 1;
    v.chaos = v.chaos ?? [];
    v.scripts = v.scripts ?? [];
    const s = v as Scenario;

    if (s.durationMs / s.tickMs > LIMITS.ticks) e.add('durationMs', `would run more than ${LIMITS.ticks} ticks, so use a longer tickMs or a shorter duration`);
    dupes(s.nodes, 'nodes', e);
    dupes(s.edges, 'edges', e);
    dupes(s.scripts, 'scripts', e);
    s.nodes.forEach((n, i) => {
      for (const f of REQUIRED_BY_KIND[n.kind]) if (!(n as any)[f]) e.add(`nodes[${i}].${f}`, `is required for a ${n.kind}`);
      const mix = n.client?.mix;
      if (mix && !(mix.reduce((a, m) => a + m.weight, 0) > 0)) e.add(`nodes[${i}].client.mix`, 'needs at least one request type with a weight above 0');
    });
    const nodeIds = new Set(s.nodes.map((n) => n.id));
    const edgeIds = new Set(s.edges.map((x) => x.id));
    s.edges.forEach((x, i) => {
      if (!nodeIds.has(x.source)) e.add(`edges[${i}].source`, `"${x.source}" is not a node in this scenario`);
      if (!nodeIds.has(x.target)) e.add(`edges[${i}].target`, `"${x.target}" is not a node in this scenario`);
      if (x.source === x.target) e.add(`edges[${i}]`, 'a link cannot connect a node to itself');
    });
    s.chaos.forEach((a, i) => checkAction(a, `chaos[${i}]`, nodeIds, edgeIds, e));
    s.scripts.forEach((sc, i) => { if (sc.nodeId !== null && !nodeIds.has(sc.nodeId)) e.add(`scripts[${i}].nodeId`, `"${sc.nodeId}" is not a node in this scenario`); });
    if (!e.list.length && hasCycle(s)) e.add('edges', 'the links form a loop, so requests would never finish');

    return e.list.length ? { ok: false, errors: e.list } : { ok: true, scenario: s };
  } catch (err: any) {
    return { ok: false, errors: [`scenario: could not be read (${err?.message ?? err})`] };
  }
}

function hasCycle(s: Scenario): boolean {
  const indeg: Record<string, number> = {};
  const out: Record<string, string[]> = {};
  for (const n of s.nodes) { indeg[n.id] = 0; out[n.id] = []; }
  for (const x of s.edges) { out[x.source].push(x.target); indeg[x.target]++; }
  const todo = Object.keys(indeg).filter((id) => indeg[id] === 0);
  let seen = 0;
  while (todo.length) { const id = todo.pop()!; seen++; for (const t of out[id]) if (--indeg[t] === 0) todo.push(t); }
  return seen < s.nodes.length;
}

const input = obj({ tick: int(0, LIMITS.ticks), action: chaos });

/** Live chaos actions recorded in a link or file. They are checked against the scenario they belong to. */
export function parseInputs(raw: unknown, sc: Scenario): InputsResult {
  const e = new Errs();
  try {
    if (raw === undefined) return { ok: true, inputs: [] };
    if (!Array.isArray(raw)) return { ok: false, errors: ['inputs: must be a list'] };
    if (raw.length > LIMITS.inputs) return { ok: false, errors: [`inputs: has ${raw.length} items, at most ${LIMITS.inputs} allowed`] };
    const nodeIds = new Set(sc.nodes.map((n) => n.id));
    const edgeIds = new Set(sc.edges.map((x) => x.id));
    const list = raw.map((x, i) => {
      const v = check(input, x, `inputs[${i}]`, e) as InputEvent | undefined;
      if (v && v.action) checkAction(v.action, `inputs[${i}].action`, nodeIds, edgeIds, e);
      return v as InputEvent;
    });
    return e.list.length ? { ok: false, errors: e.list } : { ok: true, inputs: list };
  } catch (err: any) {
    return { ok: false, errors: [`inputs: could not be read (${err?.message ?? err})`] };
  }
}

export const describeErrors = (errors: string[]) => errors.slice(0, 3).join('; ') + (errors.length > 3 ? ` (+${errors.length - 3} more)` : '');
