import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseInputs, parseScenario, LIMITS } from './codec';
import { PRESETS } from './presets';
import { Runner } from './runner';
import { initScripting } from './scripts';
import { decodeShare, encodeShare, fromYaml, toYaml } from '../ui/share';
import type { Scenario } from './types';

beforeAll(() => initScripting());

const files = import.meta.glob('../../scenarios/*.yaml', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const presets = PRESETS.map((p) => p.build());
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const base = (): Scenario => clone(presets[0]);

function rejected(raw: unknown): string[] {
  const r = parseScenario(raw);
  if (r.ok) throw new Error('expected the scenario to be rejected');
  expect(r.errors.length).toBeGreaterThan(0);
  return r.errors;
}

describe('valid scenarios pass through unchanged', () => {
  for (const p of PRESETS) {
    it(`preset ${p.id}`, () => {
      const s = p.build();
      const r = parseScenario(clone(s));
      expect(r.ok && r.scenario).toEqual(s);
    });
  }
  for (const [path, text] of Object.entries(files)) {
    it(`${path.split('/').pop()}`, () => {
      const s = fromYaml(text);
      expect(s.nodes.length).toBeGreaterThan(0);
    });
  }
  it('survives a share link, YAML and JSON round trip', () => {
    for (const s of presets) {
      expect(decodeShare(`#s=${encodeShare(s, [])}`)?.scenario).toEqual(s);
      expect(fromYaml(toYaml(s))).toEqual(s);
      const again = parseScenario(clone(s));
      expect(again.ok && parseScenario(again.scenario)).toEqual(again);
    }
  });
});

describe('hostile scenarios are rejected with a path in the error', () => {
  const cases: Array<[string, (s: any) => void, RegExp]> = [
    ['tickMs 0', (s) => { s.tickMs = 0; }, /tickMs/],
    ['negative tickMs', (s) => { s.tickMs = -5; }, /tickMs/],
    ['tickMs as a string', (s) => { s.tickMs = '10'; }, /tickMs/],
    ['huge duration', (s) => { s.durationMs = 1e12; }, /durationMs/],
    ['too many ticks', (s) => { s.tickMs = 1; s.durationMs = LIMITS.durationMs; }, /ticks|durationMs/],
    ['NaN duration', (s) => { s.durationMs = NaN; }, /durationMs/],
    ['Infinity rps', (s) => { s.nodes[0].client.wave.rps = Infinity; }, /rps/],
    ['huge rps', (s) => { s.nodes[0].client.wave.rps = 1e9; }, /rps/],
    ['negative cores', (s) => { s.nodes.find((n: any) => n.hw).hw.cores = -1; }, /cores/],
    ['huge key count', (s) => { s.nodes[0].client.keys.count = 1e9; }, /count/],
    ['unknown node kind', (s) => { s.nodes[0].kind = 'mainframe'; }, /kind/],
    ['missing client config', (s) => { delete s.nodes[0].client; }, /client/],
    ['null nodes', (s) => { s.nodes = null; }, /nodes/],
    ['too many nodes', (s) => { s.nodes = Array.from({ length: LIMITS.nodes + 1 }, (_, i) => ({ ...s.nodes[1], id: `n${i}` })); s.edges = []; }, /nodes/],
    ['duplicate node ids', (s) => { s.nodes[1].id = s.nodes[0].id; }, /duplicate|unique/],
    ['edge to a missing node', (s) => { s.edges[0].target = 'ghost'; }, /edges\[0\]\.target/],
    ['duplicate edge ids', (s) => { s.edges[1].id = s.edges[0].id; }, /duplicate|unique/],
    ['chaos on a missing target', (s) => { s.chaos = [{ atMs: 1000, type: 'kill', target: 'ghost', value: 1 }]; }, /chaos\[0\]\.target/],
    ['unknown chaos type', (s) => { s.chaos = [{ atMs: 1000, type: 'nuke', target: '*', value: 1 }]; }, /chaos\[0\]\.type/],
    ['script for a missing node', (s) => { s.scripts = [{ id: 'a', name: 'a', nodeId: 'ghost', code: '' }]; }, /scripts\[0\]\.nodeId/],
    ['too many scripts', (s) => { s.scripts = Array.from({ length: LIMITS.scripts + 1 }, (_, i) => ({ id: `s${i}`, name: 'x', nodeId: null, code: '' })); }, /scripts/],
    ['oversized script', (s) => { s.scripts = [{ id: 'a', name: 'a', nodeId: null, code: 'x'.repeat(LIMITS.scriptChars + 1) }]; }, /code/],
    ['script code that is not a string', (s) => { s.scripts = [{ id: 'a', name: 'a', nodeId: null, code: { toString: 1 } }]; }, /code/],
    ['oversized label', (s) => { s.nodes[0].label = 'x'.repeat(10_000); }, /label/],
    ['a string for the whole scenario', () => {}, /scenario/],
  ];
  for (const [name, mutate, expected] of cases) {
    it(name, () => {
      const s: any = base();
      mutate(s);
      const errors = rejected(name.startsWith('a string') ? 'not a scenario' : s);
      expect(errors.join('\n')).toMatch(expected);
    });
  }

  it.each([null, undefined, 0, 'x', [], true])('rejects %j', (v) => { rejected(v); });
});

describe('prototype pollution and unknown keys', () => {
  it('ignores __proto__ and unknown keys, and never touches Object.prototype', () => {
    const text = JSON.stringify(base()).replace('{"version"', '{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":2}},"extra":"x","version"');
    const raw = JSON.parse(text);
    const r = parseScenario(raw);
    expect(({} as any).polluted).toBeUndefined();
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Object.keys(r.scenario)).not.toContain('extra');
      expect(Object.getPrototypeOf(r.scenario)).toBe(Object.prototype);
      expect((r.scenario as any).polluted).toBeUndefined();
    }
  });
  it('returns copies, not the input objects', () => {
    const raw = base();
    const r = parseScenario(raw);
    expect(r.ok && r.scenario.nodes[0] !== raw.nodes[0]).toBe(true);
  });
});

describe('inputs (live chaos actions)', () => {
  it('accepts valid inputs and rejects bad ones', () => {
    const s = base();
    const id = s.nodes[1].id;
    expect(parseInputs([{ tick: 5, action: { atMs: 50, type: 'kill', target: id, value: 1 } }], s).ok).toBe(true);
    expect(parseInputs([{ tick: -1, action: { atMs: 0, type: 'kill', target: id, value: 1 } }], s).ok).toBe(false);
    expect(parseInputs([{ tick: 1, action: { atMs: 0, type: 'kill', target: 'ghost', value: 1 } }], s).ok).toBe(false);
    expect(parseInputs('nope', s).ok).toBe(false);
    expect(parseInputs(Array.from({ length: LIMITS.inputs + 1 }, () => ({})), s).ok).toBe(false);
  });
});

describe('share links and files', () => {
  it('rejects an oversized link before decompressing it', () => {
    expect(decodeShare(`#s=${'A'.repeat(LIMITS.linkChars + 1)}`)).toBeNull();
  });
  it('rejects a link whose scenario is invalid', () => {
    const s: any = base();
    s.tickMs = 0;
    expect(decodeShare(`#s=${encodeShare(s, [])}`)).toBeNull();
  });
  it('rejects a link whose inputs are invalid', () => {
    expect(decodeShare(`#s=${encodeShare(base(), [{ tick: -4, action: { atMs: 0, type: 'kill', target: 'x', value: 1 } }])}`)).toBeNull();
  });
  it('rejects YAML anchors and aliases (alias bombs) without expanding them', () => {
    const bomb = ['a: &a [x, x, x, x, x, x, x, x, x]', 'b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]', 'c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b]',
      'd: &d [*c, *c, *c, *c, *c, *c, *c, *c, *c]', 'nodes: *d', 'edges: *d'].join('\n');
    expect(() => fromYaml(bomb)).toThrow(/alias|anchor|repeated|shared/i);
  });
  it('rejects YAML that is too big, and special floats', () => {
    expect(() => fromYaml('x: ' + 'a'.repeat(LIMITS.fileChars + 1))).toThrow(/large|size/i);
    const y = toYaml(base()).replace(/tickMs: \d+/, 'tickMs: .inf');
    expect(() => fromYaml(y)).toThrow(/tickMs/);
  });
  it('reports every problem, with a cap', () => {
    const s: any = base();
    s.tickMs = 0; s.durationMs = -1; s.seed = 5;
    const errors = rejected(s);
    expect(errors.length).toBeGreaterThanOrEqual(3);
    expect(errors.length).toBeLessThanOrEqual(LIMITS.errors);
  });
});

// ---- Property-based tests ----

const NASTY: unknown[] = [0, -1, 1, 0.5, 1e-9, 1e6, 1e12, -1e12, Number.MAX_SAFE_INTEGER, NaN, Infinity, -Infinity, null, undefined, true, false,
  '', 'x', '0', 'kill', [], {}, [1, 2], { a: 1 }, 'ghost', '__proto__', 'x'.repeat(5000)];

/** Every path to a value inside a scenario, so a mutation can hit any field. */
function paths(v: unknown, prefix: Array<string | number> = [], out: Array<Array<string | number>> = []): Array<Array<string | number>> {
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) paths((v as any)[k], [...prefix, Array.isArray(v) ? Number(k) : k], out);
  }
  if (prefix.length) out.push(prefix);
  return out;
}
function mutate(s: any, pick: number, nasty: unknown, drop: boolean): any {
  const out = clone(s);
  const all = paths(out);
  const p = all[pick % all.length];
  let parent = out;
  for (const k of p.slice(0, -1)) parent = parent[k];
  const last = p[p.length - 1];
  if (drop) { if (Array.isArray(parent)) parent.splice(last as number, 1); else delete parent[last]; } else parent[last] = nasty;
  return out;
}

const mutant = fc.record({ preset: fc.nat(PRESETS.length - 1), pick: fc.nat(100_000), nasty: fc.constantFrom(...NASTY), drop: fc.boolean() })
  .map(({ preset, pick, nasty, drop }) => mutate(presets[preset], pick, nasty, drop));

/** Written out by hand, not derived from the decoder's schema, so loosening a limit there fails here. */
function invariants(s: Scenario) {
  const ids = new Set(s.nodes.map((n) => n.id));
  expect(ids.size).toBe(s.nodes.length);
  expect(new Set(s.edges.map((e) => e.id)).size).toBe(s.edges.length);
  for (const e of s.edges) { expect(ids.has(e.source) && ids.has(e.target) && e.source !== e.target).toBe(true); expect(e.lossPct).toBeGreaterThanOrEqual(0); expect(e.lossPct).toBeLessThanOrEqual(100); expect(e.bandwidthMBps).toBeGreaterThan(0); }
  for (const sc of s.scripts) expect(sc.nodeId === null || ids.has(sc.nodeId)).toBe(true);
  expect(Number.isInteger(s.tickMs) && s.tickMs >= 1 && s.tickMs <= 1000).toBe(true);
  expect(s.durationMs).toBeGreaterThan(0);
  expect(s.durationMs / s.tickMs).toBeLessThanOrEqual(LIMITS.ticks);
  for (const n of s.nodes) {
    if (n.hw) { expect(n.hw.cores).toBeGreaterThanOrEqual(1); expect(n.hw.workerSlots).toBeGreaterThanOrEqual(1); expect(n.hw.memoryMB).toBeGreaterThan(0); }
    if (n.client) { expect(n.client.wave.rps).toBeLessThanOrEqual(1e5); expect(n.client.keys.count).toBeGreaterThanOrEqual(1); expect(n.client.mix.reduce((a, m) => a + m.weight, 0)).toBeGreaterThan(0); }
    if (n.service) expect(n.service.cpuCostMs).toBeGreaterThan(0);
    if (n.database) { expect(n.database.pool).toBeGreaterThanOrEqual(1); expect(n.database.readMs).toBeGreaterThan(0); }
    if (n.queue) expect(n.queue.partitions).toBeGreaterThanOrEqual(1);
  }
  const walk = (x: unknown) => {
    if (typeof x === 'number') expect(Number.isFinite(x)).toBe(true);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  };
  walk(s);
}

/** Changes one number to another value of a similar size, so most results are valid and reach the engine. */
const inRange = fc.record({ preset: fc.nat(PRESETS.length - 1), pick: fc.nat(100_000), factor: fc.constantFrom(0, 0.1, 0.5, 2, 3, 10) }).map(({ preset, pick, factor }) => {
  const out = clone(presets[preset]);
  const nums = paths(out).filter((p) => { let v: any = out; for (const k of p) v = v[k]; return typeof v === 'number'; });
  const p = nums[pick % nums.length];
  let parent: any = out;
  for (const k of p.slice(0, -1)) parent = parent[k];
  const last = p[p.length - 1];
  const old = parent[last] as number;
  parent[last] = Number.isInteger(old) ? Math.round(old * factor) : old * factor;
  return out;
});

describe('property: the decoder', () => {
  it('never throws, whatever it is given', () => {
    fc.assert(fc.property(fc.anything({ withNullPrototype: true, withBigInt: true, withDate: true, withMap: true, withSet: true }), (v) => {
      const r = parseScenario(v);
      expect(typeof r.ok).toBe('boolean');
    }), { numRuns: 500 });
    fc.assert(fc.property(mutant, (v) => { expect(typeof parseScenario(v).ok).toBe('boolean'); }), { numRuns: 1000 });
  });

  it('rejects arbitrary JSON that is not a scenario', () => {
    fc.assert(fc.property(fc.jsonValue(), (v) => { expect(parseScenario(v).ok).toBe(false); }), { numRuns: 300 });
  });

  it('is idempotent: what it accepts is a fixed point, and survives JSON', () => {
    fc.assert(fc.property(mutant, (v) => {
      const r = parseScenario(v);
      if (!r.ok) return;
      const again = parseScenario(clone(r.scenario));
      expect(again.ok && again.scenario).toEqual(r.scenario);
    }), { numRuns: 1000 });
  });

  it('only accepts finite, in-range numbers and known references', () => {
    fc.assert(fc.property(mutant, (v) => {
      const r = parseScenario(v);
      if (r.ok) invariants(r.scenario);
    }), { numRuns: 1000 });
    fc.assert(fc.property(inRange, (v) => {
      const r = parseScenario(v);
      if (r.ok) invariants(r.scenario);
    }), { numRuns: 1000 });
  });

  // Engine runs are slow: a quick pass by default, the thorough one with PBT_THOROUGH=1 (for example when changing decoder limits).
  const thorough = (globalThis as any).process?.env?.PBT_THOROUGH === '1';
  const engineRuns = thorough ? 150 : 30;
  it('anything accepted runs without throwing or producing NaN', () => {
    let ran = 0;
    fc.assert(fc.property(inRange, (v) => {
      const r = parseScenario(v);
      if (!r.ok) return;
      ran++;
      const s: Scenario = { ...r.scenario, scripts: [] };
      const runner = new Runner(s);
      runner.seek(Math.min(150, Math.floor(s.durationMs / s.tickMs)));
      for (const b of runner.visibleSeries()) for (const n of [b.sent, b.attempts, b.done, b.p50, b.p95, b.p99]) expect(Number.isFinite(n)).toBe(true);
      runner.dispose();
    }), { numRuns: engineRuns });
    expect(ran, 'most generated scenarios should be valid, so the engine really runs').toBeGreaterThan(engineRuns / 2);
  });
});

describe('property generators are not vacuous', () => {
  it('a fair share of mutants are accepted (so the properties above really run) and many are rejected', () => {
    const sample = fc.sample(mutant, 600).map((v) => parseScenario(v).ok);
    const accepted = sample.filter(Boolean).length;
    expect(accepted).toBeGreaterThan(30);
    expect(accepted).toBeLessThan(sample.length - 30);
    expect(fc.sample(inRange, 300).filter((v) => parseScenario(v).ok).length).toBeGreaterThan(150);
  });
});
