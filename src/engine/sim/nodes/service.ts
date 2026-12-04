// Service: worker slots, a wait queue, CPU cores, memory, then its downstream calls in edge order.

import type { Job, NodeRt } from '../state';
import { round3 } from '../state';
import type { NodeCfg, ServiceCfg } from '../../types';
import type { NodeBehavior, NodeContext } from './behavior';
import { overloadSlowdown } from './overload';

export const service: NodeBehavior = {
  arrive(job, n, rt, sim) {
    const req = sim.request(job);
    const sv = n.service!;
    if (sv.bulkhead > 0 && req && req.pri === 'low' && rt.lowSlots >= sv.bulkhead) { sim.reject(job, 503, 'bulkhead full'); return; }
    if (rt.slotsUsed < n.hw!.workerSlots) { acquireSlot(job, n, rt, sim); return; }
    if (rt.waitQ.length < sv.maxQueue) {
      rt.waitQ.push(job.id);
      job.queued = true;
      rt.bMaxQueue = Math.max(rt.bMaxQueue, rt.waitQ.length);
      sim.trace(req, n.id, 'queue', `${rt.waitQ.length} waiting`);
      return;
    }
    sim.reject(job, 503, 'queue full');
  },

  downstreamDone(job, status, _n, _rt, sim) {
    if (status >= 400) { sim.respond(job.id, 502); return; }
    job.step++;
    callNextDownstream(job, sim);
  },

  release(job, n, rt, sim) {
    if (job.slot) {
      rt.slotsUsed = Math.max(0, rt.slotsUsed - 1);
      const req = sim.request(job);
      if (req && req.pri === 'low') rt.lowSlots = Math.max(0, rt.lowSlots - 1);
      rt.memKB = Math.max(0, rt.memKB - job.kb);
      while (rt.waitQ.length && rt.slotsUsed < n.hw!.workerSlots && rt.up) {
        const next = sim.job(rt.waitQ.shift()!);
        if (next) acquireSlot(next, n, rt, sim);
      }
    } else if (job.queued) {
      rt.waitQ = rt.waitQ.filter((x) => x !== job.id);
    }
  },

  clearOnCrash(rt) {
    rt.slotsUsed = 0; rt.lowSlots = 0; rt.waitQ = []; rt.cpuQ = []; rt.coresBusy = 0; rt.memKB = 0; rt.leakedMB = 0;
  },
};

/** Event 'cpu': the job's CPU work is done. Frees the core, starts queued CPU work, then makes the next call. */
export function finishCpuWork(jobId: number, sim: NodeContext) {
  const job = sim.job(jobId);
  if (!job) return;
  const n = sim.nodeConfig(job.node);
  const rt = sim.nodeRuntime(job.node);
  accumulateBusyTime(rt, sim.now);
  rt.coresBusy = Math.max(0, rt.coresBusy - 1);
  while (rt.cpuQ.length && rt.coresBusy < n.hw!.cores) {
    const next = sim.job(rt.cpuQ.shift()!);
    if (next) startCpuWork(next, n, rt, sim);
  }
  callNextDownstream(job, sim);
}

/** Memory in use: base footprint, payloads of requests holding a slot, and leaked memory. */
export function memoryUsedMB(n: NodeCfg, rt: NodeRt): number {
  return (n.service?.baseMemMB ?? 128) + rt.memKB / 1024 + rt.leakedMB;
}

/** Bring the core-busy integral (core·ms) up to `now`. Call before any change to `coresBusy`. */
export function accumulateBusyTime(rt: NodeRt, now: number) {
  rt.busyInt += rt.coresBusy * (now - rt.busyT);
  rt.busyT = now;
}

/**
 * CPU time for one request: the base cost plus the payload term of the CPU model, slowed down
 * above the overload knee, then scaled by script and chaos multipliers.
 */
export function cpuCostMs(sv: ServiceCfg, payloadKB: number, utilization: number, multiplier: number): number {
  let cost = sv.cpuCostMs;
  if (sv.cpuModel === 'linear') cost += sv.cpuPerKB * payloadKB;
  else if (sv.cpuModel === 'quadratic') cost += sv.cpuPerKB * payloadKB * payloadKB;
  cost *= overloadSlowdown(utilization, sv.slowK);
  cost *= multiplier;
  return cost;
}

function acquireSlot(job: Job, n: NodeCfg, rt: NodeRt, sim: NodeContext) {
  const req = sim.request(job);
  job.slot = true;
  job.queued = false;
  rt.slotsUsed++;
  if (req && req.pri === 'low') rt.lowSlots++;
  rt.memKB += job.kb;
  if (rt.leakKB > 0) rt.leakedMB += rt.leakKB / 1024;
  if (memoryUsedMB(n, rt) >= n.hw!.memoryMB) { sim.crash(n.id, true); return; }
  if (rt.slow !== 1 && sim.random(n.id) < rt.slowFraction) job.slow = rt.slow;
  startCpuWork(job, n, rt, sim);
}

function startCpuWork(job: Job, n: NodeCfg, rt: NodeRt, sim: NodeContext) {
  if (rt.coresBusy >= n.hw!.cores) { rt.cpuQ.push(job.id); return; }
  accumulateBusyTime(rt, sim.now);
  rt.coresBusy++;
  const cost = cpuCostMs(n.service!, job.kb, rt.coresBusy / n.hw!.cores, job.cpuMult * rt.cpuMult * job.slow);
  sim.trace(sim.request(job), n.id, 'cpu', `${round3(cost)} ms on core`);
  sim.schedule(sim.now + cost, 'cpu', job.id);
}

/** Make the job's next downstream call, or answer 200 when every outgoing edge has been called. */
function callNextDownstream(job: Job, sim: NodeContext) {
  const outs = sim.outEdges(job.node);
  if (job.step < outs.length) { sim.forward(job, outs[job.step]); return; }
  sim.respond(job.id, 200);
}
