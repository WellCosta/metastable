// API gateway: forwards to its first outgoing edge through an optional rate limiter
// (token bucket, or leaky bucket with a bounded queue). Rejections get 429.

import type { Job, NodeRt } from '../state';
import type { NodeBehavior, NodeContext } from './behavior';

export const gateway: NodeBehavior = {
  arrive(job, n, rt, sim) {
    const g = n.gateway!;
    const edge = sim.outEdges(n.id)[0];
    if (!edge) { sim.reject(job, 503, 'no upstream'); return; }
    if (!g.enabled) { sim.forward(job, edge); return; }
    if (g.algo === 'leaky') { admitToLeakyBucket(job, n.id, Math.max(1, g.burst), rt, sim); return; }
    const rate = rt.rateOverride ?? g.ratePerSec;
    rt.tokens = Math.min(g.burst, rt.tokens + ((sim.now - rt.tokenT) * rate) / 1000);
    rt.tokenT = sim.now;
    if (rt.tokens >= 1) { rt.tokens -= 1; sim.forward(job, edge); }
    else sim.reject(job, 429, 'rate limited');
  },

  clearOnCrash(rt) {
    rt.lq = []; rt.draining = false; rt.drainAt = -1;
  },
};

// Leaky bucket: requests leave at most one per `1000 / rate` ms. `nextSendAt` is the earliest time
// the next one may leave; while requests wait, one 'drain' event is pending at `drainAt`.

/** A request reaches the leaky bucket: send it now if the bucket is idle and due, else queue it (429 when full). */
function admitToLeakyBucket(job: Job, nodeId: string, capacity: number, rt: NodeRt, sim: NodeContext) {
  if (!rt.draining && rt.lq.length === 0 && sim.now >= rt.nextSendAt) {
    sendFromLeakyBucket(job, nodeId, rt, sim);
    return;
  }
  if (rt.lq.length >= capacity) { sim.reject(job, 429, 'rate limited'); return; }
  rt.lq.push(job.id);
  if (!rt.draining) scheduleDrain(nodeId, Math.max(sim.now, rt.nextSendAt), rt, sim);
}

/**
 * Event 'drain': send the oldest waiting request, then schedule the next drain one interval later
 * while requests wait. A drain that is not the one scheduled last (left from before a crash) is ignored.
 */
export function drainLeakyQueue(nodeId: string, sim: NodeContext) {
  const rt = sim.nodeRuntime(nodeId);
  if (!rt.draining || sim.now !== rt.drainAt) return;
  rt.draining = false;
  rt.drainAt = -1;
  let job: Job | undefined;
  while (!job && rt.lq.length) job = sim.job(rt.lq.shift()!);
  if (job) sendFromLeakyBucket(job, nodeId, rt, sim);
  if (rt.lq.length) scheduleDrain(nodeId, rt.nextSendAt, rt, sim);
}

function sendFromLeakyBucket(job: Job, nodeId: string, rt: NodeRt, sim: NodeContext) {
  const rate = rt.rateOverride ?? sim.nodeConfig(nodeId).gateway!.ratePerSec;
  rt.nextSendAt = sim.now + 1000 / Math.max(0.001, rate);
  sim.forward(job, sim.outEdges(nodeId)[0]);
}

function scheduleDrain(nodeId: string, at: number, rt: NodeRt, sim: NodeContext) {
  rt.draining = true;
  rt.drainAt = at;
  sim.schedule(at, 'drain', 0, 0, nodeId);
}
