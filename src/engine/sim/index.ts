// Deterministic discrete-event simulation of a request-serving system.
//
// `Sim` is the whole interface: build it from a scenario, call step() once per tick, read or
// replace `s` (plain JSON state, so the runner can snapshot, hash and replay it). Events are
// ordered by (time, seq); randomness comes only from seeded streams kept in the state.
//
// Behind it, each part is its own module over a shared Kernel (kernel.ts):
//   traffic.ts    client request generation and wave shapes
//   calls.ts      attempts, timeouts, retries (retry.ts) and circuit breakers (breaker.ts)
//   jobs.ts       work on nodes: arrival, reply, crash, restart; node kinds in nodes/
//   chaos.ts      scheduled and live chaos actions
//   scripting.ts  user script hooks and their ctx (frozen contract, ADR-0001)
//   telemetry.ts  one-second buckets, metric queries, the canvas view

import type { CompiledScript } from '../scripts';
import type { ChaosAction, Scenario } from '../types';
import { onAttemptReply, onAttemptTimeout, sendAttempt } from './calls';
import { applyChaosDue, endChaos, scheduleChaos } from './chaos';
import { createNodeContext, onArrive, respond, restart } from './jobs';
import { Kernel, type SimHooks } from './kernel';
import { NODE_BEHAVIORS, drainLeakyQueue, finishCpuWork, finishQuery } from './nodes';
import { runScheduledHandler, runTickHooks } from './scripting';
import type { Ev, SimState } from './state';
import { closeBucket, nodeView } from './telemetry';
import { generateOpenLoopRequest, sendUserRequest, startClients } from './traffic';

export type { SimHooks } from './kernel';
export type { SimState } from './state';
export { round3 } from './state';

export class Sim {
  private readonly k: Kernel;

  constructor(sc: Scenario, hooks: SimHooks, scripts: CompiledScript[] = []) {
    const k = new Kernel(sc, hooks, scripts);
    k.nodes = createNodeContext(k);
    scheduleChaos(k, []);
    k.resetState();
    startClients(k);
    this.k = k;
  }

  get sc(): Scenario { return this.k.sc; }
  get ticksPerBucket(): number { return this.k.ticksPerBucket; }
  /** The whole simulation state. The runner replaces it to restore a snapshot. */
  get s(): SimState { return this.k.s; }
  set s(state: SimState) { this.k.s = state; }

  /** Process one tick: chaos due at this tick, all events in [t, t + tickMs), per-tick work, then close the bucket when one ends. */
  step() {
    const k = this.k;
    const s = k.s;
    const tick = s.tick;
    const start = tick * k.sc.tickMs;
    const end = start + k.sc.tickMs;
    s.t = start;
    applyChaosDue(k, tick);
    while (s.heap.length && s.heap[0].t < end) {
      const ev = k.pop()!;
      s.t = ev.t;
      handleEvent(k, ev);
    }
    s.t = end;
    for (const n of k.sc.nodes) NODE_BEHAVIORS[n.kind].everyTick?.(n, s.nodes[n.id], k.nodes);
    runTickHooks(k);
    s.tick = tick + 1;
    if (s.tick % k.ticksPerBucket === 0) closeBucket(k);
  }

  nextEventTime(): number | null {
    return this.k.s.heap.length ? this.k.s.heap[0].t : null;
  }

  /** Reschedule chaos: the scenario's own actions plus these live inputs. */
  clearInputChaos(inputs: { tick: number; action: ChaosAction }[]) {
    scheduleChaos(this.k, inputs);
  }

  /** Live view of one node for the canvas. */
  nodeView(id: string) {
    return nodeView(this.k, id);
  }
}

/** Every event kind, with what its payload slots carry. */
function handleEvent(k: Kernel, ev: Ev) {
  switch (ev.k) {
    case 'gen': return generateOpenLoopRequest(k, ev.s); // s: client id
    case 'user': return sendUserRequest(k, ev.s, ev.a); // s: client id, a: user index
    case 'arrive': return onArrive(k, ev.a); // a: attempt id
    case 'resp': return onAttemptReply(k, ev.a, ev.b); // a: attempt id, b: status
    case 'timeout': return onAttemptTimeout(k, ev.a); // a: attempt id
    case 'retry': return sendAttempt(k, ev.a); // a: call id
    case 'cpu': return finishCpuWork(ev.a, k.nodes); // a: job id
    case 'db': return finishQuery(ev.a, k.nodes); // a: job id
    case 'hit': return respond(k, ev.a, 200); // a: job id
    case 'drain': return drainLeakyQueue(ev.s, k.nodes); // s: gateway id
    case 'restart': return restart(k, ev.s); // s: node id
    case 'chaosEnd': return endChaos(k, ev.d as ChaosAction); // d: the action
    case 'sched': return runScheduledHandler(k, ev.d); // d: { script, handler, data }
  }
}
