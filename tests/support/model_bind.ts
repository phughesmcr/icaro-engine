// What the wiring does for tests that load models (src/wire/server.ts): the
// model cache's file reader and decoders. A test imports this with
// `await import` after its bootstrap imports, so that module order is kept.

const { defaultModelCache } = await import("../../src/sim/model/known.ts");
const { modLoaders } = await import("../../src/sim/model/load.ts");

defaultModelCache.setLoaders(modLoaders);
