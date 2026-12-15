// Origin: Icaro
// How the harness reaches the server, which runs in a Worker: by step and
// probes (server_worker_entry.ts). Readers stay synchronous: they read the
// records of the last agentTruthRefresh. Without a linked Worker (a client of a
// remote server) there is no truth to read.

import { localServer } from "../../../src/host/local_server.ts";
import type { AgentServerEdict, AgentUseTrace } from "./server_truth.ts";

export type { AgentServerEdict };

/** The server Worker's handle (host/server_worker_link.ts ServerWorker) */
export interface AgentServerWorker {
  step(frametime: number): Promise<void>;
  probe(name: string, args?: unknown): Promise<unknown>;
}

let worker: AgentServerWorker | null = null;
let records: (AgentServerEdict | null)[] = [];

/** The Worker the harness's server runs in, or null without one */
export function agentServerLink(link: AgentServerWorker | null): void {
  worker = link;
  records = [];
}

export function agentServerWorker(): AgentServerWorker | null {
  return worker;
}

/** Whether this game runs its own server, so server truth can be read */
export function agentServerActive(): boolean {
  return worker !== null && localServer().active;
}

/** Reads the server's edicts again */
export async function agentTruthRefresh(): Promise<void> {
  if (worker === null) return;
  records = agentServerActive() ?
    await worker.probe("edicts") as (AgentServerEdict | null)[] :
    [];
}

/** The server's edict for a client entity, when this game runs a local server */
export function agentEdict(num: number): AgentServerEdict | null {
  return records[num] ?? null;
}

/** The number of edicts agentEdict may answer for */
export function agentEdictCount(): number {
  return records.length;
}

export async function agentUseTrace(
  eye: Float32Array,
  at: Float32Array,
): Promise<AgentUseTrace> {
  if (worker === null) throw new Error("useTrace: no local server");
  return await worker.probe("useTrace", [eye, at]) as AgentUseTrace;
}
