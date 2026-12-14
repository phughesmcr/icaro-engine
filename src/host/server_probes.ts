// Origin: Icaro
// Probes: named functions in the server's realm that a harness runs by
// message, since server state can't be read across the Worker's boundary. A
// Worker entry registers them (apps/headless/agent/server_worker_entry.ts).

/** Takes and returns plain data (structured-cloneable), or a promise of it */
export type ServerProbe = (args: unknown) => unknown;

const probes = new Map<string, ServerProbe>();

export function serverProbeRegister(name: string, probe: ServerProbe): void {
  probes.set(name, probe);
}

/** Runs the probe `name`; throws for one no entry registered */
export function serverProbeRun(name: string, args: unknown): unknown {
  const probe = probes.get(name);
  if (probe === undefined) throw new Error("no server probe " + name);
  return probe(args);
}
