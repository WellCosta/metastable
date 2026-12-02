import type { CallPolicy, EdgeCfg, Hardware, NodeCfg, NodeKind, Scenario, Size } from './types';

export const SIZES: Record<Exclude<Size, 'custom'>, Omit<Hardware, 'size'>> = {
  S: { cores: 2, memoryMB: 1024, workerSlots: 16 },
  M: { cores: 4, memoryMB: 4096, workerSlots: 64 },
  L: { cores: 8, memoryMB: 16384, workerSlots: 256 },
};

export function hardware(size: Size, custom?: Partial<Hardware>): Hardware {
  const base = size === 'custom' ? SIZES.M : SIZES[size];
  return { size, ...base, ...custom };
}

export function defaultPolicy(over: Partial<CallPolicy> = {}): CallPolicy {
  return {
    timeoutMs: null,
    retry: { maxRetries: 0, backoff: 'none', baseMs: 50, maxMs: 2000, jitter: 'none', budgetPct: 0 },
    breaker: { enabled: false, errorThreshold: 0.5, windowMs: 5000, openMs: 5000, minRequests: 20 },
    ...over,
  };
}

export const KIND_LABEL: Record<NodeKind, string> = {
  client: 'Client',
  gateway: 'API Gateway',
  lb: 'Load Balancer',
  service: 'Service',
  cache: 'Cache',
  database: 'Database',
  queue: 'Queue',
};

export function makeNode(kind: NodeKind, id: string, x = 0, y = 0, label?: string): NodeCfg {
  const n: NodeCfg = { id, kind, label: label ?? KIND_LABEL[kind], x, y };
  switch (kind) {
    case 'client':
      n.client = {
        wave: { shape: 'steady', rps: 200, peakRps: 600, startMs: 20000, durationMs: 20000, points: [] },
        loop: 'open',
        users: 100,
        thinkMs: 100,
        mix: [{ name: 'GET /item', weight: 1, priority: 'high', payloadP50KB: 4, payloadP99KB: 64 }],
        keys: { count: 1000, zipfS: 1.1 },
        policy: defaultPolicy({ timeoutMs: 1000 }),
      };
      break;
    case 'gateway':
      n.gateway = { enabled: true, algo: 'token', ratePerSec: 1000, burst: 100, respBytes: 512 };
      break;
    case 'lb':
      n.lb = { algo: 'rr', healthCheckMs: 2000 };
      break;
    case 'service':
      n.hw = hardware('M');
      n.service = {
        cpuCostMs: 5,
        cpuModel: 'constant',
        cpuPerKB: 0.05,
        slowK: 8,
        maxQueue: 200,
        baseMemMB: 256,
        restartMs: 10000,
        bulkhead: 0,
      };
      break;
    case 'cache':
      n.cache = { capacity: 1000, policy: 'lru', ttlMs: 30000, ttlJitterPct: 0, coalesce: false, hitMs: 1 };
      break;
    case 'database':
      n.hw = hardware('M');
      n.database = { pool: 32, readMs: 10, maxQueue: 500, slowK: 4 };
      break;
    case 'queue':
      n.queue = { partitions: 3, capacity: 5000, consumerRate: 300 };
      break;
  }
  return n;
}

export function makeEdge(id: string, source: string, target: string, over: Partial<EdgeCfg> = {}): EdgeCfg {
  return {
    id,
    source,
    target,
    latencyMs: 1,
    latencyP99Ms: 5,
    bandwidthMBps: 1000,
    lossPct: 0,
    policy: defaultPolicy(),
    ...over,
  };
}

export function emptyScenario(name = 'Untitled'): Scenario {
  return { version: 1, name, seed: 'seed-1', tickMs: 10, durationMs: 120000, nodes: [], edges: [], chaos: [], scripts: [] };
}

/** Rough capacity in requests/second used for the "x / y req/s" label on canvas nodes. */
export function capacityRps(n: NodeCfg): number | null {
  if (n.kind === 'service' && n.hw && n.service) return (n.hw.cores * 1000) / Math.max(0.01, n.service.cpuCostMs);
  if (n.kind === 'database' && n.database) return (n.database.pool * 1000) / Math.max(0.01, n.database.readMs);
  if (n.kind === 'gateway' && n.gateway && n.gateway.enabled) return n.gateway.ratePerSec;
  if (n.kind === 'queue' && n.queue) return n.queue.consumerRate;
  return null;
}
