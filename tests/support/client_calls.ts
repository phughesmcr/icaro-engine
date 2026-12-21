// What the wiring does for tests that run client code (src/wire/client_calls.ts):
// the calls client/ makes up into the host, the world queries' VM and ui/.
// A test imports this with `await import` after its bootstrap imports, so that
// module order is kept.

const { wireClientCalls } = await import("../../src/wire/client_calls.ts");

wireClientCalls();

// The Quake profile's handlers, as src/wire/client_setup.ts installs a game's
const { gameClientState } = await import("../../src/host/game_client.ts");
const { clParseSvcClientdataIcaro } = await import(
  "../../src/client/net/parse/svc.ts"
);
const { svc_clientdata } = await import(
  "../../src/net/protocol/protocol_defs.ts"
);
gameClientState.svcs = [[svc_clientdata, clParseSvcClientdataIcaro]];
