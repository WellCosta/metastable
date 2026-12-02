import { defaultPolicy, hardware, makeEdge, makeNode } from './defaults';
import type { NodeCfg, Scenario } from './types';

export interface Preset {
  id: string;
  title: string;
  brief: string;
  watch: string[];
  hints: string[];
  refs: string;
  build(): Scenario;
}

function scenario(name: string, nodes: NodeCfg[], edges: Scenario['edges'], extra: Partial<Scenario> = {}): Scenario {
  return { version: 1, name, seed: 'seed-1', tickMs: 10, durationMs: 90000, nodes, edges, chaos: [], scripts: [], ...extra };
}

export const PRESETS: Preset[] = [
  {
    id: 'missing-timeout',
    title: 'Missing timeout → resource exhaustion',
    brief:
      'At 20 s, 30% of database queries become 100× slower (about 1.5 s) (a lock on a hot table). The API service calls the database with no timeout, so each slow query holds a worker slot. Slots run out, requests pile up in the queue and get 503s, even though the CPU is mostly idle.',
    watch: ['Service worker slots pinned at the limit', 'Service CPU stays low while 5xx climbs', 'Queue depth on the service'],
    hints: [
      'Select the edge from API service to Database and set a 200 ms timeout. Slow queries now fail fast (502) and free their slot, so the other 70% of requests keep succeeding.',
      'Add a bulkhead or a smaller connection pool and compare.',
    ],
    refs: 'Release It! (Nygard): timeouts and bulkheads · Google SRE book, ch. 22 "Addressing cascading failures"',
    build() {
      const c = makeNode('client', 'client', 40, 200, 'Users');
      c.client!.wave.rps = 300;
      c.client!.policy = defaultPolicy({ timeoutMs: 2000 });
      const lb = makeNode('lb', 'lb', 260, 200, 'Load Balancer');
      const s1 = makeNode('service', 'api-1', 480, 100, 'API service 1');
      const s2 = makeNode('service', 'api-2', 480, 300, 'API service 2');
      for (const s of [s1, s2]) { s.hw = hardware('custom', { cores: 4, memoryMB: 4096, workerSlots: 24 }); s.service!.cpuCostMs = 4; s.service!.maxQueue = 200; }
      const db = makeNode('database', 'db', 720, 200, 'Database');
      db.database = { pool: 400, readMs: 15, maxQueue: 500, slowK: 2 };
      return scenario('Missing timeout → resource exhaustion', [c, lb, s1, s2, db], [
        makeEdge('e-client-lb', 'client', 'lb'),
        makeEdge('e-lb-api1', 'lb', 'api-1'),
        makeEdge('e-lb-api2', 'lb', 'api-2'),
        makeEdge('e-api1-db', 'api-1', 'db'),
        makeEdge('e-api2-db', 'api-2', 'db'),
      ], { chaos: [{ atMs: 20000, type: 'slow', target: 'db', value: 100, fraction: 0.3, durationMs: 0 }] });
    },
  },
  {
    id: 'retry-storm',
    title: 'Retry storm',
    brief:
      'Clients time out after 500 ms and retry 3 times immediately. At 20 s the database slows down 8× for 15 s. Timeouts trigger retries, retries multiply the load 4×, and the services stay overloaded long after the database recovers: their queues are full of requests the clients already gave up on (a metastable failure).',
    watch: ['Attempts and retries per second vs. requests sent', 'Goodput (2xx) not recovering after 35 s', 'Service queue depth and 503/504 counts'],
    hints: [
      'Pin this run as the baseline. Then select the Users node: switch retries to exponential backoff with full jitter and set a 10% retry budget. Start a new run and compare.',
      'Try backoff + jitter without the budget: retries are spread out but not reduced, so the overload persists.',
      'Enable the circuit breaker on the client policy, or reduce max retries to 1.',
    ],
    refs: 'Google SRE book, ch. 22 · AWS Builders\' Library "Timeouts, retries and backoff with jitter" · DDIA ch. 8',
    build() {
      const c = makeNode('client', 'client', 40, 200, 'Users');
      c.client!.wave.rps = 400;
      c.client!.policy = defaultPolicy({ timeoutMs: 500, retry: { maxRetries: 3, backoff: 'none', baseMs: 100, maxMs: 2000, jitter: 'none', budgetPct: 0 } });
      const lb = makeNode('lb', 'lb', 260, 200, 'Load Balancer');
      const s1 = makeNode('service', 'api-1', 480, 100, 'API service 1');
      const s2 = makeNode('service', 'api-2', 480, 300, 'API service 2');
      for (const s of [s1, s2]) { s.hw = hardware('custom', { cores: 4, memoryMB: 4096, workerSlots: 48 }); s.service!.cpuCostMs = 6; s.service!.maxQueue = 2000; }
      const db = makeNode('database', 'db', 720, 200, 'Database');
      db.database = { pool: 40, readMs: 12, maxQueue: 600, slowK: 4 };
      return scenario('Retry storm', [c, lb, s1, s2, db], [
        makeEdge('e-client-lb', 'client', 'lb'),
        makeEdge('e-lb-api1', 'lb', 'api-1'),
        makeEdge('e-lb-api2', 'lb', 'api-2'),
        makeEdge('e-api1-db', 'api-1', 'db'),
        makeEdge('e-api2-db', 'api-2', 'db'),
      ], { chaos: [{ atMs: 20000, type: 'slow', target: 'db', value: 8, fraction: 1, durationMs: 15000 }] });
    },
  },
  {
    id: 'cache-stampede',
    title: 'Cache stampede',
    brief:
      'All hot keys are loaded at the same moment and share one 20 s TTL, so they expire together. Every expiry sends a burst of misses to the database at once, which overflows its connection pool.',
    watch: ['Cache hit rate dropping every 20 s', 'Database queue depth spikes', '5xx spikes lined up with the expiries'],
    hints: [
      'Turn on request coalescing (singleflight) on the cache: one miss per key goes to the database, the rest wait for it.',
      'Add 30% TTL jitter so keys expire at different times.',
    ],
    refs: 'Facebook "Scaling Memcache" (leases) · Google SRE workbook, "Managing load"',
    build() {
      const c = makeNode('client', 'client', 40, 200, 'Users');
      c.client!.wave.rps = 1200;
      c.client!.keys = { count: 100, zipfS: 0.9 };
      c.client!.policy = defaultPolicy({ timeoutMs: 1000 });
      const s = makeNode('service', 'api', 280, 200, 'API service');
      s.hw = hardware('custom', { cores: 8, memoryMB: 8192, workerSlots: 400 });
      s.service!.cpuCostMs = 1;
      s.service!.maxQueue = 400;
      const cache = makeNode('cache', 'cache', 500, 200, 'Cache');
      cache.cache = { capacity: 1000, policy: 'lru', ttlMs: 20000, ttlJitterPct: 0, coalesce: false, hitMs: 1 };
      const db = makeNode('database', 'db', 720, 200, 'Database');
      db.database = { pool: 20, readMs: 100, maxQueue: 60, slowK: 4 };
      return scenario('Cache stampede', [c, s, cache, db], [
        makeEdge('e-client-api', 'client', 'api'),
        makeEdge('e-api-cache', 'api', 'cache'),
        makeEdge('e-cache-db', 'cache', 'db'),
      ]);
    },
  },
  {
    id: 'overload-rate-limit',
    title: 'Overload + rate limiting',
    brief:
      'Steady traffic of 500 req/s spikes to 1,500 req/s at 20 s for 20 s. The two services can serve about 1,000 req/s on paper, less once CPU passes 80% and work slows down. With the gateway limiter off, queues fill, latency climbs past the client timeout and almost everything fails, including high-priority traffic.',
    watch: ['Goodput during the spike', 'p99 latency vs. the 800 ms client timeout', '429 vs. 503/504 counts'],
    hints: [
      'Select the API Gateway and turn the limiter on (700 req/s, below the point where the services slow down). Excess traffic gets a fast 429 and the rest stays healthy.',
      'Advanced: write a script on the gateway that rejects low-priority requests when the service queue grows.',
    ],
    refs: 'Google SRE book, ch. 21 "Handling overload" · Sam Newman, Building Microservices (2nd ed.), ch. 12',
    build() {
      const c = makeNode('client', 'client', 40, 200, 'Users');
      c.client!.wave = { shape: 'spike', rps: 500, peakRps: 1500, startMs: 20000, durationMs: 20000, points: [] };
      c.client!.mix = [
        { name: 'GET /checkout', weight: 0.7, priority: 'high', payloadP50KB: 4, payloadP99KB: 32 },
        { name: 'POST /telemetry', weight: 0.3, priority: 'low', payloadP50KB: 8, payloadP99KB: 64 },
      ];
      c.client!.policy = defaultPolicy({ timeoutMs: 800 });
      const gw = makeNode('gateway', 'gw', 240, 200, 'API Gateway');
      gw.gateway = { enabled: false, algo: 'token', ratePerSec: 700, burst: 50, respBytes: 512 };
      const lb = makeNode('lb', 'lb', 440, 200, 'Load Balancer');
      const s1 = makeNode('service', 'api-1', 660, 100, 'API service 1');
      const s2 = makeNode('service', 'api-2', 660, 300, 'API service 2');
      for (const s of [s1, s2]) { s.hw = hardware('custom', { cores: 4, memoryMB: 4096, workerSlots: 64 }); s.service!.cpuCostMs = 8; s.service!.maxQueue = 400; }
      return scenario('Overload + rate limiting', [c, gw, lb, s1, s2], [
        makeEdge('e-client-gw', 'client', 'gw'),
        makeEdge('e-gw-lb', 'gw', 'lb'),
        makeEdge('e-lb-api1', 'lb', 'api-1'),
        makeEdge('e-lb-api2', 'lb', 'api-2'),
      ]);
    },
  },
];

export function presetById(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}
