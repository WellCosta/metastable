// Queue (Kafka-style): accepts with 202 while there is room; consumers then send each message to
// the first outgoing edge at a fixed rate, fire and forget.

import type { NodeBehavior } from './behavior';

export const queue: NodeBehavior = {
  arrive(job, n, rt, sim) {
    if (rt.backlog >= n.queue!.capacity) { sim.reject(job, 503, 'queue full'); return; }
    rt.backlog++;
    rt.bMaxQueue = Math.max(rt.bMaxQueue, rt.backlog);
    sim.respond(job.id, 202);
  },

  everyTick(n, rt, sim) {
    if (!rt.up) return;
    const tickMs = sim.tickMs;
    rt.drainAcc += (n.queue!.consumerRate * tickMs) / 1000;
    const edge = sim.outEdges(n.id)[0];
    while (rt.drainAcc >= 1 && rt.backlog > 0) {
      rt.drainAcc -= 1;
      rt.backlog--;
      if (edge) sim.sendMessage(n.id, edge);
    }
    if (rt.backlog === 0) rt.drainAcc = Math.min(rt.drainAcc, 1);
  },

  clearOnCrash(rt) {
    rt.backlog = 0;
  },
};
