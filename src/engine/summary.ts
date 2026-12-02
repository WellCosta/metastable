import type { Bucket, Scenario } from './types';

export interface RunSummary {
  seconds: number;
  sent: number;
  goodput: number; // total 2xx
  goodputRate: number; // 2xx per second
  s5xx: number; // 500/502/503/504
  s429: number;
  p99Avg: number;
  p99Max: number;
  retries: number;
  crashedNodeSeconds: number;
  peakQueue: number;
}

export function summarize(series: Bucket[], upto = series.length): RunSummary {
  const b = series.slice(0, upto);
  let sent = 0, good = 0, s5 = 0, s429 = 0, p99sum = 0, p99n = 0, p99max = 0, retries = 0, crashed = 0, peakQ = 0;
  for (const x of b) {
    sent += x.sent;
    good += x.s2xx;
    s5 += x.s5xx + x.s504;
    s429 += x.s429;
    retries += x.retries;
    if (x.done > 0) { p99sum += x.p99; p99n++; }
    p99max = Math.max(p99max, x.p99);
    for (const id in x.nodes) {
      const n = x.nodes[id];
      if (n.status === 'crashed') crashed++;
      peakQ = Math.max(peakQ, n.maxQueue);
    }
  }
  return {
    seconds: b.length,
    sent,
    goodput: good,
    goodputRate: b.length ? good / b.length : 0,
    s5xx: s5,
    s429,
    p99Avg: p99n ? p99sum / p99n : 0,
    p99Max: p99max,
    retries,
    crashedNodeSeconds: crashed,
    peakQueue: peakQ,
  };
}

/** Flat list of setting differences between two scenarios (layout positions ignored). */
export function diffScenarios(a: Scenario, b: Scenario): string[] {
  const out: string[] = [];
  const strip = (s: Scenario) => ({
    ...s,
    nodes: Object.fromEntries(s.nodes.map(({ x, y, ...n }) => [n.id, n])),
    edges: Object.fromEntries(s.edges.map((e) => [e.id, e])),
    scripts: Object.fromEntries(s.scripts.map((sc) => [sc.id, sc])),
    chaos: s.chaos,
  });
  walk(strip(a), strip(b), '', out);
  return out;
}

function walk(a: any, b: any, path: string, out: string[]) {
  if (out.length > 200) return;
  if (a === b) return;
  const isObj = (v: any) => v !== null && typeof v === 'object';
  if (isObj(a) && isObj(b) && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) walk(a[k], b[k], path ? `${path}.${k}` : k, out);
    return;
  }
  const fmt = (v: any) => (v === undefined ? '—' : typeof v === 'string' && v.length > 40 ? v.slice(0, 37) + '…' : JSON.stringify(v));
  out.push(`${path}: ${fmt(a)} → ${fmt(b)}`);
}
