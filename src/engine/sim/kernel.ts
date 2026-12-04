// What every part of the simulation shares: the scenario's lookups, the state, the event queue,
// random streams, ids and the request trace. The parts (traffic, calls, jobs, chaos, scripting,
// telemetry) are plain functions that take the kernel as their first argument.

import { next, seedFrom, zipfCdf } from '../prng';
import type { CompiledScript } from '../scripts';
import type { Bucket, CallPolicy, ChaosAction, EdgeCfg, Hop, LogEntry, NodeCfg, Scenario } from '../types';
import { popEvent, pushEvent } from './eventQueue';
import type { NodeContext } from './nodes';
import { newBreaker, newNodeRuntime, round3, type Call, type Ev, type Req, type SimState } from './state';

export interface SimHooks {
  onBucket(b: Bucket): void;
  onLog(e: LogEntry): void;
  series(): Bucket[]; // finalized buckets (may extend beyond the current tick)
}

export class Kernel {
  readonly nodeCfg: Record<string, NodeCfg> = {};
  readonly edgeCfg: Record<string, EdgeCfg> = {};
  /** Outgoing edges per node, in scenario order. */
  readonly out: Record<string, EdgeCfg[]> = {};
  /** Key popularity CDF per client. */
  readonly zipf: Record<string, number[]> = {};
  readonly chaosByTick = new Map<number, ChaosAction[]>();
  readonly ticksPerBucket: number;
  s!: SimState;
  /** The view node kinds get; set once by the Sim constructor. */
  nodes!: NodeContext;

  constructor(readonly sc: Scenario, readonly hooks: SimHooks, readonly scripts: CompiledScript[]) {
    this.ticksPerBucket = Math.max(1, Math.round(1000 / sc.tickMs));
    for (const n of sc.nodes) {
      this.nodeCfg[n.id] = n;
      this.out[n.id] = [];
    }
    for (const e of sc.edges) {
      if (!this.nodeCfg[e.source] || !this.nodeCfg[e.target]) continue;
      this.edgeCfg[e.id] = e;
      this.out[e.source].push(e);
    }
    for (const n of sc.nodes) if (n.client) this.zipf[n.id] = zipfCdf(Math.max(1, n.client.keys.count), n.client.keys.zipfS);
  }

  /** Fresh state at t = 0: one runtime and random stream per node, edge and script. */
  resetState() {
    const s: SimState = {
      t: 0, tick: 0, seq: 0, nextId: 1, heap: [], rng: {}, reqs: {}, calls: {}, atts: {}, jobs: {},
      nodes: {}, edges: {}, clients: {}, bucketIndex: 0,
      acc: { sent: 0, attempts: 0, retries: 0, done: 0, s2xx: 0, s429: 0, s4xx: 0, s5xx: 0, s504: 0, lat: [], custom: {} },
      scriptState: {}, scriptErrors: [],
    };
    for (const n of this.sc.nodes) {
      s.rng['n:' + n.id] = seedFrom(this.sc.seed + '|n|' + n.id);
      s.nodes[n.id] = newNodeRuntime(n.gateway?.burst ?? 0);
      if (n.client) s.clients[n.id] = { rateMult: 1 };
    }
    for (const e of Object.values(this.edgeCfg)) {
      s.rng['e:' + e.id] = seedFrom(this.sc.seed + '|e|' + e.id);
      s.edges[e.id] = { calls: 0, inflight: 0, drop: null, breaker: newBreaker() };
    }
    for (const sc of this.sc.scripts) {
      s.rng['s:' + sc.id] = seedFrom(this.sc.seed + '|s|' + sc.id);
      s.scriptState[sc.id] = {};
    }
    this.s = s;
  }

  /** Schedule an event at time `t`. The kinds and their payload slots are listed in handleEvent (index.ts). */
  push(t: number, k: string, a = 0, b = 0, s = '', d?: any) {
    const ev: Ev = { t, seq: this.s.seq++, k, a, b, s };
    if (d !== undefined) ev.d = d;
    pushEvent(this.s.heap, ev);
  }

  pop(): Ev | undefined {
    return popEvent(this.s.heap);
  }

  /** Next number in [0, 1) from a named stream ('n:<node>', 'e:<edge>', 's:<script>'). */
  rnd(stream: string): number {
    let st = this.s.rng[stream];
    if (!st) st = this.s.rng[stream] = seedFrom(this.sc.seed + '|' + stream);
    return next(st);
  }

  id(): number {
    return this.s.nextId++;
  }

  /** Add a hop to a client request's timeline (capped at 80; internal messages are not traced). */
  trace(req: Req | undefined, node: string, ev: Hop['ev'], info?: string) {
    if (!req || req.internal || req.hops.length >= 80) return;
    const h: Hop = { node, ev, t: round3(this.s.t) };
    if (info) h.info = info;
    req.hops.push(h);
    if (ev === 'arrive' && req.path[req.path.length - 1] !== node) req.path.push(node);
  }

  /** A client's calls follow the client policy; every other call follows its edge's policy. */
  policyFor(call: Call): CallPolicy {
    const from = this.nodeCfg[call.from];
    if (from.kind === 'client' && from.client) return from.client.policy;
    return this.edgeCfg[call.edge].policy;
  }
}
