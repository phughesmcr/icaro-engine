// Origin: Icaro
// What the client asks of the host that runs it. client/ may not import
// server/host_frame.ts, so src/wire/client_calls.ts fills this record.

/** @see WinQuake/host.c Host_Error, Host_EndGame, Host_ClearMemory, Host_ShutdownServer */
export interface ClientHostCalls {
  hostError(error: string, ...args: unknown[]): never;
  hostEndGame(format: string, ...args: unknown[]): never;
  hostClearMemory(): void;
  hostShutdownServer(crash: boolean): void;
  /** sv.active: a server runs in this thread, not in a Worker or elsewhere */
  serverInThread(): boolean;
}

function unwired(name: string): never {
  throw new Error(`${name}: the client's host calls are not wired`);
}

export const clientHostCalls: ClientHostCalls = {
  hostError: () => unwired("hostError"),
  hostEndGame: () => unwired("hostEndGame"),
  hostClearMemory: () => unwired("hostClearMemory"),
  hostShutdownServer: () => unwired("hostShutdownServer"),
  serverInThread: () => unwired("serverInThread"),
};

/** Fills clientHostCalls; the wiring calls it (src/wire/client_calls.ts). */
export function clientHostCallsInstall(calls: ClientHostCalls): void {
  Object.assign(clientHostCalls, calls);
}
