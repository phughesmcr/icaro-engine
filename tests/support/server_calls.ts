// What the wiring does for tests that run server code (src/wire/server.ts):
// the calls the VM and server modules make up into the host and the builtins.
// A test imports this with `await import` after its bootstrap imports, so that
// module order is kept.

const { wireServerCalls } = await import("../../src/wire/server.ts");

wireServerCalls();
