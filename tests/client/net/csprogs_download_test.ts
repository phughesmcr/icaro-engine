// csprogs_download.ts: getting the server's csprogs.dat (PR 21): the request, the
// checks on what comes back, the cache and the cvar that turns it off.

import { assert, assertEqual, assertExists } from "../../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const {
  cl_download_csprogs,
  csdlChunk,
  csdlForget,
  csdlFrame,
  csdlPhase,
  csdlStart,
} = await import("../../../src/client/net/csprogs_download.ts");
const { clIcaro } = await import("../../../src/client/net/parse/state.ts");
const { cls } = await import("../../../src/client/session.ts");
const { ca_connected, ca_disconnected, SIGNONS } = await import(
  "../../../src/host/client_port.ts"
);
const { hostTiming } = await import("../../../src/sim/frame_clock.ts");
const { msgState } = await import("../../../src/net/msg_read.ts");
const { comBlockChecksum } = await import(
  "../../../src/util/mdfour.ts"
);
const { SizeBuf, szAlloc } = await import("../../../src/net/sizebuf.ts");
const { cvarRegisterVariable, cvarSet } = await import(
  "../../../src/console/cvar.ts"
);
cvarRegisterVariable(cl_download_csprogs); // clInit does it
const { csprogsCachePort, csprogsCacheInstall } = await import(
  "../../../src/platform/ports/csprogs_cache_port.ts"
);
const {
  CSPROGS_MAX_BYTES,
  CSPROGS_REFUSED,
  clc_icaro_ext,
  ICARO_EXT_CSDOWNLOAD,
} = await import("../../../src/net/protocol/protocol_defs.ts");

/** A program of n bytes that is not all one value */
function program(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return bytes;
}

/** What was asked of the cache port */
interface CountedCache {
  gets: number;
  puts: { hash: number; size: number; data: Uint8Array }[];
}

/**
 * Runs fn with the hello naming `bytes`, the client connected and signed on,
 * and a cache port that counts, which fn gets.
 * Everything it touches is put back.
 */
async function withServer(
  bytes: Uint8Array,
  fn: (cache: CountedCache) => void | Promise<void>,
  cached: Uint8Array | null = null,
) {
  const saved = {
    hash: clIcaro.csprogsHash,
    size: clIcaro.csprogsSize,
    state: cls.state,
    signon: cls.signon,
    demo: cls.demoplayback,
    realtime: hostTiming.realtime,
    cvar: cl_download_csprogs.string,
    get: csprogsCachePort.get,
    put: csprogsCachePort.put,
    message: msgState.netMessage,
    read: msgState.msgReadCount,
    buf: {
      data: cls.message.data,
      maxsize: cls.message.maxsize,
      cursize: cls.message.cursize,
    },
  };
  const cache: CountedCache = { gets: 0, puts: [] };
  csprogsCacheInstall({
    ...csprogsCachePort,
    get: () => {
      cache.gets++;
      return Promise.resolve(cached);
    },
    put: (hash, size, data) => {
      cache.puts.push({ hash, size, data });
      return Promise.resolve();
    },
  });
  csdlForget();
  clIcaro.csprogsHash = comBlockChecksum(bytes) >>> 0;
  clIcaro.csprogsSize = bytes.length;
  cls.state = ca_connected;
  cls.signon = SIGNONS;
  cls.demoplayback = false;
  szAlloc(cls.message, 256);
  cvarSet("cl_download_csprogs", "1");
  try {
    await fn(cache);
  } finally {
    csdlForget();
    clIcaro.csprogsHash = saved.hash;
    clIcaro.csprogsSize = saved.size;
    cls.state = saved.state;
    cls.signon = saved.signon;
    cls.demoplayback = saved.demo;
    hostTiming.realtime = saved.realtime;
    Object.assign(cls.message, saved.buf);
    cvarSet("cl_download_csprogs", saved.cvar);
    csprogsCacheInstall({
      ...csprogsCachePort,
      get: saved.get,
      put: saved.put,
    });
    msgState.netMessage = saved.message;
    msgState.msgReadCount = saved.read;
  }
}

/** What the loader is given, and whether it takes it */
function loader(take = true) {
  const calls: Uint8Array[] = [];
  const load = (data: Uint8Array): boolean => {
    calls.push(data);
    return take;
  };
  return Object.assign(load, { calls });
}

/** Reads one ICARO_EXT_CSPROGS payload: [long offset] and the bytes */
function chunk(offset: number, data: Uint8Array): number {
  const bytes = new Uint8Array(4 + data.length);
  new DataView(bytes.buffer).setUint32(0, offset, true);
  bytes.set(data, 4);
  const message = new SizeBuf();
  message.data = bytes;
  message.maxsize = message.cursize = bytes.length;
  msgState.netMessage = message;
  msgState.msgReadCount = 0;
  csdlChunk(bytes.length);
  return msgState.msgReadCount;
}

/** The request csdlFrame wrote, or null */
function request() {
  const m = cls.message;
  if (m.cursize === 0) return null;
  const view = new DataView(m.data.buffer, m.data.byteOffset, m.cursize);
  return {
    length: m.cursize,
    cmd: view.getUint8(0),
    id: view.getUint16(1, true),
    payload: view.getUint16(3, true),
    hash: view.getUint32(5, true),
    size: view.getUint32(9, true),
  };
}

/** Lets a cache read that has resolved run its continuation */
const settle = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

Deno.test("csdownload: a program the cache lacks is asked for with its identity and nothing else", async () => {
  const bytes = program(10000);
  await withServer(bytes, async () => {
    const load = loader();
    csdlStart();
    await settle();
    assertEqual(csdlPhase(), "wait", "cache missed");
    csdlFrame(load);
    const req = request();
    assertExists(req, "a request");
    assertEqual(req.length, 13, "the request's length");
    assertEqual(req.cmd, clc_icaro_ext, "an escape");
    assertEqual(req.id, ICARO_EXT_CSDOWNLOAD, "the download id");
    assertEqual(req.payload, 8, "a hash and a size, no name");
    assertEqual(req.hash, comBlockChecksum(bytes) >>> 0, "hash");
    assertEqual(req.size, bytes.length, "size");
    assertEqual(csdlPhase(), "receiving", "waiting for bytes");
    assertEqual(load.calls.length, 0, "nothing to load yet");
  });
});

Deno.test("csdownload: nothing is asked for before the signon is done", async () => {
  await withServer(program(100), async () => {
    cls.signon = SIGNONS - 1;
    csdlStart();
    await settle();
    csdlFrame(loader());
    assert(request() === null, "asked before spawning");
    assertEqual(csdlPhase(), "wait", "still waiting");
    cls.signon = SIGNONS;
    csdlFrame(loader());
    assertEqual(csdlPhase(), "receiving", "asked once it is");
  });
});

Deno.test("csdownload: chunks in order that match the hello are cached and loaded", async () => {
  const bytes = program(10000);
  await withServer(bytes, async (cache) => {
    const load = loader();
    csdlStart();
    await settle();
    csdlFrame(load);
    assertEqual(chunk(0, bytes.subarray(0, 4096)), 4 + 4096, "bytes read");
    assertEqual(csdlPhase(), "receiving", "part of it");
    chunk(4096, bytes.subarray(4096, 8192));
    assertEqual(load.calls.length, 0, "not before the end");
    chunk(8192, bytes.subarray(8192));
    assertEqual(csdlPhase(), "ready", "all of it");
    assertEqual(cache.puts.length, 1, "kept");
    assertEqual(cache.puts[0].hash, clIcaro.csprogsHash, "by its hash");
    assertEqual(cache.puts[0].size, bytes.length, "and size");
    csdlFrame(load);
    assertEqual(load.calls.length, 1, "handed over");
    assertEqual(load.calls[0].join(), bytes.join(), "the same bytes");
    assertEqual(csdlPhase(), "done", "once");
    csdlFrame(load);
    assertEqual(load.calls.length, 1, "never twice");
  });
});

Deno.test("csdownload: a loader that can't take it yet is offered it again", async () => {
  const bytes = program(100);
  await withServer(bytes, async () => {
    csdlStart();
    await settle();
    csdlFrame(loader());
    chunk(0, bytes);
    const busy = loader(false);
    csdlFrame(busy);
    csdlFrame(busy);
    assertEqual(busy.calls.length, 2, "offered each frame");
    assertEqual(csdlPhase(), "ready", "not given up");
    csdlFrame(loader());
    assertEqual(csdlPhase(), "done", "taken");
  });
});

Deno.test("csdownload: bytes that don't hash to the hello are dropped", async () => {
  const bytes = program(5000);
  await withServer(bytes, async (cache) => {
    const load = loader();
    csdlStart();
    await settle();
    csdlFrame(load);
    const bad = bytes.slice();
    bad[2500] ^= 1;
    chunk(0, bad);
    assertEqual(csdlPhase(), "idle", "refused");
    csdlFrame(load);
    assertEqual(load.calls.length, 0, "never loaded");
    assertEqual(cache.puts.length, 0, "never kept");
  });
});

Deno.test("csdownload: out of order, too many and refused answers give it up", async () => {
  const bytes = program(5000);
  const cases: [name: string, answer: () => void][] = [
    ["a chunk that skips ahead", () => chunk(100, bytes.subarray(100))],
    ["a first chunk past the end", () => chunk(0, new Uint8Array(5001))],
    ["a refusal", () => chunk(CSPROGS_REFUSED, new Uint8Array(0))],
  ];
  for (const [name, answer] of cases) {
    await withServer(bytes, async (cache) => {
      const load = loader();
      csdlStart();
      await settle();
      csdlFrame(load);
      answer();
      assertEqual(csdlPhase(), "idle", name);
      csdlFrame(load);
      assertEqual(load.calls.length, 0, name + ": loaded");
      assertEqual(cache.puts.length, 0, name + ": kept");
    });
  }
});

Deno.test("csdownload: a chunk nobody asked for is left for the escape's skip", async () => {
  const bytes = program(100);
  await withServer(bytes, () => {
    // no start: idle
    assertEqual(chunk(0, bytes), 0, "bytes read with no download");
    assertEqual(csdlPhase(), "idle", "still nothing");
  });
});

Deno.test("csdownload: a server that stays silent is given up on", async () => {
  await withServer(program(100), async () => {
    csdlStart();
    await settle();
    csdlFrame(loader());
    assertEqual(csdlPhase(), "receiving", "asked");
    hostTiming.realtime += 5;
    csdlFrame(loader());
    assertEqual(csdlPhase(), "receiving", "patient at first");
    hostTiming.realtime += 11;
    csdlFrame(loader());
    assertEqual(csdlPhase(), "idle", "then not");
  });
});

Deno.test("csdownload: a cached program that matches loads without asking", async () => {
  const bytes = program(3000);
  await withServer(bytes, async (cache) => {
    const load = loader();
    csdlStart();
    await settle();
    assertEqual(cache.gets, 1, "the cache was read");
    assertEqual(csdlPhase(), "ready", "found");
    csdlFrame(load);
    assertEqual(load.calls.length, 1, "loaded");
    assert(request() === null, "nothing sent to the server");
    assertEqual(cache.puts.length, 0, "not written back");
  }, program(3000));
});

Deno.test("csdownload: a cached program that doesn't match the hello is not trusted", async () => {
  const bytes = program(3000);
  const wrong = bytes.slice();
  wrong[1] ^= 0x80;
  await withServer(bytes, async () => {
    csdlStart();
    await settle();
    assertEqual(csdlPhase(), "wait", "a bad entry is a miss");
    csdlFrame(loader());
    assert(request() !== null, "asked the server");
  }, wrong);
});

Deno.test("csdownload: a program already fetched this session isn't read from the cache again", async () => {
  const bytes = program(2000);
  await withServer(bytes, async (cache) => {
    csdlStart();
    await settle();
    csdlFrame(loader());
    chunk(0, bytes);
    csdlFrame(loader());
    assertEqual(cache.gets, 1, "one read so far");
    // the next level has the same program in its hello
    csdlStart();
    assertEqual(csdlPhase(), "ready", "known");
    assertEqual(cache.gets, 1, "no more reads");
    const load = loader();
    csdlFrame(load);
    assertEqual(load.calls.length, 1, "loaded");
  });
});

Deno.test("csdownload: a program too big, a demo and cl_download_csprogs 0 start nothing", async () => {
  const bytes = program(100);
  await withServer(bytes, (cache) => {
    clIcaro.csprogsSize = CSPROGS_MAX_BYTES + 1;
    csdlStart();
    assertEqual(csdlPhase(), "idle", "past the limit");

    clIcaro.csprogsSize = 0;
    csdlStart();
    assertEqual(csdlPhase(), "idle", "a server with none");

    clIcaro.csprogsSize = bytes.length;
    cls.demoplayback = true;
    csdlStart();
    assertEqual(csdlPhase(), "idle", "a demo has no server to ask");

    cls.demoplayback = false;
    cvarSet("cl_download_csprogs", "0");
    csdlStart();
    assertEqual(csdlPhase(), "idle", "turned off");
    assertEqual(cache.gets, 0, "no cache read");

    cvarSet("cl_download_csprogs", "1");
    csdlStart();
    assertEqual(csdlPhase(), "cache", "and on again");
  });
});

Deno.test("csdownload: a disconnect between the request and the answer leaves nothing", async () => {
  const bytes = program(100);
  await withServer(bytes, async () => {
    const { csdlReset } = await import(
      "../../../src/client/net/csprogs_download.ts"
    );
    csdlStart();
    await settle();
    csdlFrame(loader());
    csdlReset();
    cls.state = ca_disconnected;
    chunk(0, bytes);
    assertEqual(csdlPhase(), "idle", "the late bytes are ignored");
  });
});

Deno.test("csdownload: a cache read that finishes after a reset is dropped", async () => {
  const bytes = program(100);
  await withServer(bytes, async () => {
    const { csdlReset } = await import(
      "../../../src/client/net/csprogs_download.ts"
    );
    csdlStart();
    csdlReset(); // before the read answers
    await settle();
    assertEqual(csdlPhase(), "idle", "it did not revive the download");
  }, program(100));
});

Deno.test("csdownload: cl_download_csprogs is a plain user setting", () => {
  assertEqual(cl_download_csprogs.string.length > 0, true, "has a value");
  assertEqual(cl_download_csprogs.archive, true, "saved");
  assertEqual(cl_download_csprogs.flags, 0, "no URL or server trust");
});
