// Client traffic: when requests are created (open loop: a Poisson process following the wave;
// closed loop: users with think time) and what they look like (type, payload, key).

import { exponential, lognormal, pickCdf } from '../prng';
import type { NodeCfg, Wave } from '../types';
import { finishClient, startCall } from './calls';
import type { Kernel } from './kernel';
import { CLIENT_ROOT, type Req } from './state';

/** Schedule every client's first request: open-loop generators at t = 0, closed-loop users spread over one think time. */
export function startClients(k: Kernel) {
  for (const n of k.sc.nodes) {
    if (!n.client) continue;
    if (n.client.loop === 'open') k.push(0, 'gen', 0, 0, n.id);
    else {
      const users = Math.max(1, Math.floor(n.client.users));
      for (let u = 0; u < users; u++) k.push(k.rnd('n:' + n.id) * Math.max(1, n.client.thinkMs), 'user', u, 0, n.id);
    }
  }
}

/** Event 'gen': an open-loop client sends one request and schedules the next. */
export function generateOpenLoopRequest(k: Kernel, clientId: string) {
  const n = k.nodeCfg[clientId];
  const rate = clientRate(k, n, k.s.t);
  if (rate > 0) {
    newClientRequest(k, n, -1);
    const dt = exponential(k.s.rng['n:' + clientId], 1000 / rate);
    k.push(k.s.t + Math.max(0.001, dt), 'gen', 0, 0, clientId);
  } else {
    k.push((k.s.tick + 1) * k.sc.tickMs, 'gen', 0, 0, clientId);
  }
}

/** Event 'user': a closed-loop user sends its next request (finishClient schedules the one after). */
export function sendUserRequest(k: Kernel, clientId: string, user: number) {
  newClientRequest(k, k.nodeCfg[clientId], user);
}

/** Requests per second a client sends at time t: its wave, scaled by any 'spike' chaos. */
export function clientRate(k: Kernel, n: NodeCfg, t: number): number {
  return Math.max(0, waveRate(n.client!.wave, t) * (k.s.clients[n.id]?.rateMult ?? 1));
}

/** Requests per second of a wave at time t (ms). */
export function waveRate(w: Wave, t: number): number {
  switch (w.shape) {
    case 'steady': return w.rps;
    case 'ramp':
      if (t < w.startMs) return w.rps;
      if (t < w.startMs + w.durationMs) return w.rps + ((w.peakRps - w.rps) * (t - w.startMs)) / Math.max(1, w.durationMs);
      return w.peakRps;
    case 'step': return t < w.startMs ? w.rps : w.peakRps;
    case 'spike': return t >= w.startMs && t < w.startMs + w.durationMs ? w.peakRps : w.rps;
    case 'daily': {
      const period = Math.max(1000, w.durationMs);
      const tri = 1 - Math.abs((2 * (t % period)) / period - 1); // triangle 0 -> 1 -> 0
      return w.rps + (w.peakRps - w.rps) * tri * tri * (3 - 2 * tri); // smoothstep
    }
    case 'custom': {
      const p = w.points;
      if (!p.length) return w.rps;
      if (t <= p[0][0]) return p[0][1];
      if (t >= p[p.length - 1][0]) return p[p.length - 1][1];
      for (let i = 1; i < p.length; i++) {
        if (t <= p[i][0]) {
          const [t0, r0] = p[i - 1];
          const [t1, r1] = p[i];
          return r0 + ((r1 - r0) * (t - t0)) / Math.max(1, t1 - t0);
        }
      }
      return w.rps;
    }
  }
  return w.rps;
}

function newClientRequest(k: Kernel, n: NodeCfg, user: number) {
  const c = n.client!;
  const stream = 'n:' + n.id;
  // request type, weighted by the mix
  let total = 0;
  for (const m of c.mix) total += Math.max(0, m.weight);
  let pick = k.rnd(stream) * total;
  let type = c.mix[0];
  for (const m of c.mix) {
    pick -= Math.max(0, m.weight);
    if (pick < 0) { type = m; break; }
  }
  if (!type) type = { name: 'request', weight: 1, priority: 'high', payloadP50KB: 1, payloadP99KB: 4 };
  const kb = lognormal(k.s.rng[stream], type.payloadP50KB, type.payloadP99KB);
  const key = pickCdf(k.zipf[n.id], k.rnd(stream));
  const req: Req = {
    id: k.id(), client: n.id, type: type.name, pri: type.priority, key, kb, start: k.s.t, retries: 0,
    hops: [], path: [n.id], user, internal: false,
  };
  k.s.reqs[req.id] = req;
  const edge = k.out[n.id][0];
  if (!edge) {
    finishClient(k, req, 503);
    return;
  }
  startCall(k, n.id, edge, req.id, CLIENT_ROOT);
}
