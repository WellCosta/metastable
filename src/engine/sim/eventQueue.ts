// Binary min-heap of events ordered by (t, seq): earlier time first, then scheduling order.
// The heap is a plain array inside the simulation state, so it is snapshotted with it.

import type { Ev } from './state';

export function pushEvent(heap: Ev[], ev: Ev) {
  heap.push(ev);
  let i = heap.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (isEarlier(heap[i], heap[p])) { const tmp = heap[i]; heap[i] = heap[p]; heap[p] = tmp; i = p; } else break;
  }
}

export function popEvent(heap: Ev[]): Ev | undefined {
  if (!heap.length) return undefined;
  const top = heap[0];
  const last = heap.pop()!;
  if (heap.length) {
    heap[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < heap.length && isEarlier(heap[l], heap[m])) m = l;
      if (r < heap.length && isEarlier(heap[r], heap[m])) m = r;
      if (m === i) break;
      const tmp = heap[i]; heap[i] = heap[m]; heap[m] = tmp; i = m;
    }
  }
  return top;
}

function isEarlier(a: Ev, b: Ev): boolean {
  return a.t < b.t || (a.t === b.t && a.seq < b.seq);
}
