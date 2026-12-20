// Origin: Icaro
// What the client asks of the host that runs it: Host_Error and the other
// calls that shut a game down, which src/wire/client_calls.ts fills from
// host/abort.ts and host/startup.ts. client/ may import host/'s ports
// (client_port.ts, game_client.ts and the like) but not server/
// (tools/layer_graph.js).

/** @see WinQuake/host.c Host_Error, Host_EndGame, Host_ClearMemory, Host_ShutdownServer */
export interface ClientHostCalls {
  hostError(error: string, ...args: unknown[]): never;
  hostEndGame(format: string, ...args: unknown[]): never;
  hostClearMemory(): void;
  hostShutdownServer(crash: boolean): void;
}

function unwired(name: string): never {
  throw new Error(`${name}: the client's host calls are not wired`);
}

export const clientHostCalls: ClientHostCalls = {
  hostError: () => unwired("hostError"),
  hostEndGame: () => unwired("hostEndGame"),
  hostClearMemory: () => unwired("hostClearMemory"),
  hostShutdownServer: () => unwired("hostShutdownServer"),
};

/** Fills clientHostCalls; the wiring calls it (src/wire/client_calls.ts). */
export function clientHostCallsInstall(calls: ClientHostCalls): void {
  Object.assign(clientHostCalls, calls);
}
