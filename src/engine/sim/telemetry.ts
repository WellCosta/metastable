// Telemetry: closes one-second buckets (counts, latency percentiles, per-node and per-edge figures,
// node status) and answers metric queries over finalized buckets.

import type { Bucket, NodeBucket, NodeStatus } from '../types';
import type { Kernel } from './kernel';
import { accumulateBusyTime, memoryUsedMB, queueDepth, slotsInUse } from './nodes';
import { round3 } from './state';

/** Close the current bucket: report it through the hooks and reset the per-bucket counters. */
export function closeBucket(k: Kernel) {
  const s = k.s;
  const a = s.acc;
  const lat = a.lat.slice().sort((x, y) => x - y);
  const pct = (p: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : 0);
  const bucketMs = k.ticksPerBucket * k.sc.tickMs;
  const nodes: Record<string, NodeBucket> = {};
  for (const n of k.sc.nodes) {
    const rt = s.nodes[n.id];
    accumulateBusyTime(rt, s.t);
    const cores = n.hw?.cores ?? 1;
    const cpu = n.kind === 'service' ? Math.min(1, (rt.busyInt - rt.busyMark) / (cores * bucketMs)) : n.kind === 'database' ? rt.conns / Math.max(1, n.database!.pool) : 0;
    rt.busyMark = rt.busyInt;
    const queue = queueDepth(rt);
    const maxQ = n.service?.maxQueue ?? n.database?.maxQueue ?? n.queue?.capacity ?? 0;
    let status: NodeStatus = 'healthy';
    if (!rt.up) status = 'crashed';
    else if ((maxQ > 0 && Math.max(queue, rt.bMaxQueue) >= 0.8 * maxQ) || (n.kind !== 'gateway' && rt.bRejected > 0)) status = 'overloaded';
    else if (cpu > 0.8 || queue > 0 || rt.bRejected > 0) status = 'degraded';
    nodes[n.id] = {
      arrivals: rt.bArrivals,
      cpu: round3(cpu),
      memMB: round3(n.kind === 'service' ? memoryUsedMB(n, rt) : 0),
      slots: slotsInUse(n, rt),
      queue,
      maxQueue: Math.max(rt.bMaxQueue, queue),
      hits: rt.bHits,
      misses: rt.bMisses,
      status,
      crashed: rt.bCrashed,
      rejected: rt.bRejected,
    };
    rt.bArrivals = 0; rt.bMaxQueue = 0; rt.bHits = 0; rt.bMisses = 0; rt.bCrashed = 0; rt.bRejected = 0;
  }
  const edges: Record<string, number> = {};
  for (const id in s.edges) { edges[id] = s.edges[id].calls; s.edges[id].calls = 0; }
  const b: Bucket = {
    index: s.bucketIndex,
    tMs: s.bucketIndex * bucketMs,
    sent: a.sent, attempts: a.attempts, retries: a.retries, done: a.done,
    s2xx: a.s2xx, s429: a.s429, s4xx: a.s4xx, s5xx: a.s5xx, s504: a.s504,
    p50: round3(pct(0.5)), p95: round3(pct(0.95)), p99: round3(pct(0.99)),
    nodes, edges, custom: { ...a.custom },
  };
  s.acc = { sent: 0, attempts: 0, retries: 0, done: 0, s2xx: 0, s429: 0, s4xx: 0, s5xx: 0, s504: 0, lat: [], custom: {} };
  s.bucketIndex++;
  k.hooks.onBucket(b);
}

/** Average and slope (per bucket) of a metric over the last `ms` of finalized buckets. */
export function metricWindow(k: Kernel, name: string, ms: number, nodeId?: string): { avg: number; slope: number } {
  const series = k.hooks.series();
  const upto = Math.min(k.s.bucketIndex, series.length);
  const count = Math.max(1, Math.round(ms / 1000));
  const from = Math.max(0, upto - count);
  const vals: number[] = [];
  for (let i = from; i < upto; i++) vals.push(metricOf(series[i], name, nodeId));
  if (!vals.length) return { avg: 0, slope: 0 };
  let sum = 0;
  for (const v of vals) sum += v;
  const slope = vals.length > 1 ? (vals[vals.length - 1] - vals[0]) / (vals.length - 1) : 0;
  return { avg: sum / vals.length, slope };
}

/** One metric of a bucket by its script name; unknown names read custom metrics (0 if never emitted). */
export function metricOf(b: Bucket, name: string, nodeId?: string): number {
  const nb = nodeId ? b.nodes[nodeId] : undefined;
  switch (name) {
    case 'p50': return b.p50;
    case 'p95': return b.p95;
    case 'p99': return b.p99;
    case 'throughput': return b.done;
    case 'goodput': return b.s2xx;
    case 'errorRate': return b.done ? (b.s5xx + b.s504) / b.done : 0;
    case 'retries': return b.retries;
    case 'attempts': return b.attempts;
    case 'cpu': return nb ? nb.cpu : 0;
    case 'queue': return nb ? nb.queue : 0;
    case 'memory': return nb ? nb.memMB : 0;
    case 'arrivals': return nb ? nb.arrivals : 0;
    default: return b.custom[name] ?? 0;
  }
}

/** Live view of one node for the canvas. */
export function nodeView(k: Kernel, id: string) {
  const rt = k.s.nodes[id];
  const n = k.nodeCfg[id];
  if (!rt || !n) return null;
  return {
    up: rt.up,
    queue: queueDepth(rt),
    slots: slotsInUse(n, rt),
    memMB: n.kind === 'service' ? round3(memoryUsedMB(n, rt)) : 0,
    coresBusy: rt.coresBusy,
  };
}
