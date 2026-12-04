// Load balancer: picks one outgoing edge per request among backends it still believes healthy.

import type { EdgeCfg } from '../../types';
import type { NodeBehavior } from './behavior';

export const loadBalancer: NodeBehavior = {
  arrive(job, n, rt, sim) {
    const lb = n.lb!;
    // A crashed backend keeps receiving traffic until the next health check notices it.
    const candidates = sim.outEdges(n.id).filter((e) => {
      const target = sim.nodeRuntime(e.target);
      return target.up || sim.now < target.crashedAt + lb.healthCheckMs;
    });
    if (!candidates.length) { sim.reject(job, 503, 'no healthy backend'); return; }
    const inflight = (e: EdgeCfg) => sim.edgeRuntime(e.id).inflight;
    let pick: EdgeCfg;
    if (lb.algo === 'least') {
      pick = candidates[0];
      for (const e of candidates) if (inflight(e) < inflight(pick)) pick = e;
    } else if (lb.algo === 'p2c' && candidates.length > 1) {
      const a = candidates[Math.floor(sim.random(n.id) * candidates.length)];
      const b = candidates[Math.floor(sim.random(n.id) * candidates.length)];
      pick = inflight(a) <= inflight(b) ? a : b;
    } else {
      pick = candidates[rt.rr % candidates.length];
      rt.rr = (rt.rr + 1) % 1000000;
    }
    sim.forward(job, pick);
  },
};
