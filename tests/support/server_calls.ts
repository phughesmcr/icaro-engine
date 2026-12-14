// What the wiring does for tests that run server code (src/wire/server.ts):
// the calls the VM and server modules make up into the host and the builtins,
// and the sv and svs they read.
// A test imports this with `await import` after its bootstrap imports, so that
// module order is kept.

const { wireServerCalls } = await import("../../src/wire/server.ts");

wireServerCalls();

// wireServerPorts gives the net its sv and svs, with the rest of netPort
const { netPort } = await import("../../src/net/framing.ts");
const { sv, svs } = await import("../../src/host/server_defs.ts");
netPort.sv = sv;
netPort.svs = svs;
