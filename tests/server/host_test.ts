import { assertEqual } from "../support/assert.ts";

await import("../support/server_calls.ts");

const { svShutdownServer } = await import("../../src/server/host.ts");
const { sv, svs } = await import("../../src/server/state.ts");

Deno.test("Host_ShutdownServer disconnects the host's own client, with the server already inactive", () => {
  const saved = [sv.active, svs.maxclients, svs.clients] as const;
  const activeAtCall: boolean[] = [];
  const log = console.log;
  console.log = () => {};
  try {
    sv.active = true;
    svs.maxclients = 0;
    svs.clients = [];
    svShutdownServer(false, true, () => activeAtCall.push(sv.active));
    assertEqual(activeAtCall.join(), "false", "one call, after sv.active");
  } finally {
    console.log = log;
    [sv.active, svs.maxclients, svs.clients] = saved;
  }
});
