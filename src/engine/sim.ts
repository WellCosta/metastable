// Deterministic discrete-event simulation of a request-serving system.
//
// All mutable state lives in `this.s` (plain JSON data) so the runner can snapshot it
// with structuredClone and replay from any snapshot. Events are ordered by (time, seq).
// Randomness comes only from seeded per-stream PRNGs stored in the state.

import { exponential, lognormal, next, pickCdf, seedFrom, zipfCdf, type RngState } from './prng';
import type {
  Bucket, CallPolicy, ChaosAction, EdgeCfg, Hop, LogEntry, NodeBucket, NodeCfg, NodeStatus, Scenario,
} from './types';
import type { CompiledScript, ScriptCtx } from './scripts';

// ---------- state shapes ----------

interface Ev {
  t: number;
  seq: number;
  k: string;
  a: number;
  b: number;
  s: string;
  d?: any;
}

interface Req {
  id: number;
  client: string;
  type: string;
  pri: 'high' | 'low';
  key: number;
  kb: number;
  start: number;
  retries: number;
  hops: Hop[];
  path: string[];
  user: number; // closed-loop user index, -1 otherwise
  internal: boolean;
}

interface Call {
  id: number;
  req: number;
  from: string;
  edge: string;
  to: string;
  parent: number; // job id, -1 = client root, -2 = fire and forget
  n: number; // attempts made
}

interface Attempt {
  id: number;
  call: number;
  to: string;
  edge: string;
  req: number;
  done: boolean;
  shortCircuited?: boolean; // rejected by the caller's own open breaker, never sent
}

interface Job {
  id: number;
  req: number;
  node: string;
  att: number; // inbound attempt
  step: number; // index of the next downstream call
  slot: boolean;
  kb: number;
  cpuMult: number;
  slow: number;
  queued: boolean;
}

interface Breaker {
  state: 'closed' | 'open' | 'half';
  openUntil: number;
  winStart: number;
  total: number;
  fails: number;
  probe: boolean;
  probeAtt: number; // attempt id of the half-open probe, -1 if none
}

interface NodeRt {
  up: boolean;
  crashedAt: number;
  slow: number;
  slowFraction: number;
  leakKB: number;
  leakedMB: number;
  memKB: number;
  slotsUsed: number;
  lowSlots: number;
  waitQ: number[];
  coresBusy: number;
  cpuQ: number[];
  busyInt: number;
  busyT: number;
  busyMark: number;
  conns: number;
  dbQ: number[];
  keys: Record<string, [number, number, number]>; // key -> [expiry, lastUse, uses]
  keyCount: number;
  pending: Record<string, number[]>;
  tokens: number;
  tokenT: number;
  lq: number[];
  draining: boolean;
  rr: number;
  backlog: number;
  drainAcc: number;
  cpuMult: number;
  rateOverride: number | null;
  retryTokens: number;
  // bucket accumulators
  bArrivals: number;
  bMaxQueue: number;
  bHits: number;
  bMisses: number;
  bCrashed: number;
  bRejected: number;
}

interface EdgeRt {
  calls: number;
  inflight: number;
  drop: number | null;
  breaker: Breaker;
}

interface ClientRt {
  rateMult: number;
}

export interface SimState {
  t: number;
  tick: number;
  seq: number;
  nextId: number;
  heap: Ev[];
  rng: Record<string, RngState>;
  reqs: Record<number, Req>;
  calls: Record<number, Call>;
  atts: Record<number, Attempt>;
  jobs: Record<number, Job>;
  nodes: Record<string, NodeRt>;
  edges: Record<string, EdgeRt>;
  clients: Record<string, ClientRt>;
  bucketIndex: number;
  acc: { sent: number; attempts: number; retries: number; done: number; s2xx: number; s429: number; s4xx: number; s5xx: number; s504: number; lat: number[]; custom: Record<string, number> };
  scriptState: Record<string, any>;
  scriptErrors: string[];
}

export interface SimHooks {
  onBucket(b: Bucket): void;
  onLog(e: LogEntry): void;
  series(): Bucket[]; // finalized buckets (may extend beyond the current tick)
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

export class Sim {
  readonly sc: Scenario;
  s: SimState;
  private nodeCfg: Record<string, NodeCfg> = {};
  private edgeCfg: Record<string, EdgeCfg> = {};
  private out: Record<string, EdgeCfg[]> = {};
  private zipf: Record<string, number[]> = {};
  private chaosByTick = new Map<number, ChaosAction[]>();
  readonly ticksPerBucket: number;
  scripts: CompiledScript[] = [];
  private hooks: SimHooks;

  constructor(sc: Scenario, hooks: SimHooks, scripts: CompiledScript[] = []) {
    this.sc = sc;
    this.hooks = hooks;
    this.scripts = scripts;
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
    for (const c of sc.chaos) this.addChaos(Math.floor(c.atMs / sc.tickMs), c);
    this.s = this.initialState();
  }

  addChaos(tick: number, a: ChaosAction) {
    const list = this.chaosByTick.get(tick) ?? [];
    list.push(a);
    this.chaosByTick.set(tick, list);
  }

  clearInputChaos(inputs: { tick: number; action: ChaosAction }[]) {
    this.chaosByTick.clear();
    for (const c of this.sc.chaos) this.addChaos(Math.floor(c.atMs / this.sc.tickMs), c);
    for (const i of inputs) this.addChaos(i.tick, i.action);
  }

  private initialState(): SimState {
    const s: SimState = {
      t: 0, tick: 0, seq: 0, nextId: 1, heap: [], rng: {}, reqs: {}, calls: {}, atts: {}, jobs: {},
      nodes: {}, edges: {}, clients: {}, bucketIndex: 0,
      acc: { sent: 0, attempts: 0, retries: 0, done: 0, s2xx: 0, s429: 0, s4xx: 0, s5xx: 0, s504: 0, lat: [], custom: {} },
      scriptState: {}, scriptErrors: [],
    };
    for (const n of this.sc.nodes) {
      s.rng['n:' + n.id] = seedFrom(this.sc.seed + '|n|' + n.id);
      s.nodes[n.id] = {
        up: true, crashedAt: -1, slow: 1, slowFraction: 1, leakKB: 0, leakedMB: 0, memKB: 0, slotsUsed: 0, lowSlots: 0,
        waitQ: [], coresBusy: 0, cpuQ: [], busyInt: 0, busyT: 0, busyMark: 0, conns: 0, dbQ: [], keys: {}, keyCount: 0,
        pending: {}, tokens: n.gateway?.burst ?? 0, tokenT: 0, lq: [], draining: false, rr: 0, backlog: 0, drainAcc: 0,
        cpuMult: 1, rateOverride: null, retryTokens: 10,
        bArrivals: 0, bMaxQueue: 0, bHits: 0, bMisses: 0, bCrashed: 0, bRejected: 0,
      };
      if (n.client) s.clients[n.id] = { rateMult: 1 };
    }
    for (const e of Object.values(this.edgeCfg)) {
      s.rng['e:' + e.id] = seedFrom(this.sc.seed + '|e|' + e.id);
      s.edges[e.id] = { calls: 0, inflight: 0, drop: null, breaker: { state: 'closed', openUntil: 0, winStart: 0, total: 0, fails: 0, probe: false, probeAtt: -1 } };
    }
    for (const sc of this.sc.scripts) {
      s.rng['s:' + sc.id] = seedFrom(this.sc.seed + '|s|' + sc.id);
      s.scriptState[sc.id] = {};
    }
    this.s = s;
    for (const n of this.sc.nodes) {
      if (!n.client) continue;
      if (n.client.loop === 'open') this.push(0, 'gen', 0, 0, n.id);
      else {
        const users = Math.max(1, Math.floor(n.client.users));
        for (let u = 0; u < users; u++) this.push(this.rnd('n:' + n.id) * Math.max(1, n.client.thinkMs), 'user', u, 0, n.id);
      }
    }
    return s;
  }

  // ---------- event queue (binary heap on (t, seq)) ----------

  private push(t: number, k: string, a = 0, b = 0, s = '', d?: any) {
    const ev: Ev = { t, seq: this.s.seq++, k, a, b, s };
    if (d !== undefined) ev.d = d;
    const h = this.s.heap;
    h.push(ev);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (less(h[i], h[p])) { const tmp = h[i]; h[i] = h[p]; h[p] = tmp; i = p; } else break;
    }
  }

  private pop(): Ev | undefined {
    const h = this.s.heap;
    if (!h.length) return undefined;
    const top = h[0];
    const last = h.pop()!;
    if (h.length) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < h.length && less(h[l], h[m])) m = l;
        if (r < h.length && less(h[r], h[m])) m = r;
        if (m === i) break;
        const tmp = h[i]; h[i] = h[m]; h[m] = tmp; i = m;
      }
    }
    return top;
  }

  nextEventTime(): number | null {
    return this.s.heap.length ? this.s.heap[0].t : null;
  }

  private rnd(stream: string): number {
    let st = this.s.rng[stream];
    if (!st) st = this.s.rng[stream] = seedFrom(this.sc.seed + '|' + stream);
    return next(st);
  }

  private id(): number {
    return this.s.nextId++;
  }

  // ---------- main loop ----------

  /** Process one tick: chaos inputs for this tick, all events in [t, t + tickMs), per-tick hooks. */
  step() {
    const s = this.s;
    const tick = s.tick;
    const start = tick * this.sc.tickMs;
    const end = start + this.sc.tickMs;
    s.t = start;
    const chaos = this.chaosByTick.get(tick);
    if (chaos) for (const a of chaos) this.applyChaos(a);
    for (;;) {
      const h = s.heap;
      if (!h.length || h[0].t >= end) break;
      const ev = this.pop()!;
      s.t = ev.t;
      this.handle(ev);
    }
    s.t = end;
    this.perTick();
    s.tick = tick + 1;
    if (s.tick % this.ticksPerBucket === 0) this.finalizeBucket();
  }

  private handle(ev: Ev) {
    switch (ev.k) {
      case 'gen': return this.onGen(ev.s);
      case 'user': return this.onUser(ev.s, ev.a);
      case 'arrive': return this.onArrive(ev.a);
      case 'resp': return this.onResp(ev.a, ev.b);
      case 'timeout': return this.onTimeout(ev.a);
      case 'retry': return this.sendAttempt(ev.a);
      case 'cpu': return this.onCpuDone(ev.a);
      case 'db': return this.onDbDone(ev.a);
      case 'hit': return this.respond(ev.a, 200);
      case 'drain': return this.onLeakyDrain(ev.s);
      case 'restart': return this.onRestart(ev.s, ev.a);
      case 'chaosEnd': return this.endChaos(ev.d as ChaosAction);
      case 'sched': return this.runScheduled(ev.d);
    }
  }

  // ---------- traffic ----------

  rateAt(n: NodeCfg, t: number): number {
    const w = n.client!.wave;
    let r = w.rps;
    switch (w.shape) {
      case 'steady': r = w.rps; break;
      case 'ramp':
        if (t < w.startMs) r = w.rps;
        else if (t < w.startMs + w.durationMs) r = w.rps + ((w.peakRps - w.rps) * (t - w.startMs)) / Math.max(1, w.durationMs);
        else r = w.peakRps;
        break;
      case 'step': r = t < w.startMs ? w.rps : w.peakRps; break;
      case 'spike': r = t >= w.startMs && t < w.startMs + w.durationMs ? w.peakRps : w.rps; break;
      case 'daily': {
        const period = Math.max(1000, w.durationMs);
        const tri = 1 - Math.abs((2 * (t % period)) / period - 1); // triangle 0 -> 1 -> 0
        r = w.rps + (w.peakRps - w.rps) * tri * tri * (3 - 2 * tri); // smoothstep
        break;
      }
      case 'custom': {
        const p = w.points;
        if (!p.length) r = w.rps;
        else if (t <= p[0][0]) r = p[0][1];
        else if (t >= p[p.length - 1][0]) r = p[p.length - 1][1];
        else {
          for (let i = 1; i < p.length; i++) {
            if (t <= p[i][0]) {
              const [t0, r0] = p[i - 1];
              const [t1, r1] = p[i];
              r = r0 + ((r1 - r0) * (t - t0)) / Math.max(1, t1 - t0);
              break;
            }
          }
        }
        break;
      }
    }
    return Math.max(0, r * (this.s.clients[n.id]?.rateMult ?? 1));
  }

  private onGen(clientId: string) {
    const n = this.nodeCfg[clientId];
    const rate = this.rateAt(n, this.s.t);
    if (rate > 0) {
      this.newClientRequest(n, -1);
      const dt = exponential(this.s.rng['n:' + clientId], 1000 / rate);
      this.push(this.s.t + Math.max(0.001, dt), 'gen', 0, 0, clientId);
    } else {
      this.push((this.s.tick + 1) * this.sc.tickMs, 'gen', 0, 0, clientId);
    }
  }

  private onUser(clientId: string, user: number) {
    this.newClientRequest(this.nodeCfg[clientId], user);
  }

  private newClientRequest(n: NodeCfg, user: number) {
    const c = n.client!;
    const stream = 'n:' + n.id;
    // request type
    let total = 0;
    for (const m of c.mix) total += Math.max(0, m.weight);
    let pick = this.rnd(stream) * total;
    let type = c.mix[0];
    for (const m of c.mix) {
      pick -= Math.max(0, m.weight);
      if (pick < 0) { type = m; break; }
    }
    if (!type) type = { name: 'request', weight: 1, priority: 'high', payloadP50KB: 1, payloadP99KB: 4 };
    const kb = lognormal(this.s.rng[stream], type.payloadP50KB, type.payloadP99KB);
    const key = pickCdf(this.zipf[n.id], this.rnd(stream));
    const req: Req = {
      id: this.id(), client: n.id, type: type.name, pri: type.priority, key, kb, start: this.s.t, retries: 0,
      hops: [], path: [n.id], user, internal: false,
    };
    this.s.reqs[req.id] = req;
    const edge = this.out[n.id][0];
    if (!edge) {
      this.finishClient(req, 503);
      return;
    }
    this.call(n.id, edge, req.id, -1);
  }

  private hop(req: Req | undefined, node: string, ev: Hop['ev'], info?: string) {
    if (!req || req.internal || req.hops.length >= 80) return;
    const h: Hop = { node, ev, t: round3(this.s.t) };
    if (info) h.info = info;
    req.hops.push(h);
    if (ev === 'arrive' && req.path[req.path.length - 1] !== node) req.path.push(node);
  }

  // ---------- calls, attempts, retries, breakers ----------

  private policyFor(call: Call): CallPolicy {
    const from = this.nodeCfg[call.from];
    if (from.kind === 'client' && from.client) return from.client.policy;
    return this.edgeCfg[call.edge].policy;
  }

  private call(from: string, edge: EdgeCfg, reqId: number, parent: number) {
    const call: Call = { id: this.id(), req: reqId, from, edge: edge.id, to: edge.target, parent, n: 0 };
    this.s.calls[call.id] = call;
    this.sendAttempt(call.id);
  }

  private sendAttempt(callId: number) {
    const call = this.s.calls[callId];
    if (!call) return;
    const req = this.s.reqs[call.req];
    const pol = this.policyFor(call);
    const ert = this.s.edges[call.edge];
    const edge = this.edgeCfg[call.edge];
    call.n++;
    const att: Attempt = { id: this.id(), call: callId, to: call.to, edge: call.edge, req: call.req, done: false };
    this.s.atts[att.id] = att;
    if (call.n === 1 && pol.retry.budgetPct > 0) {
      const crt = this.s.nodes[call.from];
      crt.retryTokens = Math.min(100, crt.retryTokens + pol.retry.budgetPct / 100);
    }
    if (call.parent === -1 && req) {
      this.s.acc.attempts++;
      if (call.n === 1) this.s.acc.sent++;
      else this.s.acc.retries++;
    }
    // circuit breaker on the caller side of this edge
    if (pol.breaker.enabled) {
      const br = ert.breaker;
      if (br.state === 'open' && this.s.t >= br.openUntil) { br.state = 'half'; br.probe = false; br.probeAtt = -1; }
      if (br.state === 'open' || (br.state === 'half' && br.probe)) {
        // Rejected locally: says nothing about the downstream, so it must not feed the breaker.
        att.shortCircuited = true;
        this.hop(req, call.from, 'reject', 'circuit open');
        this.push(this.s.t, 'resp', att.id, 503);
        return;
      }
      if (br.state === 'half') { br.probe = true; br.probeAtt = att.id; }
    }
    ert.calls++;
    ert.inflight++;
    this.hop(req, call.from, 'call', '→ ' + this.nodeCfg[call.to].label);
    const loss = ert.drop ?? edge.lossPct;
    if (pol.timeoutMs !== null && pol.timeoutMs > 0) this.push(this.s.t + pol.timeoutMs, 'timeout', att.id);
    if (loss > 0 && this.rnd('e:' + edge.id) * 100 < loss) {
      this.hop(req, call.from, 'drop', 'packet lost');
      return;
    }
    const lat = this.netDelay(edge, req ? req.kb : 1);
    this.push(this.s.t + lat, 'arrive', att.id);
  }

  private netDelay(edge: EdgeCfg, kb: number): number {
    const base = lognormal(this.s.rng['e:' + edge.id], Math.max(0, edge.latencyMs), Math.max(edge.latencyMs, edge.latencyP99Ms));
    const transfer = kb / Math.max(0.001, edge.bandwidthMBps);
    return Math.max(0.001, base + transfer);
  }

  private recordBreaker(call: Call, ok: boolean, attId: number) {
    const pol = this.policyFor(call);
    if (!pol.breaker.enabled) return;
    const br = this.s.edges[call.edge].breaker;
    const b = pol.breaker;
    if (br.state === 'half') {
      // Only the probe decides; late replies to attempts sent before the breaker opened are ignored.
      if (attId !== br.probeAtt) return;
      br.probeAtt = -1;
      if (ok) { br.state = 'closed'; br.total = 0; br.fails = 0; br.winStart = this.s.t; }
      else { br.state = 'open'; br.openUntil = this.s.t + b.openMs; }
      br.probe = false;
      return;
    }
    if (this.s.t - br.winStart > b.windowMs) { br.winStart = this.s.t; br.total = 0; br.fails = 0; }
    br.total++;
    if (!ok) br.fails++;
    if (br.state === 'closed' && br.total >= b.minRequests && br.fails / br.total >= b.errorThreshold) {
      br.state = 'open';
      br.openUntil = this.s.t + b.openMs;
    }
  }

  private onTimeout(attId: number) {
    const att = this.s.atts[attId];
    if (!att || att.done) return;
    const call = this.s.calls[att.call];
    if (call) this.hop(this.s.reqs[call.req], call.from, 'timeout');
    this.attemptResult(att, 504);
  }

  private onResp(attId: number, status: number) {
    const att = this.s.atts[attId];
    if (!att) return;
    if (!att.done) this.attemptResult(att, status); // otherwise: late reply after a timeout, ignored
    delete this.s.atts[attId];
  }

  private attemptResult(att: Attempt, status: number) {
    att.done = true;
    const call = this.s.calls[att.call];
    if (!call) return;
    const ert = this.s.edges[call.edge];
    if (ert.inflight > 0) ert.inflight--;
    const ok = status < 400;
    if (!att.shortCircuited) this.recordBreaker(call, ok, att.id);
    const req = this.s.reqs[call.req];
    if (!ok) {
      const pol = this.policyFor(call);
      const crt = this.s.nodes[call.from];
      const budgetOk = pol.retry.budgetPct <= 0 || crt.retryTokens >= 1;
      if (RETRYABLE.has(status) && call.n <= pol.retry.maxRetries && budgetOk && (call.parent === -2 || req)) {
        if (pol.retry.budgetPct > 0) crt.retryTokens -= 1;
        let delay = 0;
        if (pol.retry.backoff === 'exponential') {
          delay = pol.retry.baseMs;
          for (let i = 1; i < call.n; i++) delay *= 2;
          delay = Math.min(pol.retry.maxMs, delay);
        }
        if (pol.retry.jitter === 'full') delay = this.rnd('n:' + call.from) * delay;
        if (req) req.retries++;
        this.hop(req, call.from, 'retry', `attempt ${call.n + 1} in ${round3(delay)} ms`);
        this.push(this.s.t + delay, 'retry', call.id);
        return;
      }
    }
    delete this.s.calls[call.id];
    this.callDone(call, status);
  }

  private callDone(call: Call, status: number) {
    if (call.parent === -1) {
      const req = this.s.reqs[call.req];
      if (req) this.finishClient(req, status);
      return;
    }
    if (call.parent === -2) {
      const req = this.s.reqs[call.req];
      if (req) delete this.s.reqs[req.id];
      return;
    }
    const job = this.s.jobs[call.parent];
    if (!job) return; // parent job died (crash) meanwhile
    this.downstreamDone(job, status);
  }

  private finishClient(req: Req, status: number) {
    const a = this.s.acc;
    delete this.s.reqs[req.id];
    const latency = this.s.t - req.start;
    a.done++;
    if (status < 300) a.s2xx++;
    else if (status === 429) a.s429++;
    else if (status < 500) a.s4xx++;
    else if (status === 504) a.s504++;
    else a.s5xx++;
    a.lat.push(latency);
    this.hooks.onLog({
      id: req.id, client: req.client, type: req.type, priority: req.pri, startMs: round3(req.start), endMs: round3(this.s.t),
      status, latencyMs: round3(latency), retries: req.retries, payloadKB: round3(req.kb), path: req.path, hops: req.hops,
    });
    const n = this.nodeCfg[req.client];
    if (req.user >= 0 && n.client) this.push(this.s.t + n.client.thinkMs, 'user', req.user, 0, n.id);
  }

  // ---------- arrival at a node ----------

  private onArrive(attId: number) {
    const att = this.s.atts[attId];
    if (!att) return;
    // Even if the caller already gave up (timed out), the work still lands on the callee.
    const call = this.s.calls[att.call];
    const nodeId = att.to;
    const ncfg = this.nodeCfg[nodeId];
    const rt = this.s.nodes[nodeId];
    const req = this.s.reqs[att.req];
    const job: Job = {
      id: this.id(), req: att.req, node: nodeId, att: attId, step: 0, slot: false, kb: req ? req.kb : 1,
      cpuMult: 1, slow: 1, queued: false,
    };
    this.s.jobs[job.id] = job;
    rt.bArrivals++;
    this.hop(req, nodeId, 'arrive');
    if (!rt.up) { this.reject(job, 503, 'node down'); return; }
    // learner scripts attached to this node
    for (const sc of this.scripts) {
      if (sc.nodeId !== nodeId || !sc.onRequest) continue;
      const r = this.runHook(sc, 'onRequest', [{
        id: job.req, type: req?.type ?? 'internal', priority: req?.pri ?? 'low', payloadKB: job.kb, key: req?.key ?? 0, attempt: call ? call.n : 1,
      }]);
      if (r && typeof r === 'object') {
        if (typeof r.reject === 'number') { this.reject(job, r.reject, 'script'); return; }
        if (typeof r.cpuMultiplier === 'number' && r.cpuMultiplier > 0) job.cpuMult = r.cpuMultiplier;
      }
    }
    switch (ncfg.kind) {
      case 'gateway': return this.arriveGateway(job, ncfg, rt);
      case 'lb': return this.arriveLb(job, ncfg);
      case 'service': return this.arriveService(job, ncfg, rt);
      case 'database': return this.arriveDb(job, ncfg, rt);
      case 'cache': return this.arriveCache(job, ncfg, rt);
      case 'queue': return this.arriveQueue(job, ncfg, rt);
      default: return this.respond(job.id, 200);
    }
  }

  private reject(job: Job, status: number, why: string) {
    this.s.nodes[job.node].bRejected++;
    this.hop(this.s.reqs[job.req], job.node, 'reject', `${status} ${why}`);
    this.respond(job.id, status);
  }

  private forward(job: Job, edge: EdgeCfg) {
    this.call(job.node, edge, job.req, job.id);
  }

  private downstreamDone(job: Job, status: number) {
    const n = this.nodeCfg[job.node];
    if (n.kind === 'service') {
      if (status >= 400) { this.respond(job.id, 502); return; }
      job.step++;
      this.serviceNextStep(job);
      return;
    }
    if (n.kind === 'cache') { this.cacheFilled(job, status); return; }
    this.respond(job.id, status); // gateway / lb pass the status through
  }

  // gateway
  private arriveGateway(job: Job, n: NodeCfg, rt: NodeRt) {
    const g = n.gateway!;
    const edge = this.out[n.id][0];
    if (!edge) { this.reject(job, 503, 'no upstream'); return; }
    if (!g.enabled) { this.forward(job, edge); return; }
    const rate = rt.rateOverride ?? g.ratePerSec;
    if (g.algo === 'leaky') {
      if (rt.lq.length >= Math.max(1, g.burst)) { this.reject(job, 429, 'rate limited'); return; }
      rt.lq.push(job.id);
      if (!rt.draining) { rt.draining = true; this.push(this.s.t, 'drain', 0, 0, n.id); }
      return;
    }
    rt.tokens = Math.min(g.burst, rt.tokens + ((this.s.t - rt.tokenT) * rate) / 1000);
    rt.tokenT = this.s.t;
    if (rt.tokens >= 1) { rt.tokens -= 1; this.forward(job, edge); }
    else this.reject(job, 429, 'rate limited');
  }

  private onLeakyDrain(nodeId: string) {
    const rt = this.s.nodes[nodeId];
    const n = this.nodeCfg[nodeId];
    const id = rt.lq.shift();
    if (id !== undefined && this.s.jobs[id]) this.forward(this.s.jobs[id], this.out[nodeId][0]);
    if (rt.lq.length) this.push(this.s.t + 1000 / Math.max(0.001, rt.rateOverride ?? n.gateway!.ratePerSec), 'drain', 0, 0, nodeId);
    else rt.draining = false;
  }

  // load balancer
  private arriveLb(job: Job, n: NodeCfg) {
    const hc = n.lb!.healthCheckMs;
    const cands = this.out[n.id].filter((e) => {
      const t = this.s.nodes[e.target];
      return t.up || this.s.t < t.crashedAt + hc;
    });
    if (!cands.length) { this.reject(job, 503, 'no healthy backend'); return; }
    const rt = this.s.nodes[n.id];
    let pick: EdgeCfg;
    if (n.lb!.algo === 'least') {
      pick = cands[0];
      for (const e of cands) if (this.s.edges[e.id].inflight < this.s.edges[pick.id].inflight) pick = e;
    } else if (n.lb!.algo === 'p2c' && cands.length > 1) {
      const a = cands[Math.floor(this.rnd('n:' + n.id) * cands.length)];
      const b = cands[Math.floor(this.rnd('n:' + n.id) * cands.length)];
      pick = this.s.edges[a.id].inflight <= this.s.edges[b.id].inflight ? a : b;
    } else {
      pick = cands[rt.rr % cands.length];
      rt.rr = (rt.rr + 1) % 1000000;
    }
    this.forward(job, pick);
  }

  // service
  private arriveService(job: Job, n: NodeCfg, rt: NodeRt) {
    const req = this.s.reqs[job.req];
    const sv = n.service!;
    if (sv.bulkhead > 0 && req && req.pri === 'low' && rt.lowSlots >= sv.bulkhead) { this.reject(job, 503, 'bulkhead full'); return; }
    if (rt.slotsUsed < n.hw!.workerSlots) { this.acquireSlot(job, n, rt); return; }
    if (rt.waitQ.length < sv.maxQueue) {
      rt.waitQ.push(job.id);
      job.queued = true;
      rt.bMaxQueue = Math.max(rt.bMaxQueue, rt.waitQ.length);
      this.hop(req, n.id, 'queue', `${rt.waitQ.length} waiting`);
      return;
    }
    this.reject(job, 503, 'queue full');
  }

  private acquireSlot(job: Job, n: NodeCfg, rt: NodeRt) {
    const req = this.s.reqs[job.req];
    job.slot = true;
    job.queued = false;
    rt.slotsUsed++;
    if (req && req.pri === 'low') rt.lowSlots++;
    rt.memKB += job.kb;
    if (rt.leakKB > 0) rt.leakedMB += rt.leakKB / 1024;
    if (this.memUsedMB(n, rt) >= n.hw!.memoryMB) { this.crash(n.id, true); return; }
    if (rt.slow !== 1 && this.rnd('n:' + n.id) < rt.slowFraction) job.slow = rt.slow;
    this.startCpu(job, n, rt);
  }

  memUsedMB(n: NodeCfg, rt: NodeRt): number {
    return (n.service?.baseMemMB ?? 128) + rt.memKB / 1024 + rt.leakedMB;
  }

  private markBusy(rt: NodeRt) {
    rt.busyInt += rt.coresBusy * (this.s.t - rt.busyT);
    rt.busyT = this.s.t;
  }

  private startCpu(job: Job, n: NodeCfg, rt: NodeRt) {
    if (rt.coresBusy >= n.hw!.cores) { rt.cpuQ.push(job.id); return; }
    this.markBusy(rt);
    rt.coresBusy++;
    const sv = n.service!;
    let cost = sv.cpuCostMs;
    if (sv.cpuModel === 'linear') cost += sv.cpuPerKB * job.kb;
    else if (sv.cpuModel === 'quadratic') cost += sv.cpuPerKB * job.kb * job.kb;
    const util = rt.coresBusy / n.hw!.cores;
    const over = Math.max(0, util - 0.8);
    cost *= 1 + sv.slowK * over * over;
    cost *= job.cpuMult * rt.cpuMult * job.slow;
    this.hop(this.s.reqs[job.req], n.id, 'cpu', `${round3(cost)} ms on core`);
    this.push(this.s.t + cost, 'cpu', job.id);
  }

  private onCpuDone(jobId: number) {
    const job = this.s.jobs[jobId];
    if (!job) return;
    const n = this.nodeCfg[job.node];
    const rt = this.s.nodes[job.node];
    this.markBusy(rt);
    rt.coresBusy = Math.max(0, rt.coresBusy - 1);
    while (rt.cpuQ.length && rt.coresBusy < n.hw!.cores) {
      const nid = rt.cpuQ.shift()!;
      const nj = this.s.jobs[nid];
      if (nj) this.startCpu(nj, n, rt);
    }
    this.serviceNextStep(job);
  }

  private serviceNextStep(job: Job) {
    const outs = this.out[job.node];
    if (job.step < outs.length) { this.forward(job, outs[job.step]); return; }
    this.respond(job.id, 200);
  }

  // database
  private arriveDb(job: Job, n: NodeCfg, rt: NodeRt) {
    const db = n.database!;
    if (rt.conns < db.pool) { this.startQuery(job, n, rt); return; }
    if (rt.dbQ.length < db.maxQueue) {
      rt.dbQ.push(job.id);
      job.queued = true;
      rt.bMaxQueue = Math.max(rt.bMaxQueue, rt.dbQ.length);
      this.hop(this.s.reqs[job.req], n.id, 'queue', `${rt.dbQ.length} waiting for a connection`);
      return;
    }
    this.reject(job, 503, 'pool exhausted');
  }

  private startQuery(job: Job, n: NodeCfg, rt: NodeRt) {
    const db = n.database!;
    job.slot = true;
    job.queued = false;
    rt.conns++;
    const util = rt.conns / db.pool;
    const over = Math.max(0, util - 0.8);
    let dur = lognormal(this.s.rng['n:' + n.id], db.readMs, db.readMs * 4);
    if (rt.slow !== 1 && this.rnd('n:' + n.id) < rt.slowFraction) dur *= rt.slow;
    dur *= 1 + db.slowK * over * over;
    dur *= rt.cpuMult * job.cpuMult;
    this.hop(this.s.reqs[job.req], n.id, 'cpu', `query ${round3(dur)} ms`);
    this.push(this.s.t + dur, 'db', job.id);
  }

  private onDbDone(jobId: number) {
    const job = this.s.jobs[jobId];
    if (!job) return;
    this.respond(jobId, 200);
  }

  // cache
  private arriveCache(job: Job, n: NodeCfg, rt: NodeRt) {
    const c = n.cache!;
    const req = this.s.reqs[job.req];
    const key = String(req ? req.key : 0);
    const ent = rt.keys[key];
    if (ent && ent[0] > this.s.t) {
      ent[1] = this.s.t;
      ent[2]++;
      rt.bHits++;
      this.hop(req, n.id, 'hit');
      this.push(this.s.t + c.hitMs, 'hit', job.id);
      return;
    }
    rt.bMisses++;
    this.hop(req, n.id, 'miss');
    const edge = this.out[n.id][0];
    if (!edge) { this.push(this.s.t + c.hitMs, 'hit', job.id); return; }
    if (c.coalesce) {
      const waiting = rt.pending[key];
      if (waiting) { waiting.push(job.id); return; }
      rt.pending[key] = [];
    }
    this.forward(job, edge);
  }

  private cacheFilled(job: Job, status: number) {
    const n = this.nodeCfg[job.node];
    const rt = this.s.nodes[job.node];
    const c = n.cache!;
    const req = this.s.reqs[job.req];
    const key = String(req ? req.key : 0);
    if (status < 400) {
      if (!rt.keys[key]) {
        if (rt.keyCount >= c.capacity) this.evict(rt, c.policy);
        rt.keyCount++;
      }
      let ttl = c.ttlMs;
      if (c.ttlJitterPct > 0) ttl *= 1 + ((this.rnd('n:' + n.id) * 2 - 1) * c.ttlJitterPct) / 100;
      rt.keys[key] = [this.s.t + ttl, this.s.t, 1];
    }
    const waiters = rt.pending[key];
    if (waiters && c.coalesce) {
      delete rt.pending[key];
      for (const w of waiters) if (this.s.jobs[w]) this.respond(w, status);
    }
    this.respond(job.id, status);
  }

  private evict(rt: NodeRt, policy: 'lru' | 'lfu') {
    let victim: string | null = null;
    let best = Infinity;
    for (const k in rt.keys) {
      const e = rt.keys[k];
      const score = policy === 'lru' ? e[1] : e[2];
      if (score < best) { best = score; victim = k; }
    }
    if (victim !== null) { delete rt.keys[victim]; rt.keyCount--; }
  }

  // queue (Kafka-style): accept, then consumers drain at a fixed rate
  private arriveQueue(job: Job, n: NodeCfg, rt: NodeRt) {
    if (rt.backlog >= n.queue!.capacity) { this.reject(job, 503, 'queue full'); return; }
    rt.backlog++;
    rt.bMaxQueue = Math.max(rt.bMaxQueue, rt.backlog);
    this.respond(job.id, 202);
  }

  // ---------- responses and resource release ----------

  private respond(jobId: number, status: number) {
    const job = this.s.jobs[jobId];
    if (!job) return;
    delete this.s.jobs[jobId];
    const n = this.nodeCfg[job.node];
    const rt = this.s.nodes[job.node];
    if (job.slot) {
      if (n.kind === 'service') {
        rt.slotsUsed = Math.max(0, rt.slotsUsed - 1);
        const req = this.s.reqs[job.req];
        if (req && req.pri === 'low') rt.lowSlots = Math.max(0, rt.lowSlots - 1);
        rt.memKB = Math.max(0, rt.memKB - job.kb);
        while (rt.waitQ.length && rt.slotsUsed < n.hw!.workerSlots && rt.up) {
          const nid = rt.waitQ.shift()!;
          const nj = this.s.jobs[nid];
          if (nj) this.acquireSlot(nj, n, rt);
        }
      } else if (n.kind === 'database') {
        rt.conns = Math.max(0, rt.conns - 1);
        while (rt.dbQ.length && rt.conns < n.database!.pool && rt.up) {
          const nid = rt.dbQ.shift()!;
          const nj = this.s.jobs[nid];
          if (nj) this.startQuery(nj, n, rt);
        }
      }
    } else if (job.queued) {
      if (n.kind === 'service') rt.waitQ = rt.waitQ.filter((x) => x !== job.id);
      if (n.kind === 'database') rt.dbQ = rt.dbQ.filter((x) => x !== job.id);
    }
    const att = this.s.atts[job.att];
    if (!att) return;
    const req = this.s.reqs[job.req];
    this.hop(req, job.node, 'response', String(status));
    if (!this.s.calls[att.call]) { delete this.s.atts[att.id]; return; } // nobody is waiting any more
    const edge = this.edgeCfg[att.edge];
    const loss = this.s.edges[edge.id].drop ?? edge.lossPct;
    if (loss > 0 && this.rnd('e:' + edge.id) * 100 < loss) return; // reply lost: caller will time out
    const kb = status >= 400 ? (n.gateway?.respBytes ?? 512) / 1024 : 1;
    this.push(this.s.t + this.netDelay(edge, kb), 'resp', att.id, status);
  }

  private crash(nodeId: string, autoRestart: boolean) {
    const rt = this.s.nodes[nodeId];
    const n = this.nodeCfg[nodeId];
    if (!rt.up) return;
    this.markBusy(rt);
    rt.up = false;
    rt.crashedAt = this.s.t;
    rt.bCrashed++;
    const victims: number[] = [];
    for (const k in this.s.jobs) if (this.s.jobs[k].node === nodeId) victims.push(this.s.jobs[k].id);
    rt.slotsUsed = 0; rt.lowSlots = 0; rt.waitQ = []; rt.cpuQ = []; rt.coresBusy = 0; rt.memKB = 0; rt.leakedMB = 0;
    rt.conns = 0; rt.dbQ = []; rt.keys = {}; rt.keyCount = 0; rt.pending = {}; rt.backlog = 0; rt.lq = []; rt.draining = false;
    for (const id of victims) {
      const j = this.s.jobs[id];
      if (j) { j.slot = false; j.queued = false; this.respond(id, 500); }
    }
    if (autoRestart) this.push(this.s.t + (n.service?.restartMs ?? 10000), 'restart', 0, 0, nodeId);
  }

  private onRestart(nodeId: string, _a: number) {
    const rt = this.s.nodes[nodeId];
    if (rt.up) return;
    this.markBusy(rt);
    rt.up = true;
  }

  // ---------- chaos ----------

  private applyChaos(a: ChaosAction) {
    const s = this.s;
    switch (a.type) {
      case 'kill': if (s.nodes[a.target]) this.crash(a.target, false); break;
      case 'restart': if (s.nodes[a.target]) this.onRestart(a.target, 0); break;
      case 'slow': if (s.nodes[a.target]) { s.nodes[a.target].slow = a.value; s.nodes[a.target].slowFraction = a.fraction ?? 1; } break;
      case 'leak': if (s.nodes[a.target]) s.nodes[a.target].leakKB = a.value; break;
      case 'drop': if (s.edges[a.target]) s.edges[a.target].drop = a.value; break;
      case 'spike':
        for (const id in s.clients) if (a.target === '*' || a.target === id) s.clients[id].rateMult = a.value;
        break;
    }
    if (a.durationMs && a.durationMs > 0) this.push(s.t + a.durationMs, 'chaosEnd', 0, 0, '', a);
  }

  private endChaos(a: ChaosAction) {
    const s = this.s;
    switch (a.type) {
      case 'kill': if (s.nodes[a.target]) this.onRestart(a.target, 0); break;
      case 'slow': if (s.nodes[a.target]) { s.nodes[a.target].slow = 1; s.nodes[a.target].slowFraction = 1; } break;
      case 'leak': if (s.nodes[a.target]) s.nodes[a.target].leakKB = 0; break;
      case 'drop': if (s.edges[a.target]) s.edges[a.target].drop = null; break;
      case 'spike': for (const id in s.clients) if (a.target === '*' || a.target === id) s.clients[id].rateMult = 1; break;
    }
  }

  // ---------- per tick ----------

  private perTick() {
    // queue consumers
    for (const n of this.sc.nodes) {
      if (n.kind !== 'queue') continue;
      const rt = this.s.nodes[n.id];
      if (!rt.up) continue;
      rt.drainAcc += (n.queue!.consumerRate * this.sc.tickMs) / 1000;
      const edge = this.out[n.id][0];
      while (rt.drainAcc >= 1 && rt.backlog > 0) {
        rt.drainAcc -= 1;
        rt.backlog--;
        if (edge) {
          const req: Req = { id: this.id(), client: n.id, type: 'message', pri: 'low', key: 0, kb: 1, start: this.s.t, retries: 0, hops: [], path: [], user: -1, internal: true };
          this.s.reqs[req.id] = req;
          this.call(n.id, edge, req.id, -2);
        }
      }
      if (rt.backlog === 0) rt.drainAcc = Math.min(rt.drainAcc, 1);
    }
    for (const sc of this.scripts) if (sc.onTick) this.runHook(sc, 'onTick', []);
  }

  // ---------- scripts ----------

  private makeCtx(sc: CompiledScript): ScriptCtx {
    const sim = this;
    return {
      now: this.s.t,
      tick: this.s.tick,
      state: this.s.scriptState[sc.id],
      random: () => sim.rnd('s:' + sc.id),
      metrics: {
        window: (name: string, ms: number, node?: string) => sim.metricWindow(name, ms, node ?? sc.nodeId ?? undefined).avg,
        rate: (name: string, ms: number, node?: string) => sim.metricWindow(name, ms, node ?? sc.nodeId ?? undefined).slope,
      },
      node: (id?: string) => {
        const nid = id ?? sc.nodeId ?? '';
        const rt = sim.s.nodes[nid];
        const cfg = sim.nodeCfg[nid];
        return {
          id: nid,
          up: rt ? rt.up : false,
          queue: rt ? rt.waitQ.length + rt.dbQ.length + rt.backlog : 0,
          slotsUsed: rt ? rt.slotsUsed : 0,
          memoryMB: rt && cfg ? round3(sim.memUsedMB(cfg, rt)) : 0,
          set(opts: { cpuMultiplier?: number; leakKB?: number; gatewayRate?: number | null }) {
            if (!rt) return;
            if (typeof opts.cpuMultiplier === 'number') rt.cpuMult = opts.cpuMultiplier;
            if (typeof opts.leakKB === 'number') rt.leakKB = opts.leakKB;
            if (opts.gatewayRate !== undefined) rt.rateOverride = opts.gatewayRate;
          },
        };
      },
      emit: (name: string, value: number) => { sim.s.acc.custom[name] = value; },
      schedule: (delayMs: number, handler: string, data?: any) => {
        sim.push(sim.s.t + Math.max(0, delayMs), 'sched', 0, 0, '', { script: sc.id, handler, data: data === undefined ? null : JSON.parse(JSON.stringify(data)) });
      },
      log: (msg: string) => { sim.scriptError(sc, 'log: ' + msg); },
    };
  }

  private runHook(sc: CompiledScript, hook: string, args: any[]): any {
    const fn = (sc as any)[hook] ?? sc.handlers[hook];
    if (typeof fn !== 'function') return undefined;
    try {
      return fn(this.makeCtx(sc), ...args);
    } catch (e: any) {
      this.scriptError(sc, `${hook}: ${e?.message ?? String(e)}`);
      return undefined;
    }
  }

  private runScheduled(d: { script: string; handler: string; data: any }) {
    const sc = this.scripts.find((x) => x.id === d.script);
    if (sc) this.runHook(sc, d.handler, [d.data]);
  }

  private scriptError(sc: CompiledScript, msg: string) {
    const errs = this.s.scriptErrors;
    const line = `[${sc.name} @ ${round3(this.s.t)} ms] ${msg}`;
    if (errs.length < 50) errs.push(line);
  }

  metricWindow(name: string, ms: number, nodeId?: string): { avg: number; slope: number } {
    const series = this.hooks.series();
    const upto = Math.min(this.s.bucketIndex, series.length);
    const count = Math.max(1, Math.round(ms / 1000));
    const from = Math.max(0, upto - count);
    const vals: number[] = [];
    for (let i = from; i < upto; i++) vals.push(metricOf(series[i], name, nodeId));
    if (!vals.length) return { avg: 0, slope: 0 };
    let sum = 0;
    for (const v of vals) sum += v;
    const slope = vals.length > 1 ? (vals[vals.length - 1] - vals[0]) / (vals.length - 1) : 0;
    return { avg: sum / vals.length, slope };
  }

  // ---------- telemetry ----------

  private finalizeBucket() {
    const s = this.s;
    const a = s.acc;
    const lat = a.lat.slice().sort((x, y) => x - y);
    const pct = (p: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : 0);
    const bucketMs = this.ticksPerBucket * this.sc.tickMs;
    const nodes: Record<string, NodeBucket> = {};
    for (const n of this.sc.nodes) {
      const rt = s.nodes[n.id];
      this.markBusy(rt);
      const cores = n.hw?.cores ?? 1;
      const cpu = n.kind === 'service' ? Math.min(1, (rt.busyInt - rt.busyMark) / (cores * bucketMs)) : n.kind === 'database' ? rt.conns / Math.max(1, n.database!.pool) : 0;
      rt.busyMark = rt.busyInt;
      const queue = rt.waitQ.length + rt.dbQ.length + rt.backlog + rt.lq.length;
      const maxQ = n.service?.maxQueue ?? n.database?.maxQueue ?? n.queue?.capacity ?? 0;
      let status: NodeStatus = 'healthy';
      if (!rt.up) status = 'crashed';
      else if ((maxQ > 0 && Math.max(queue, rt.bMaxQueue) >= 0.8 * maxQ) || (n.kind !== 'gateway' && rt.bRejected > 0)) status = 'overloaded';
      else if (cpu > 0.8 || queue > 0 || rt.bRejected > 0) status = 'degraded';
      nodes[n.id] = {
        arrivals: rt.bArrivals,
        cpu: round3(cpu),
        memMB: round3(n.kind === 'service' ? this.memUsedMB(n, rt) : 0),
        slots: n.kind === 'database' ? rt.conns : rt.slotsUsed,
        queue,
        maxQueue: Math.max(rt.bMaxQueue, queue),
        hits: rt.bHits,
        misses: rt.bMisses,
        status,
        crashed: rt.bCrashed,
        rejected: rt.bRejected,
      };
      rt.bArrivals = 0; rt.bMaxQueue = 0; rt.bHits = 0; rt.bMisses = 0; rt.bCrashed = 0; rt.bRejected = 0;
    }
    const edges: Record<string, number> = {};
    for (const id in s.edges) { edges[id] = s.edges[id].calls; s.edges[id].calls = 0; }
    const b: Bucket = {
      index: s.bucketIndex,
      tMs: s.bucketIndex * bucketMs,
      sent: a.sent, attempts: a.attempts, retries: a.retries, done: a.done,
      s2xx: a.s2xx, s429: a.s429, s4xx: a.s4xx, s5xx: a.s5xx, s504: a.s504,
      p50: round3(pct(0.5)), p95: round3(pct(0.95)), p99: round3(pct(0.99)),
      nodes, edges, custom: { ...a.custom },
    };
    s.acc = { sent: 0, attempts: 0, retries: 0, done: 0, s2xx: 0, s429: 0, s4xx: 0, s5xx: 0, s504: 0, lat: [], custom: {} };
    s.bucketIndex++;
    this.hooks.onBucket(b);
  }

  /** Live view of node runtime used by the canvas. */
  nodeView(id: string) {
    const rt = this.s.nodes[id];
    const n = this.nodeCfg[id];
    if (!rt || !n) return null;
    return {
      up: rt.up,
      queue: rt.waitQ.length + rt.dbQ.length + rt.backlog + rt.lq.length,
      slots: n.kind === 'database' ? rt.conns : rt.slotsUsed,
      memMB: n.kind === 'service' ? round3(this.memUsedMB(n, rt)) : 0,
      coresBusy: rt.coresBusy,
    };
  }
}

function less(a: Ev, b: Ev): boolean {
  return a.t < b.t || (a.t === b.t && a.seq < b.seq);
}

export function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

export function metricOf(b: Bucket, name: string, nodeId?: string): number {
  const nb = nodeId ? b.nodes[nodeId] : undefined;
  switch (name) {
    case 'p50': return b.p50;
    case 'p95': return b.p95;
    case 'p99': return b.p99;
    case 'throughput': return b.done;
    case 'goodput': return b.s2xx;
    case 'errorRate': return b.done ? (b.s5xx + b.s504) / b.done : 0;
    case 'retries': return b.retries;
    case 'attempts': return b.attempts;
    case 'cpu': return nb ? nb.cpu : 0;
    case 'queue': return nb ? nb.queue : 0;
    case 'memory': return nb ? nb.memMB : 0;
    case 'arrivals': return nb ? nb.arrivals : 0;
    default: return b.custom[name] ?? 0;
  }
}
