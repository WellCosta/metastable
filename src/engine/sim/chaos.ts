// Chaos actions: scheduled in the scenario or added live as inputs, applied at the start of their
// tick, and undone after `durationMs` when they have one.

import type { ChaosAction } from '../types';
import { crash, restart } from './jobs';
import type { Kernel } from './kernel';

/** Rebuild the chaos schedule from the scenario's actions plus live inputs (each at its own tick). */
export function scheduleChaos(k: Kernel, inputs: { tick: number; action: ChaosAction }[]) {
  k.chaosByTick.clear();
  for (const c of k.sc.chaos) addChaos(k, Math.floor(c.atMs / k.sc.tickMs), c);
  for (const i of inputs) addChaos(k, i.tick, i.action);
}

/** Apply every action scheduled for this tick, in schedule order. */
export function applyChaosDue(k: Kernel, tick: number) {
  const due = k.chaosByTick.get(tick);
  if (due) for (const a of due) applyChaos(k, a);
}

/** Event 'chaosEnd': undo an action whose duration is over. */
export function endChaos(k: Kernel, a: ChaosAction) {
  const s = k.s;
  switch (a.type) {
    case 'kill': if (s.nodes[a.target]) restart(k, a.target); break;
    case 'slow': if (s.nodes[a.target]) { s.nodes[a.target].slow = 1; s.nodes[a.target].slowFraction = 1; } break;
    case 'leak': if (s.nodes[a.target]) s.nodes[a.target].leakKB = 0; break;
    case 'drop': if (s.edges[a.target]) s.edges[a.target].drop = null; break;
    case 'spike': for (const id in s.clients) if (a.target === '*' || a.target === id) s.clients[id].rateMult = 1; break;
  }
}

function addChaos(k: Kernel, tick: number, a: ChaosAction) {
  const list = k.chaosByTick.get(tick) ?? [];
  list.push(a);
  k.chaosByTick.set(tick, list);
}

function applyChaos(k: Kernel, a: ChaosAction) {
  const s = k.s;
  switch (a.type) {
    case 'kill': if (s.nodes[a.target]) crash(k, a.target, false); break;
    case 'restart': if (s.nodes[a.target]) restart(k, a.target); break;
    case 'slow': if (s.nodes[a.target]) { s.nodes[a.target].slow = a.value; s.nodes[a.target].slowFraction = a.fraction ?? 1; } break;
    case 'leak': if (s.nodes[a.target]) s.nodes[a.target].leakKB = a.value; break;
    case 'drop': if (s.edges[a.target]) s.edges[a.target].drop = a.value; break;
    case 'spike':
      for (const id in s.clients) if (a.target === '*' || a.target === id) s.clients[id].rateMult = a.value;
      break;
  }
  if (a.durationMs && a.durationMs > 0) k.push(s.t + a.durationMs, 'chaosEnd', 0, 0, '', a);
}
