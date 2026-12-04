// Database: a connection pool with a wait queue; each query takes a lognormal time.

import { lognormal } from '../../prng';
import type { Job, NodeRt } from '../state';
import { round3 } from '../state';
import type { NodeCfg } from '../../types';
import type { NodeBehavior, NodeContext } from './behavior';
import { overloadSlowdown } from './overload';

export const database: NodeBehavior = {
  arrive(job, n, rt, sim) {
    const db = n.database!;
    if (rt.conns < db.pool) { startQuery(job, n, rt, sim); return; }
    if (rt.dbQ.length < db.maxQueue) {
      rt.dbQ.push(job.id);
      job.queued = true;
      rt.bMaxQueue = Math.max(rt.bMaxQueue, rt.dbQ.length);
      sim.trace(sim.request(job), n.id, 'queue', `${rt.dbQ.length} waiting for a connection`);
      return;
    }
    sim.reject(job, 503, 'pool exhausted');
  },

  release(job, n, rt, sim) {
    if (job.slot) {
      rt.conns = Math.max(0, rt.conns - 1);
      while (rt.dbQ.length && rt.conns < n.database!.pool && rt.up) {
        const next = sim.job(rt.dbQ.shift()!);
        if (next) startQuery(next, n, rt, sim);
      }
    } else if (job.queued) {
      rt.dbQ = rt.dbQ.filter((x) => x !== job.id);
    }
  },

  clearOnCrash(rt) {
    rt.conns = 0; rt.dbQ = [];
  },
};

/** Event 'db': the query is done. */
export function finishQuery(jobId: number, sim: NodeContext) {
  if (!sim.job(jobId)) return;
  sim.respond(jobId, 200);
}

function startQuery(job: Job, n: NodeCfg, rt: NodeRt, sim: NodeContext) {
  const db = n.database!;
  job.slot = true;
  job.queued = false;
  rt.conns++;
  let dur = lognormal(sim.randomStream(n.id), db.readMs, db.readMs * 4);
  if (rt.slow !== 1 && sim.random(n.id) < rt.slowFraction) dur *= rt.slow;
  dur *= overloadSlowdown(rt.conns / db.pool, db.slowK);
  dur *= rt.cpuMult * job.cpuMult;
  sim.trace(sim.request(job), n.id, 'cpu', `query ${round3(dur)} ms`);
  sim.schedule(sim.now + dur, 'db', job.id);
}
