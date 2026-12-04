// API gateway: forwards to its first outgoing edge through an optional rate limiter
// (token bucket, or leaky bucket with a bounded queue). Rejections get 429.

import type { NodeBehavior, NodeContext } from './behavior';

export const gateway: NodeBehavior = {
  arrive(job, n, rt, sim) {
    const g = n.gateway!;
    const edge = sim.outEdges(n.id)[0];
    if (!edge) { sim.reject(job, 503, 'no upstream'); return; }
    if (!g.enabled) { sim.forward(job, edge); return; }
    const rate = rt.rateOverride ?? g.ratePerSec;
    if (g.algo === 'leaky') {
      if (rt.lq.length >= Math.max(1, g.burst)) { sim.reject(job, 429, 'rate limited'); return; }
      rt.lq.push(job.id);
      if (!rt.draining) { rt.draining = true; sim.schedule(sim.now, 'drain', 0, 0, n.id); }
      return;
    }
    rt.tokens = Math.min(g.burst, rt.tokens + ((sim.now - rt.tokenT) * rate) / 1000);
    rt.tokenT = sim.now;
    if (rt.tokens >= 1) { rt.tokens -= 1; sim.forward(job, edge); }
    else sim.reject(job, 429, 'rate limited');
  },

  clearOnCrash(rt) {
    rt.lq = []; rt.draining = false;
  },
};

/**
 * Event 'drain': forward the oldest queued request, then schedule the next drain one interval
 * later while the queue is not empty.
 *
 * Known bug, kept on purpose until its own change: when the queue empties, draining stops, so the
 * next arrival is forwarded at once. Only requests that are already queued get spaced out, and in
 * practice the limit does not apply (see golden.test.ts).
 */
export function drainLeakyQueue(nodeId: string, sim: NodeContext) {
  const rt = sim.nodeRuntime(nodeId);
  const n = sim.nodeConfig(nodeId);
  const id = rt.lq.shift();
  const job = id === undefined ? undefined : sim.job(id);
  if (job) sim.forward(job, sim.outEdges(nodeId)[0]);
  if (rt.lq.length) sim.schedule(sim.now + 1000 / Math.max(0.001, rt.rateOverride ?? n.gateway!.ratePerSec), 'drain', 0, 0, nodeId);
  else rt.draining = false;
}
