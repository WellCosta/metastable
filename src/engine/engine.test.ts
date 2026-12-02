import { describe, expect, it } from 'vitest';
import { exp, ln } from './prng';
import { presetById } from './presets';
import { Runner } from './runner';
import { summarize } from './summary';
import type { Scenario } from './types';

function run(sc: Scenario, seconds: number) {
  const r = new Runner(sc);
  r.seek(Math.round((seconds * 1000) / sc.tickMs));
  return r;
}

describe('deterministic math', () => {
  it('ln and exp match Math within 1e-12', () => {
    for (const x of [1e-6, 0.3, 1, 2.5, 10, 12345.678]) expect(Math.abs(ln(x) - Math.log(x))).toBeLessThan(1e-12 * Math.max(1, Math.abs(Math.log(x))));
    for (const x of [-20, -1, 0, 0.5, 3, 40]) expect(Math.abs(exp(x) - Math.exp(x)) / Math.exp(x)).toBeLessThan(1e-12);
  });
});

describe('determinism and time travel', () => {
  const sc = presetById('retry-storm')!.build();
  sc.durationMs = 30000;

  it('two runs with the same inputs produce the same state hash', () => {
    expect(run(sc, 25).hash()).toBe(run(sc, 25).hash());
  });

  it('stepping back and forward is idempotent', () => {
    const r = run(sc, 22);
    const t = r.tick;
    const h = r.hash();
    r.stepBy(-1);
    r.stepBy(1);
    expect(r.tick).toBe(t);
    expect(r.hash()).toBe(h);
    r.seek(0);
    r.seek(t);
    expect(r.hash()).toBe(h);
    expect(r.nondeterministic).toBeNull();
  });

  it('live chaos input replays identically', () => {
    const a = new Runner(sc);
    a.seek(1000);
    const ev = a.addInput({ atMs: 0, type: 'kill', target: 'api-1', value: 0 });
    a.seek(1500);
    const h = a.hash();
    const b = new Runner(sc, [ev]);
    b.seek(1500);
    expect(b.hash()).toBe(h);
    a.seek(990);
    a.seek(1500);
    expect(a.hash()).toBe(h);
  });

  it('flags a script that keeps state in a closure', () => {
    const s2: Scenario = structuredClone(sc);
    s2.scripts = [{ id: 'bad', name: 'Closure counter', nodeId: 'api-1', code: 'let n = 0; function onRequest(ctx, req) { n++; if (n % 7 === 0) return { reject: 503 }; }' }];
    const r = new Runner(s2);
    r.seek(1200);
    r.seek(400);
    r.seek(1200);
    expect(r.nondeterministic).toMatch(/Closure counter/);
  });

  it('a script that uses ctx.state and ctx.random stays deterministic', () => {
    const s3: Scenario = structuredClone(sc);
    s3.scripts = [{ id: 'good', name: 'Good', nodeId: 'api-1', code: 'function onRequest(ctx, req) { ctx.state.n = (ctx.state.n || 0) + 1; if (ctx.random() < 0.05) return { reject: 503 }; }' }];
    const r = new Runner(s3);
    r.seek(1200);
    const h = r.hash();
    r.seek(400);
    r.seek(1200);
    expect(r.hash()).toBe(h);
    expect(r.nondeterministic).toBeNull();
    expect(r.sim.s.scriptState.good.n).toBeGreaterThan(100);
  });

  it('Math.random and Date are hidden from scripts', () => {
    const s4: Scenario = structuredClone(sc);
    s4.scripts = [{ id: 'x', name: 'Cheater', nodeId: null, code: 'function onTick(ctx) { ctx.state.r = Math.random(); }' }];
    const r = new Runner(s4);
    r.seek(5);
    expect(r.scriptErrors().join('\n')).toMatch(/Math.random is not allowed/);
  });
});

describe('preset dynamics: the fix measurably helps', () => {
  it('missing timeout: a timeout on the DB call keeps goodput up', () => {
    const base = presetById('missing-timeout')!.build();
    base.durationMs = 45000;
    const fixed: Scenario = structuredClone(base);
    for (const e of fixed.edges) if (e.target === 'db') e.policy.timeoutMs = 200;
    const a = summarize(run(base, 45).series.slice(25));
    const b = summarize(run(fixed, 45).series.slice(25));
    console.log('missing-timeout', a.goodputRate, b.goodputRate);
    expect(a.goodputRate).toBeLessThan(150);
    expect(b.goodputRate).toBeGreaterThan(a.goodputRate * 1.5);
  });

  it('retry storm: backoff + jitter + retry budget recovers after the slowdown', () => {
    const base = presetById('retry-storm')!.build();
    base.durationMs = 60000;
    const fixed: Scenario = structuredClone(base);
    fixed.nodes.find((n) => n.id === 'client')!.client!.policy.retry = { maxRetries: 3, backoff: 'exponential', baseMs: 100, maxMs: 2000, jitter: 'full', budgetPct: 10 };
    const ra = run(base, 60), rb = run(fixed, 60);
    const a = summarize(ra.series.slice(40));
    const b = summarize(rb.series.slice(40));
    console.log('retry-storm after recovery', a.goodputRate, b.goodputRate, 'retries', a.retries, b.retries);
    expect(b.goodputRate).toBeGreaterThan(a.goodputRate * 1.3);
  });

  it('cache stampede: coalescing reduces 5xx', () => {
    const base = presetById('cache-stampede')!.build();
    base.durationMs = 60000;
    const fixed: Scenario = structuredClone(base);
    fixed.nodes.find((n) => n.id === 'cache')!.cache!.coalesce = true;
    const a = summarize(run(base, 60).series);
    const b = summarize(run(fixed, 60).series);
    console.log('stampede 5xx', a.s5xx, b.s5xx);
    expect(a.s5xx).toBeGreaterThan(200);
    expect(b.s5xx).toBeLessThan(a.s5xx / 2);
  });

  it('overload: the gateway limiter preserves goodput during the spike', () => {
    const base = presetById('overload-rate-limit')!.build();
    base.durationMs = 45000;
    const fixed: Scenario = structuredClone(base);
    fixed.nodes.find((n) => n.id === 'gw')!.gateway!.enabled = true;
    const a = summarize(run(base, 45).series.slice(22, 40));
    const b = summarize(run(fixed, 45).series.slice(22, 40));
    console.log('overload goodput', a.goodputRate, b.goodputRate, '429', b.s429);
    expect(b.goodputRate).toBeGreaterThan(a.goodputRate * 1.5);
    expect(b.s429).toBeGreaterThan(0);
  });

  it('memory leak crashes a service and it restarts', () => {
    const sc = presetById('overload-rate-limit')!.build();
    sc.durationMs = 40000;
    sc.chaos = [{ atMs: 5000, type: 'leak', target: 'api-1', value: 4096, durationMs: 0 }];
    const r = run(sc, 30);
    const crashed = r.series.some((b) => b.nodes['api-1'].status === 'crashed');
    expect(crashed).toBe(true);
  });
});

describe('performance', () => {
  it('a 50-node, ~5k RPS scenario: 60 virtual seconds', () => {
    const p = presetById('overload-rate-limit')!.build();
    const nodes = p.nodes.filter((n) => n.kind !== 'service');
    const edges = p.edges.filter((e) => !e.target.startsWith('api'));
    for (let i = 0; i < 46; i++) {
      const s = structuredClone(p.nodes.find((n) => n.id === 'api-1')!);
      s.id = `svc-${i}`;
      nodes.push(s);
      edges.push({ ...structuredClone(p.edges[2]), id: `e-lb-${i}`, target: s.id });
    }
    const client = nodes.find((n) => n.id === 'client')!;
    client.client!.wave = { shape: 'steady', rps: 5000, peakRps: 5000, startMs: 0, durationMs: 0, points: [] };
    const sc: Scenario = { ...p, nodes, edges, durationMs: 60000 };
    const t0 = performance.now();
    const r = run(sc, 60);
    const ms = performance.now() - t0;
    console.log(`50 nodes x 5000 rps x 60 s: ${Math.round(ms)} ms, ${r.log.length} log entries, goodput ${summarize(r.series).goodputRate}`);
    expect(summarize(r.series).goodputRate).toBeGreaterThan(4500);
  }, 120000);
});
