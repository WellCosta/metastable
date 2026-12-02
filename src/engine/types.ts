// Scenario (configuration) types. Everything here is plain JSON so scenarios
// can be shared as links, exported as YAML and diffed between runs.

export type NodeKind = 'client' | 'gateway' | 'lb' | 'service' | 'cache' | 'database' | 'queue';

export type Size = 'S' | 'M' | 'L' | 'custom';

export interface RetryPolicy {
  maxRetries: number;
  backoff: 'none' | 'exponential';
  baseMs: number;
  maxMs: number;
  jitter: 'none' | 'full';
  budgetPct: number; // retries allowed as % of new requests (0 = unlimited)
}

export interface BreakerPolicy {
  enabled: boolean;
  errorThreshold: number; // 0..1
  windowMs: number;
  openMs: number;
  minRequests: number;
}

export interface CallPolicy {
  timeoutMs: number | null; // null = wait forever
  retry: RetryPolicy;
  breaker: BreakerPolicy;
}

export interface Hardware {
  size: Size;
  cores: number;
  memoryMB: number;
  workerSlots: number;
}

export interface Wave {
  shape: 'steady' | 'ramp' | 'step' | 'spike' | 'daily' | 'custom';
  rps: number; // base rate
  peakRps: number; // used by ramp/step/spike/daily
  startMs: number; // when the change starts
  durationMs: number; // spike length / ramp length / daily period
  points: Array<[number, number]>; // custom curve: [timeMs, rps]
}

export interface RequestType {
  name: string;
  weight: number;
  priority: 'high' | 'low';
  payloadP50KB: number;
  payloadP99KB: number;
}

export interface ClientCfg {
  wave: Wave;
  loop: 'open' | 'closed';
  users: number; // closed loop
  thinkMs: number; // closed loop
  mix: RequestType[];
  keys: { count: number; zipfS: number };
  policy: CallPolicy;
}

export interface ServiceCfg {
  cpuCostMs: number;
  cpuModel: 'constant' | 'linear' | 'quadratic';
  cpuPerKB: number; // extra ms per KB (linear) or per KB^2 (quadratic)
  slowK: number; // non-linear slowdown factor above 80% utilisation
  maxQueue: number;
  baseMemMB: number;
  restartMs: number;
  bulkhead: number; // max slots for low-priority requests (0 = off)
}

export interface DatabaseCfg {
  pool: number;
  readMs: number;
  maxQueue: number;
  slowK: number;
}

export interface CacheCfg {
  capacity: number;
  policy: 'lru' | 'lfu';
  ttlMs: number;
  ttlJitterPct: number;
  coalesce: boolean;
  hitMs: number;
}

export interface GatewayCfg {
  enabled: boolean;
  algo: 'token' | 'leaky';
  ratePerSec: number;
  burst: number;
  respBytes: number;
}

export interface LbCfg {
  algo: 'rr' | 'least' | 'p2c';
  healthCheckMs: number;
}

export interface QueueCfg {
  partitions: number;
  capacity: number;
  consumerRate: number; // messages per second across all partitions
}

export interface NodeCfg {
  id: string;
  kind: NodeKind;
  label: string;
  x: number;
  y: number;
  hw?: Hardware;
  client?: ClientCfg;
  service?: ServiceCfg;
  database?: DatabaseCfg;
  cache?: CacheCfg;
  gateway?: GatewayCfg;
  lb?: LbCfg;
  queue?: QueueCfg;
}

export interface EdgeCfg {
  id: string;
  source: string;
  target: string;
  latencyMs: number; // p50 one-way
  latencyP99Ms: number;
  bandwidthMBps: number;
  lossPct: number;
  policy: CallPolicy; // used by the caller (ignored for client edges: the client policy applies)
}

export type ChaosType = 'kill' | 'restart' | 'slow' | 'spike' | 'leak' | 'drop';

export interface ChaosAction {
  atMs: number;
  type: ChaosType;
  target: string; // node id, edge id (drop) or '*' (spike)
  value: number; // slow factor, spike multiplier, leak KB/req, drop %
  fraction?: number; // slow: share of requests affected (default 1)
  durationMs?: number; // 0/undefined = until changed
}

export interface ScriptCfg {
  id: string;
  name: string;
  nodeId: string | null; // node whose requests trigger onRequest (null = none)
  code: string;
}

export interface Scenario {
  version: 1;
  name: string;
  seed: string;
  tickMs: number;
  durationMs: number;
  nodes: NodeCfg[];
  edges: EdgeCfg[];
  chaos: ChaosAction[];
  scripts: ScriptCfg[];
}

// Live chaos actions fired during a run are recorded as input at a tick.
export interface InputEvent {
  tick: number;
  action: ChaosAction;
}

// ---- Telemetry ----

export interface NodeBucket {
  arrivals: number; // requests that reached the node in this bucket
  cpu: number; // 0..1
  memMB: number;
  slots: number; // worker slots / connections in use (end of bucket)
  queue: number; // waiting requests (end of bucket)
  maxQueue: number; // peak queue in the bucket
  hits: number;
  misses: number;
  status: NodeStatus;
  crashed: number; // crashes in this bucket
  rejected: number; // 429/503 produced by this node
}

export type NodeStatus = 'healthy' | 'degraded' | 'overloaded' | 'crashed';

export interface Bucket {
  index: number;
  tMs: number; // bucket start
  sent: number; // first attempts by clients
  attempts: number; // all attempts by clients (incl. retries)
  retries: number;
  done: number; // client requests finished
  s2xx: number;
  s429: number;
  s4xx: number;
  s5xx: number; // 500/502/503
  s504: number;
  p50: number;
  p95: number;
  p99: number;
  nodes: Record<string, NodeBucket>;
  edges: Record<string, number>; // calls per bucket on each edge
  custom: Record<string, number>;
}

export interface Hop {
  node: string;
  ev: 'arrive' | 'queue' | 'cpu' | 'call' | 'response' | 'reject' | 'timeout' | 'retry' | 'drop' | 'hit' | 'miss';
  t: number;
  info?: string;
}

export interface LogEntry {
  id: number;
  client: string;
  type: string;
  priority: string;
  startMs: number;
  endMs: number;
  status: number;
  latencyMs: number;
  retries: number;
  payloadKB: number;
  path: string[];
  hops: Hop[];
}
