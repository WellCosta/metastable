// Jobs: the work an attempt causes on the node it reaches. This module runs the parts common to
// every node (arrival, script onRequest hooks, the reply back to the caller, crash and restart)
// and hands the rest to the node's kind in nodes/.

import { sendMessage, networkDelay, startCall } from './calls';
import type { Kernel } from './kernel';
import { NODE_BEHAVIORS, accumulateBusyTime, type NodeContext } from './nodes';
import { runHook } from './scripting';
import type { Job } from './state';

/** The NodeContext adapter node kinds receive. */
export function createNodeContext(k: Kernel): NodeContext {
  return {
    get now() { return k.s.t; },
    get tickMs() { return k.sc.tickMs; },
    job: (id) => k.s.jobs[id],
    request: (job) => k.s.reqs[job.req],
    nodeConfig: (id) => k.nodeCfg[id],
    nodeRuntime: (id) => k.s.nodes[id],
    edgeRuntime: (id) => k.s.edges[id],
    outEdges: (nodeId) => k.out[nodeId],
    random: (nodeId) => k.rnd('n:' + nodeId),
    randomStream: (nodeId) => k.s.rng['n:' + nodeId],
    schedule: (t, kind, a, b, s) => k.push(t, kind, a, b, s),
    trace: (req, nodeId, ev, info) => k.trace(req, nodeId, ev, info),
    respond: (jobId, status) => respond(k, jobId, status),
    reject: (job, status, why) => reject(k, job, status, why),
    forward: (job, edge) => startCall(k, job.node, edge, job.req, job.id),
    sendMessage: (fromNodeId, edge) => sendMessage(k, fromNodeId, edge),
    crash: (nodeId, autoRestart) => crash(k, nodeId, autoRestart),
  };
}

/**
 * Event 'arrive': an attempt reaches its node. The work lands even if the caller already gave up.
 * A down node rejects it; otherwise the node's scripts may reject it or scale its CPU cost before
 * the node kind takes over.
 */
export function onArrive(k: Kernel, attId: number) {
  const att = k.s.atts[attId];
  if (!att) return;
  const call = k.s.calls[att.call];
  const nodeId = att.to;
  const ncfg = k.nodeCfg[nodeId];
  const rt = k.s.nodes[nodeId];
  const req = k.s.reqs[att.req];
  const job: Job = {
    id: k.id(), req: att.req, node: nodeId, att: attId, step: 0, slot: false, kb: req ? req.kb : 1,
    cpuMult: 1, slow: 1, queued: false,
  };
  k.s.jobs[job.id] = job;
  rt.bArrivals++;
  k.trace(req, nodeId, 'arrive');
  if (!rt.up) { reject(k, job, 503, 'node down'); return; }
  for (const sc of k.scripts) {
    if (sc.nodeId !== nodeId || !sc.onRequest) continue;
    const r = runHook(k, sc, 'onRequest', [{
      id: job.req, type: req?.type ?? 'internal', priority: req?.pri ?? 'low', payloadKB: job.kb, key: req?.key ?? 0, attempt: call ? call.n : 1,
    }]);
    if (r && typeof r === 'object') {
      if (typeof r.reject === 'number') { reject(k, job, r.reject, 'script'); return; }
      if (typeof r.cpuMultiplier === 'number' && r.cpuMultiplier > 0) job.cpuMult = r.cpuMultiplier;
    }
  }
  NODE_BEHAVIORS[ncfg.kind].arrive(job, ncfg, rt, k.nodes);
}

/** A call the job made has finished: its node kind decides what happens next (default: pass the status back). */
export function downstreamDone(k: Kernel, job: Job, status: number) {
  const n = k.nodeCfg[job.node];
  const behavior = NODE_BEHAVIORS[n.kind];
  if (behavior.downstreamDone) behavior.downstreamDone(job, status, n, k.s.nodes[job.node], k.nodes);
  else respond(k, job.id, status);
}

export function reject(k: Kernel, job: Job, status: number, why: string) {
  k.s.nodes[job.node].bRejected++;
  k.trace(k.s.reqs[job.req], job.node, 'reject', `${status} ${why}`);
  respond(k, job.id, status);
}

/**
 * The job leaves its node: the kind releases what it held, then the reply travels back over the
 * edge, unless nobody waits any more or the reply is lost (the caller then times out).
 */
export function respond(k: Kernel, jobId: number, status: number) {
  const job = k.s.jobs[jobId];
  if (!job) return;
  delete k.s.jobs[jobId];
  const n = k.nodeCfg[job.node];
  NODE_BEHAVIORS[n.kind].release?.(job, n, k.s.nodes[job.node], k.nodes);
  const att = k.s.atts[job.att];
  if (!att) return;
  const req = k.s.reqs[job.req];
  k.trace(req, job.node, 'response', String(status));
  if (!k.s.calls[att.call]) { delete k.s.atts[att.id]; return; }
  const edge = k.edgeCfg[att.edge];
  const loss = k.s.edges[edge.id].drop ?? edge.lossPct;
  if (loss > 0 && k.rnd('e:' + edge.id) * 100 < loss) return;
  const kb = status >= 400 ? (n.gateway?.respBytes ?? 512) / 1024 : 1;
  k.push(k.s.t + networkDelay(k, edge, kb), 'resp', att.id, status);
}

/** Take a node down: every job on it fails with 500 and its kind drops what it held. Services restart after restartMs when `autoRestart`. */
export function crash(k: Kernel, nodeId: string, autoRestart: boolean) {
  const rt = k.s.nodes[nodeId];
  const n = k.nodeCfg[nodeId];
  if (!rt.up) return;
  accumulateBusyTime(rt, k.s.t);
  rt.up = false;
  rt.crashedAt = k.s.t;
  rt.bCrashed++;
  const victims: number[] = [];
  for (const id in k.s.jobs) if (k.s.jobs[id].node === nodeId) victims.push(k.s.jobs[id].id);
  NODE_BEHAVIORS[n.kind].clearOnCrash?.(rt);
  for (const id of victims) {
    const j = k.s.jobs[id];
    if (j) { j.slot = false; j.queued = false; respond(k, id, 500); }
  }
  if (autoRestart) k.push(k.s.t + (n.service?.restartMs ?? 10000), 'restart', 0, 0, nodeId);
}

/** Event 'restart' (and chaos): bring a node back up. */
export function restart(k: Kernel, nodeId: string) {
  const rt = k.s.nodes[nodeId];
  if (rt.up) return;
  accumulateBusyTime(rt, k.s.t);
  rt.up = true;
}
