// Node kinds by name, and the figures every view of a node reads (canvas, buckets, scripts).

import type { NodeRt } from '../state';
import type { NodeCfg, NodeKind } from '../../types';
import type { NodeBehavior } from './behavior';
import { cache } from './cache';
import { database } from './database';
import { gateway } from './gateway';
import { loadBalancer } from './loadBalancer';
import { queue } from './queue';
import { service } from './service';

/** A client node only sends; a request that reaches one is answered 200. */
const client: NodeBehavior = {
  arrive(job, _n, _rt, sim) {
    sim.respond(job.id, 200);
  },
};

export const NODE_BEHAVIORS: Record<NodeKind, NodeBehavior> = {
  client,
  gateway,
  lb: loadBalancer,
  service,
  database,
  cache,
  queue,
};

/** Requests waiting at a node: service and database wait queues, queue backlog and the leaky-bucket queue. */
export function queueDepth(rt: NodeRt): number {
  return rt.waitQ.length + rt.dbQ.length + rt.backlog + rt.lq.length;
}

/**
 * What a script's `ctx.node().queue` reports. Unlike `queueDepth` it leaves out the leaky-bucket
 * queue. That difference is part of the frozen script contract (docs/adr/0001-script-contract.md)
 * and changes only in its own, deliberate change.
 */
export function scriptQueueDepth(rt: NodeRt): number {
  return rt.waitQ.length + rt.dbQ.length + rt.backlog;
}

/** Busy capacity units: database connections, otherwise service worker slots. */
export function slotsInUse(n: NodeCfg, rt: NodeRt): number {
  return n.kind === 'database' ? rt.conns : rt.slotsUsed;
}

export type { NodeBehavior, NodeContext } from './behavior';
export { drainLeakyQueue } from './gateway';
export { finishQuery } from './database';
export { accumulateBusyTime, finishCpuWork, memoryUsedMB } from './service';
