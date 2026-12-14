// Origin: Icaro
// How the harness reaches the server: on this thread, or in a Worker by step
// and probes (server_worker_entry.ts). Readers stay synchronous: with a Worker
// they read the records of the last agentTruthRefresh.

import { localServer } from "../../../src/host/local_server.ts";
import {
  type AgentServerEdict,
  agentServerEdict,
  agentServerUseTrace,
  type AgentUseTrace,
} from "./server_truth.ts";
import { sv } from "../../../src/server/state.ts";

export type { AgentServerEdict };

/** The server Worker's handle (host/server_worker_link.ts ServerWorker) */
export interface AgentServerWorker {
  step(frametime: number): Promise<void>;
  probe(name: string, args?: unknown): Promise<unknown>;
}

let worker: AgentServerWorker | null = null;
let records: (AgentServerEdict | null)[] = [];

/** The Worker the harness's server runs in, or null for this thread */
export function agentServerLink(link: AgentServerWorker | null): void {
  worker = link;
  records = [];
}

export function agentServerWorker(): AgentServerWorker | null {
  return worker;
}

/** Whether this game runs its own server, so server truth can be read */
export function agentServerActive(): boolean {
  // a Worker no one linked has no truth to give (icaro without ?agent)
  return worker === null ? sv.active === true : localServer().active;
}

/** With a Worker, reads the server's edicts again */
export async function agentTruthRefresh(): Promise<void> {
  if (worker === null) return;
  records = agentServerActive() ?
    await worker.probe("edicts") as (AgentServerEdict | null)[] :
    [];
}

/** The server's edict for a client entity, when this game runs a local server */
export function agentEdict(num: number): AgentServerEdict | null {
  if (worker === null) return agentServerEdict(num);
  return records[num] ?? null;
}

/** The number of edicts agentEdict may answer for */
export function agentEdictCount(): number {
  if (worker === null) return sv.active === true ? sv.numEdicts : 0;
  return records.length;
}

export async function agentUseTrace(
  eye: Float32Array,
  at: Float32Array,
): Promise<AgentUseTrace> {
  if (worker === null) return agentServerUseTrace(eye, at);
  return await worker.probe("useTrace", [eye, at]) as AgentUseTrace;
}
