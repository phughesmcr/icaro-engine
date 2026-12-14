// host_commands.ts, with the engine client's connection and demo calls bound,
// for the command tests that run against a client.
// @ts-nocheck: converted from JavaScript, not typed yet

import "./host_commands.ts";

await import("../../src/server/physics.ts");
const demo = await import("../../src/client/net/demo.ts");
const { TC_InitClMain } = await import("./client_bind.ts");
await TC_InitClMain();
const { TC_BindClientHost } = await import("./client_host_bind.ts");
const cl_main = await import("../../src/client/connection.ts");
TC_BindClientHost({
  clDisconnect: cl_main.clDisconnect,
  clEstablishConnection: cl_main.clEstablishConnection,
  clNextDemo: cl_main.clNextDemo,
  clStopPlayback: demo.clStopPlayback,
});
