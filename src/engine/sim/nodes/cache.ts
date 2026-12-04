// Cache: hits answer after `hitMs`; misses go to the first outgoing edge and fill the cache on
// success. With coalescing, concurrent misses for one key wait for a single fill.

import type { NodeRt } from '../state';
import type { NodeBehavior } from './behavior';

export const cache: NodeBehavior = {
  arrive(job, n, rt, sim) {
    const c = n.cache!;
    const req = sim.request(job);
    const key = String(req ? req.key : 0);
    const entry = rt.keys[key];
    if (entry && entry[0] > sim.now) {
      entry[1] = sim.now;
      entry[2]++;
      rt.bHits++;
      sim.trace(req, n.id, 'hit');
      sim.schedule(sim.now + c.hitMs, 'hit', job.id);
      return;
    }
    rt.bMisses++;
    sim.trace(req, n.id, 'miss');
    const edge = sim.outEdges(n.id)[0];
    if (!edge) { sim.schedule(sim.now + c.hitMs, 'hit', job.id); return; }
    if (c.coalesce) {
      const waiting = rt.pending[key];
      if (waiting) { waiting.push(job.id); return; }
      rt.pending[key] = [];
    }
    sim.forward(job, edge);
  },

  /** The fill came back: store the key on success, then answer every coalesced waiter and the filler. */
  downstreamDone(job, status, n, rt, sim) {
    const c = n.cache!;
    const req = sim.request(job);
    const key = String(req ? req.key : 0);
    if (status < 400) {
      if (!rt.keys[key]) {
        if (rt.keyCount >= c.capacity) evictOne(rt, c.policy);
        rt.keyCount++;
      }
      let ttl = c.ttlMs;
      if (c.ttlJitterPct > 0) ttl *= 1 + ((sim.random(n.id) * 2 - 1) * c.ttlJitterPct) / 100;
      rt.keys[key] = [sim.now + ttl, sim.now, 1];
    }
    const waiters = rt.pending[key];
    if (waiters && c.coalesce) {
      delete rt.pending[key];
      for (const w of waiters) if (sim.job(w)) sim.respond(w, status);
    }
    sim.respond(job.id, status);
  },

  clearOnCrash(rt) {
    rt.keys = {}; rt.keyCount = 0; rt.pending = {};
  },
};

/** Remove the least recently used (lru) or least often used (lfu) key; the first one wins a tie. */
function evictOne(rt: NodeRt, policy: 'lru' | 'lfu') {
  let victim: string | null = null;
  let best = Infinity;
  for (const k in rt.keys) {
    const e = rt.keys[k];
    const score = policy === 'lru' ? e[1] : e[2];
    if (score < best) { best = score; victim = k; }
  }
  if (victim !== null) { delete rt.keys[victim]; rt.keyCount--; }
}
