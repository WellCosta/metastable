// Simulation state shapes. Everything here is plain JSON: the runner snapshots it with
// structuredClone and hashes it with JSON.stringify, so key order and shape are part of every
// state hash. A refactor must keep them identical; adding or moving a field changes every hash,
// which only a deliberate behaviour change may do.

import type { Hop } from '../types';
import type { RngState } from '../prng';

/** A scheduled event, ordered by (t, seq). `a`, `b`, `s` and `d` are payload slots whose meaning depends on `k`. */
export interface Ev {
  t: number;
  seq: number;
  k: string;
  a: number;
  b: number;
  s: string;
  d?: any;
}

/** One request, from the client (or a queue consumer) until its final status. */
export interface Req {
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

/** Job id of a call made by the client itself. */
export const CLIENT_ROOT = -1;
/** Job id of a fire-and-forget call made by a queue consumer: nobody waits for it. */
export const FIRE_AND_FORGET = -2;

/** A call from one node over one edge, with its retries. */
export interface Call {
  id: number;
  req: number;
  from: string;
  edge: string;
  to: string;
  parent: number; // job id, CLIENT_ROOT or FIRE_AND_FORGET
  n: number; // attempts made
}

/** One try of a call. */
export interface Attempt {
  id: number;
  call: number;
  to: string;
  edge: string;
  req: number;
  done: boolean;
  shortCircuited?: boolean; // rejected by the caller's own open breaker, never sent
}

/** The work a request causes on one node. */
export interface Job {
  id: number;
  req: number;
  node: string;
  att: number; // inbound attempt
  step: number; // index of the next downstream call
  slot: boolean; // holds a worker slot (service) or a connection (database)
  kb: number;
  cpuMult: number;
  slow: number;
  queued: boolean; // waiting for a slot or a connection
}

/** Circuit breaker on the caller side of an edge. Only breaker.ts changes it. */
export interface Breaker {
  state: 'closed' | 'open' | 'half';
  openUntil: number;
  winStart: number;
  total: number;
  fails: number;
  probe: boolean;
  probeAtt: number; // attempt id of the half-open probe, -1 if none
}

/**
 * Runtime of one node. One flat shape for every kind (it is hashed as is); the comments say
 * which module in `nodes/` owns each field.
 */
export interface NodeRt {
  // lifecycle and chaos (jobs.ts, chaos.ts)
  up: boolean;
  crashedAt: number;
  slow: number;
  slowFraction: number;
  leakKB: number;
  // service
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
  // database
  conns: number;
  dbQ: number[];
  // cache
  keys: Record<string, [number, number, number]>; // key -> [expiry, lastUse, uses]
  keyCount: number;
  pending: Record<string, number[]>;
  // gateway
  tokens: number;
  tokenT: number;
  lq: number[];
  draining: boolean; // a leaky-bucket 'drain' event is pending
  drainAt: number; // time of that pending drain, -1 if none
  nextSendAt: number; // earliest time the leaky bucket may send its next request
  // load balancer
  rr: number;
  // queue
  backlog: number;
  drainAcc: number;
  // scripts (node().set)
  cpuMult: number;
  rateOverride: number | null;
  // retry budget of calls made by this node (retry.ts)
  retryTokens: number;
  // per-bucket counters, reset when a bucket closes
  bArrivals: number;
  bMaxQueue: number;
  bHits: number;
  bMisses: number;
  bCrashed: number;
  bRejected: number;
}

export interface EdgeRt {
  calls: number;
  inflight: number;
  drop: number | null;
  breaker: Breaker;
}

export interface ClientRt {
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

export function newNodeRuntime(gatewayBurst: number): NodeRt {
  return {
    up: true, crashedAt: -1, slow: 1, slowFraction: 1, leakKB: 0, leakedMB: 0, memKB: 0, slotsUsed: 0, lowSlots: 0,
    waitQ: [], coresBusy: 0, cpuQ: [], busyInt: 0, busyT: 0, busyMark: 0, conns: 0, dbQ: [], keys: {}, keyCount: 0,
    pending: {}, tokens: gatewayBurst, tokenT: 0, lq: [], draining: false, drainAt: -1, nextSendAt: 0, rr: 0, backlog: 0, drainAcc: 0,
    cpuMult: 1, rateOverride: null, retryTokens: 10,
    bArrivals: 0, bMaxQueue: 0, bHits: 0, bMisses: 0, bCrashed: 0, bRejected: 0,
  };
}

export function newBreaker(): Breaker {
  return { state: 'closed', openUntil: 0, winStart: 0, total: 0, fails: 0, probe: false, probeAtt: -1 };
}

export function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
