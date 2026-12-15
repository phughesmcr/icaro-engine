// What the wiring does for tests that run client code (src/wire/client_calls.ts):
// the calls client/ makes up into the host, the world queries' VM and ui/.
// A test imports this with `await import` after its bootstrap imports, so that
// module order is kept.

const { wireClientCalls } = await import("../../src/wire/client_calls.ts");

wireClientCalls();
