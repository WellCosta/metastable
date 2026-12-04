// Call lifecycle: a call from one node over one edge, sent as one or more attempts.
//
//   startCall → sendAttempt ─(breaker rejects)──────────────→ 'resp' 503 (short-circuit)
//                           ─(packet lost)──────────────────→ only the timeout fires
//                           ─(network delay)─→ 'arrive' (jobs.ts) … 'resp' (reply)
//   reply or 'timeout' → finishAttempt → breaker outcome → retry later, or finishCall
//   finishCall → the client's request finishes, a fire-and-forget message is dropped,
//                or the calling job continues (its node kind's downstreamDone)
//
// Breaker rules live in breaker.ts, retry rules in retry.ts.

import { lognormal } from '../prng';
import type { EdgeCfg } from '../types';
import { admitThroughBreaker, recordBreakerOutcome } from './breaker';
import { downstreamDone } from './jobs';
import type { Kernel } from './kernel';
import { earnRetryTokens, planRetry } from './retry';
import { CLIENT_ROOT, FIRE_AND_FORGET, round3, type Attempt, type Call, type Req } from './state';

/** Start a call from `from` over `edge` on behalf of a request. `parent` is the calling job id, CLIENT_ROOT or FIRE_AND_FORGET. */
export function startCall(k: Kernel, from: string, edge: EdgeCfg, reqId: number, parent: number) {
  const call: Call = { id: k.id(), req: reqId, from, edge: edge.id, to: edge.target, parent, n: 0 };
  k.s.calls[call.id] = call;
  sendAttempt(k, call.id);
}

/** A queue consumer sends one message downstream; nobody waits for its answer. */
export function sendMessage(k: Kernel, fromNodeId: string, edge: EdgeCfg) {
  const req: Req = { id: k.id(), client: fromNodeId, type: 'message', pri: 'low', key: 0, kb: 1, start: k.s.t, retries: 0, hops: [], path: [], user: -1, internal: true };
  k.s.reqs[req.id] = req;
  startCall(k, fromNodeId, edge, req.id, FIRE_AND_FORGET);
}

/** Send the call's next attempt (also event 'retry'). */
export function sendAttempt(k: Kernel, callId: number) {
  const call = k.s.calls[callId];
  if (!call) return;
  const req = k.s.reqs[call.req];
  const pol = k.policyFor(call);
  const ert = k.s.edges[call.edge];
  const edge = k.edgeCfg[call.edge];
  call.n++;
  const att: Attempt = { id: k.id(), call: callId, to: call.to, edge: call.edge, req: call.req, done: false };
  k.s.atts[att.id] = att;
  if (call.n === 1) earnRetryTokens(k.s.nodes[call.from], pol.retry);
  if (call.parent === CLIENT_ROOT && req) {
    k.s.acc.attempts++;
    if (call.n === 1) k.s.acc.sent++;
    else k.s.acc.retries++;
  }
  if (!admitThroughBreaker(ert.breaker, pol.breaker, k.s.t, att.id)) {
    att.shortCircuited = true;
    k.trace(req, call.from, 'reject', 'circuit open');
    k.push(k.s.t, 'resp', att.id, 503);
    return;
  }
  ert.calls++;
  ert.inflight++;
  k.trace(req, call.from, 'call', '→ ' + k.nodeCfg[call.to].label);
  const loss = ert.drop ?? edge.lossPct;
  if (pol.timeoutMs !== null && pol.timeoutMs > 0) k.push(k.s.t + pol.timeoutMs, 'timeout', att.id);
  if (loss > 0 && k.rnd('e:' + edge.id) * 100 < loss) {
    k.trace(req, call.from, 'drop', 'packet lost');
    return;
  }
  k.push(k.s.t + networkDelay(k, edge, req ? req.kb : 1), 'arrive', att.id);
}

/** One-way network time over an edge: lognormal latency plus transfer time for the payload. */
export function networkDelay(k: Kernel, edge: EdgeCfg, kb: number): number {
  const base = lognormal(k.s.rng['e:' + edge.id], Math.max(0, edge.latencyMs), Math.max(edge.latencyMs, edge.latencyP99Ms));
  const transfer = kb / Math.max(0.001, edge.bandwidthMBps);
  return Math.max(0.001, base + transfer);
}

/** Event 'timeout': the caller stops waiting for this attempt. */
export function onAttemptTimeout(k: Kernel, attId: number) {
  const att = k.s.atts[attId];
  if (!att || att.done) return;
  const call = k.s.calls[att.call];
  if (call) k.trace(k.s.reqs[call.req], call.from, 'timeout');
  finishAttempt(k, att, 504);
}

/** Event 'resp': a reply reached the caller. A reply after a timeout is ignored. */
export function onAttemptReply(k: Kernel, attId: number, status: number) {
  const att = k.s.atts[attId];
  if (!att) return;
  if (!att.done) finishAttempt(k, att, status);
  delete k.s.atts[attId];
}

/** Book the client request's final status and latency, log it, and schedule a closed-loop user's next request. */
export function finishClient(k: Kernel, req: Req, status: number) {
  const a = k.s.acc;
  delete k.s.reqs[req.id];
  const latency = k.s.t - req.start;
  a.done++;
  if (status < 300) a.s2xx++;
  else if (status === 429) a.s429++;
  else if (status < 500) a.s4xx++;
  else if (status === 504) a.s504++;
  else a.s5xx++;
  a.lat.push(latency);
  k.hooks.onLog({
    id: req.id, client: req.client, type: req.type, priority: req.pri, startMs: round3(req.start), endMs: round3(k.s.t),
    status, latencyMs: round3(latency), retries: req.retries, payloadKB: round3(req.kb), path: req.path, hops: req.hops,
  });
  const n = k.nodeCfg[req.client];
  if (req.user >= 0 && n.client) k.push(k.s.t + n.client.thinkMs, 'user', req.user, 0, n.id);
}

/** An attempt finished (reply or timeout): update the breaker, then retry or finish the call. */
function finishAttempt(k: Kernel, att: Attempt, status: number) {
  att.done = true;
  const call = k.s.calls[att.call];
  if (!call) return;
  const ert = k.s.edges[call.edge];
  if (ert.inflight > 0) ert.inflight--;
  const ok = status < 400;
  const pol = k.policyFor(call);
  if (!att.shortCircuited) recordBreakerOutcome(ert.breaker, pol.breaker, k.s.t, att.id, ok);
  const req = k.s.reqs[call.req];
  const someoneWaits = call.parent === FIRE_AND_FORGET || req;
  if (!ok && someoneWaits) {
    const delay = planRetry(pol.retry, status, call.n, k.s.nodes[call.from], () => k.rnd('n:' + call.from));
    if (delay !== null) {
      if (req) req.retries++;
      k.trace(req, call.from, 'retry', `attempt ${call.n + 1} in ${round3(delay)} ms`);
      k.push(k.s.t + delay, 'retry', call.id);
      return;
    }
  }
  delete k.s.calls[call.id];
  finishCall(k, call, status);
}

function finishCall(k: Kernel, call: Call, status: number) {
  if (call.parent === CLIENT_ROOT) {
    const req = k.s.reqs[call.req];
    if (req) finishClient(k, req, status);
    return;
  }
  if (call.parent === FIRE_AND_FORGET) {
    const req = k.s.reqs[call.req];
    if (req) delete k.s.reqs[req.id];
    return;
  }
  const job = k.s.jobs[call.parent];
  if (!job) return; // parent job died (crash) meanwhile
  downstreamDone(k, job, status);
}
