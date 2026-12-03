// QuakeC's precache_model loads a brush model synchronously, so a lazily
// opened pak must have fetched it at load (pak.ts COM_PakEntryIsDeferred):
// Arcane Dimensions' maps/ad_brk/rock25.bsp on ad_tears. The model is a room
// from the base's builder (tools/base/room.js), big enough to pass 32k: the
// base's own maps are smaller.

// Bootstrap the renderer's existing circular module graph in its safe order.
import { qcvm } from "../src/core/progs_state.ts";
import { server_context } from "../src/core/server_context.ts";
import { com_args_state } from "../src/core/com_args_state.ts";
import { Room_Build, Room_Parse } from "../tools/base/room.js";
await import("../src/render/gl_rsurf.ts");
const {
  COM_AddPakSequence,
  COM_FindFile,
  COM_LAZY_PAK_SIZE,
  COM_SetLazyPakSize,
} = await import("../src/core/pak.ts");
const { PR_InitBuiltins } = await import("../src/core/server/pr_cmds.ts");
const { OFS_PARM0 } = await import("../src/core/pr_comp.ts");
const progs = await import("../src/core/progs.ts");
const { sv, ss_loading } = await import("../src/core/server/server.ts");

const PF_PRECACHE_MODEL = 20;
const PAK_URL = "http://pak.test/precache/pak0.pak";
const SUB_MODEL = "maps/lazy_brk/rock.bsp";
const WORLD = "maps/lazyworld.bsp";

function assert(cond, message) {
  if (!cond) {
    throw new Error(message);
  }
}

// A pack of entries [ name, Uint8Array ]: header, bodies, then the directory
function makePak(entries) {
  let dirofs = 12;
  for (const [, body] of entries) dirofs += body.length;
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("PACK"), 0);
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let pos = 12;
  entries.forEach(([name, body], i) => {
    bytes.set(body, pos);
    const e = dirofs + i * 64;
    bytes.set(new TextEncoder().encode(name), e);
    view.setInt32(e + 56, pos, true);
    view.setInt32(e + 60, body.length, true);
    pos += body.length;
  });
  return bytes;
}

// A server that honours Range requests for PAK_URL and has nothing else
function stubFetch(pak) {
  return (url, init) => {
    if (url !== PAK_URL) {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    const m = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
    const start = parseInt(m[1], 10);
    const end = Math.min(parseInt(m[2], 10), pak.length - 1);
    return Promise.resolve(
      new Response(pak.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${pak.length}` },
      }),
    );
  };
}

// Calls the precache_model builtin on name, as a spawn function does
function precacheModel(name) {
  const old = {
    builtins: qcvm.pr_builtins,
    numbuiltins: qcvm.pr_numbuiltins,
    globalsFloat: qcvm.pr_globals_float,
    globalsInt: qcvm.pr_globals_int,
    strings: qcvm.pr_strings_data,
    sv: server_context.sv,
    state: sv.state,
    precache: sv.model_precache,
    models: sv.models,
  };
  try {
    const globals = new ArrayBuffer(64 * 4);
    qcvm.pr_globals_float = new Float32Array(globals);
    qcvm.pr_globals_int = new Int32Array(globals);
    progs.PR_SetStringsData(new TextEncoder().encode("\0" + name + "\0"));
    PR_InitBuiltins();
    server_context.sv = sv;
    sv.state = ss_loading;
    sv.model_precache = [""];
    sv.models = [null];
    qcvm.pr_globals_int[OFS_PARM0] = 1;
    qcvm.pr_builtins[PF_PRECACHE_MODEL]();
    return sv.models[1];
  } finally {
    qcvm.pr_builtins = old.builtins;
    qcvm.pr_numbuiltins = old.numbuiltins;
    qcvm.pr_globals_float = old.globalsFloat;
    qcvm.pr_globals_int = old.globalsInt;
    progs.PR_SetStringsData(old.strings);
    server_context.sv = old.sv;
    sv.state = old.state;
    sv.model_precache = old.precache;
    sv.models = old.models;
  }
}

Deno.test("precache_model loads a brush model over 32k in a subdirectory of maps/ from a pak read with Range requests", async () => {
  // a brush model over the 32k limit
  const brush = Room_Build(Room_Parse("rock", {
    title: "rock",
    size: [1536, 1536, 256],
    light: [64, 176],
    start: { origin: [96, 96, 24], angle: 0 },
  }));
  assert(brush.length > 32 * 1024, "brush model over 32k: " + brush.length);

  const pak = makePak([
    [SUB_MODEL, brush],
    [WORLD, new Uint8Array(40000)],
  ]);
  const wasModified = com_args_state.com_modified;
  const realFetch = globalThis.fetch;
  COM_SetLazyPakSize(0);
  globalThis.fetch = stubFetch(pak);
  try {
    assert(await COM_AddPakSequence(PAK_URL) === 1, "pak added");
    assert(COM_FindFile(WORLD) === null, "the world map stays unfetched");

    const mod = precacheModel(SUB_MODEL);
    assert(mod !== null && mod.name === SUB_MODEL, "model loaded");
    assert(mod.numsurfaces > 0, "brush model has surfaces");
  } finally {
    COM_SetLazyPakSize(COM_LAZY_PAK_SIZE);
    globalThis.fetch = realFetch;
    com_args_state.com_modified = wasModified; // test paks are not the original pak0
  }
});
