// The seam between the simulation (jobs.ts and index.ts) and what each node kind does with a request.
//
// The rest of sim/ owns time, events, calls, retries, chaos, scripts and telemetry. A node kind module owns
// what happens once a request reaches a node of that kind: queueing, capacity, service time, where
// to forward it, and what to give back when the request leaves. Kinds never touch each other.

import type { RngState } from '../../prng';
import type { EdgeRt, Job, NodeRt, Req } from '../state';
import type { EdgeCfg, Hop, NodeCfg } from '../../types';

/** What a node kind may ask of the simulation. Everything else stays in the rest of sim/. */
export interface NodeContext {
  /** Current virtual time in ms. */
  readonly now: number;
  readonly tickMs: number;
  job(id: number): Job | undefined;
  /** The request a job serves; undefined once the client has finished with it. */
  request(job: Job): Req | undefined;
  nodeConfig(id: string): NodeCfg;
  nodeRuntime(id: string): NodeRt;
  edgeRuntime(id: string): EdgeRt;
  /** Outgoing edges of a node, in scenario order. */
  outEdges(nodeId: string): EdgeCfg[];
  /** Next number in [0, 1) from the node's own random stream. */
  random(nodeId: string): number;
  /** The node's random stream, for the samplers in prng.ts. */
  randomStream(nodeId: string): RngState;
  /** Schedule an event (kinds listed in handleEvent, sim/index.ts). */
  schedule(t: number, kind: string, a?: number, b?: number, s?: string): void;
  /** Add a hop to the request's timeline in the request log. */
  trace(req: Req | undefined, nodeId: string, ev: Hop['ev'], info?: string): void;
  /** Answer the job's caller with a status; the job leaves the node. */
  respond(jobId: number, status: number): void;
  /** Answer with an error status and count a rejection. */
  reject(job: Job, status: number, why: string): void;
  /** Call the next node over `edge` on behalf of the job. */
  forward(job: Job, edge: EdgeCfg): void;
  /** Send a new internal message over `edge` that nobody waits for (queue consumers). */
  sendMessage(fromNodeId: string, edge: EdgeCfg): void;
  crash(nodeId: string, autoRestart: boolean): void;
}

/** What one node kind does. Every hook gets the node's config, its runtime and the context. */
export interface NodeBehavior {
  /** A request reached a running node of this kind: process, queue, forward or reject it. */
  arrive(job: Job, node: NodeCfg, rt: NodeRt, sim: NodeContext): void;
  /** A call this node made for the job has finished. Without this hook the status is passed back as is. */
  downstreamDone?(job: Job, status: number, node: NodeCfg, rt: NodeRt, sim: NodeContext): void;
  /** The job is leaving the node (answered, rejected or crashed): give back what it held and admit waiting work. */
  release?(job: Job, node: NodeCfg, rt: NodeRt, sim: NodeContext): void;
  /** The node crashed: drop everything this kind keeps in the runtime. */
  clearOnCrash?(rt: NodeRt): void;
  /** Once per tick, after that tick's events. */
  everyTick?(node: NodeCfg, rt: NodeRt, sim: NodeContext): void;
}
