// cl_demo.ts: demo playback, map fetches and pausing.
import { assertEqual, assertNear } from "./assert.js";
import { msg_state } from "../src/core/msg_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const common = await import("../src/core/common.ts");
const cmd = await import("../src/core/cmd.ts");
const demo = await import("../src/core/client/cl_demo.ts");
const net = await import("../src/core/net.ts");
const { cl, cls, ca_disconnected } = await import(
  "../src/core/client/client.ts"
);
const {
  svc_nop,
  svc_disconnect,
  PROTOCOL_VERSION,
  GAME_COOP,
  svc_serverinfo,
  svc_signonnum,
  svc_intermission,
  svc_finale,
  svc_cutscene,
} = await import("../src/games/quake/protocol.ts");
const consolejs = await import("../src/core/console.ts");
const { CL_ParseServerMessage } = await import(
  "../src/core/client/cl_parse.ts"
);
const { TC_InitClMain } = await import("./client_bind.js");
await TC_InitClMain();
const { vid } = await import("../src/platform/browser/vid.ts");
const {
  COM_AddPakSequence,
  COM_FindFile,
  COM_LAZY_PAK_SIZE,
  COM_SetLazyPakSize,
  COM_SetLooseFileBasePath,
} = await import("../src/core/pak.ts");
const zone = await import("../src/core/zone.ts");
const host_cmd = await import("../src/core/host_cmd.ts");
const { quakeGame } = await import("../src/games/quake/game.ts");
const client = await import("../src/core/client/client.ts");
const { TC_BindClientHost } = await import("./client_host_bind.js");
// Host_Pause_f reads cls through the ClientHost Host_Init installs
TC_BindClientHost({ CL_StopPlayback: demo.CL_StopPlayback });
common.Con_SetPrintFunctions(
  (
    fmt,
    ...args
  ) => (args.length === 0 ? String(fmt) : consolejs._sprintf(fmt, ...args)),
  () => {},
);
zone.Memory_Init();
cmd.Cbuf_Init();
cmd.Cmd_Init();
host_cmd.Host_InitCommands(quakeGame);
await import("../src/core/pak.ts");
await import("../src/core/server/sv_phys.ts");
const cl_main = await import("../src/core/client/cl_main.ts");
TC_BindClientHost({
  CL_Disconnect: cl_main.CL_Disconnect,
  CL_EstablishConnection: cl_main.CL_EstablishConnection,
  CL_NextDemo: cl_main.CL_NextDemo,
  CL_StopPlayback: demo.CL_StopPlayback,
});

Deno.test("demo recording writes each received non-keepalive message", async () => {
  const driver = net.net_drivers[7];
  const oldGetMessage = driver.QGetMessage;
  const oldCommonNetMessage = msg_state.net_message;
  const oldNetData = net.net_message.data;
  const oldNetMaxsize = net.net_message.maxsize;
  const oldNetCursize = net.net_message.cursize;
  const oldState = cls.state;
  const oldNetcon = cls.netcon;
  const oldPlayback = cls.demoplayback;
  const oldRecording = cls.demorecording;
  const oldDemofile = cls.demofile;
  const oldForcetrack = cls.forcetrack;
  const oldAngles = new Float32Array(cl.viewangles);
  const oldURLDescriptor = Object.getOwnPropertyDescriptor(globalThis, "URL");
  const oldDocumentDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "document",
  );
  let capturedBlob = null;
  let messageIndex = 0;
  let recordingStarted = false;

  Object.defineProperty(globalThis, "URL", {
    configurable: true,
    value: {
      createObjectURL(blob) {
        capturedBlob = blob;
        return "blob:test-demo";
      },
      revokeObjectURL() {},
    },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement() {
        return { href: "", download: "", click() {} };
      },
    },
  });

  try {
    common.SZ_Alloc(net.net_message, 256);
    msg_state.net_message = net.net_message;
    cls.state = ca_disconnected;
    cls.demoplayback = false;
    cls.netcon = {
      driver: 7,
      disconnected: false,
      lastMessageTime: 0,
    };
    cl.viewangles.set([12.5, -90.25, 3.75]);
    driver.QGetMessage = () => {
      common.SZ_Clear(net.net_message);
      if (messageIndex++ === 0) {
        net.net_message.data[0] = svc_nop;
        net.net_message.cursize = 1;
        return 1;
      }
      if (messageIndex === 2) {
        net.net_message.data.set([0x10, 0x20, 0x30], 0);
        net.net_message.cursize = 3;
        return 2;
      }
      net.net_message.data.set([0x40, 0x50], 0);
      net.net_message.cursize = 2;
      return 1;
    };

    cmd.Cmd_TokenizeString("record capture");
    demo.CL_Record_f();
    recordingStarted = true;
    assertEqual(demo.CL_GetMessage(), 2, "unreliable network message result");
    cl.viewangles.set([-1.5, 2.25, 180]);
    assertEqual(demo.CL_GetMessage(), 1, "reliable network message result");
    cmd.Cmd_TokenizeString("stop");
    demo.CL_Stop_f();
    recordingStarted = false;

    if (capturedBlob === null) {
      throw new Error("demo download was not captured");
    }
    const bytes = new Uint8Array(await capturedBlob.arrayBuffer());
    assertEqual(
      String.fromCharCode(bytes[0], bytes[1], bytes[2]),
      "-1\n",
      "forced-track header",
    );
    let offset = 3;
    let view = new DataView(bytes.buffer, bytes.byteOffset + offset);
    assertEqual(view.getInt32(0, true), 3, "recorded message length");
    assertNear(view.getFloat32(4, true), 12.5, 1e-5, "recorded pitch");
    assertNear(view.getFloat32(8, true), -90.25, 1e-5, "recorded yaw");
    assertNear(view.getFloat32(12, true), 3.75, 1e-5, "recorded roll");
    offset += 16;
    assertEqual(bytes[offset++], 0x10, "recorded payload byte 0");
    assertEqual(bytes[offset++], 0x20, "recorded payload byte 1");
    assertEqual(bytes[offset++], 0x30, "recorded payload byte 2");

    view = new DataView(bytes.buffer, bytes.byteOffset + offset);
    assertEqual(view.getInt32(0, true), 2, "reliable message length");
    assertNear(view.getFloat32(4, true), -1.5, 1e-5, "reliable message pitch");
    assertNear(view.getFloat32(8, true), 2.25, 1e-5, "reliable message yaw");
    assertNear(view.getFloat32(12, true), 180, 1e-5, "reliable message roll");
    offset += 16;
    assertEqual(bytes[offset++], 0x40, "reliable payload byte 0");
    assertEqual(bytes[offset++], 0x50, "reliable payload byte 1");

    view = new DataView(bytes.buffer, bytes.byteOffset + offset);
    assertEqual(view.getInt32(0, true), 1, "disconnect message length");
    offset += 16;
    assertEqual(bytes[offset++], svc_disconnect, "disconnect payload");
    assertEqual(offset, bytes.length, "demo file end");
  } finally {
    if (recordingStarted === true) {
      cmd.Cmd_TokenizeString("stop");
      demo.CL_Stop_f();
    }
    driver.QGetMessage = oldGetMessage;
    net.net_message.data = oldNetData;
    net.net_message.maxsize = oldNetMaxsize;
    net.net_message.cursize = oldNetCursize;
    msg_state.net_message = oldCommonNetMessage;
    cls.state = oldState;
    cls.netcon = oldNetcon;
    cls.demoplayback = oldPlayback;
    cls.demorecording = oldRecording;
    cls.demofile = oldDemofile;
    cls.forcetrack = oldForcetrack;
    cl.viewangles.set(oldAngles);
    if (oldURLDescriptor === undefined) delete globalThis.URL;
    else Object.defineProperty(globalThis, "URL", oldURLDescriptor);
    if (oldDocumentDescriptor === undefined) delete globalThis.document;
    else Object.defineProperty(globalThis, "document", oldDocumentDescriptor);
  }
});

const printed = [];

common.Con_SetPrintFunctions(
  (fmt, ...args) => {
    const s = args.length === 0 ?
      String(fmt) :
      consolejs._sprintf(fmt, ...args);
    printed.push(s);
    return s;
  },
  () => {},
);

const enc = new TextEncoder();

/** A message: svc_serverinfo for map, then svc_signonnum 1 */
function serverinfo(map) {
  const bytes = [svc_serverinfo];
  const long = new Uint8Array(4);
  new DataView(long.buffer).setInt32(0, PROTOCOL_VERSION, true);
  bytes.push(...long, 1, GAME_COOP);
  for (const s of ["Demo fetch test", map, "progs/player.mdl", ""]) {
    bytes.push(...enc.encode(s), 0);
  }
  bytes.push(...enc.encode("misc/null.wav"), 0, 0); // sounds
  bytes.push(svc_signonnum, 1);
  return bytes;
}

const TRACK = "-1\n";

/** Demo data: the track line, then each message with its angles */
function demoData(messages) {
  let size = TRACK.length;
  for (const m of messages) size += 16 + m.length;
  const data = new Uint8Array(size);
  const view = new DataView(data.buffer);
  data.set(enc.encode(TRACK));
  let at = TRACK.length;
  for (const m of messages) {
    view.setInt32(at, m.length, true);
    data.set(m, at + 16);
    at += 16 + m.length;
  }
  return data.buffer;
}

// A pack of entries [ name, Uint8Array ]: header, bodies, then the directory
function makePak(entries) {
  let dirofs = 12;
  for (const [, body] of entries) dirofs += body.length;
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let pos = 12;
  entries.forEach(([name, body], i) => {
    bytes.set(body, pos);
    const e = dirofs + i * 64;
    bytes.set(enc.encode(name), e);
    view.setInt32(e + 56, pos, true);
    view.setInt32(e + 60, body.length, true);
    pos += body.length;
  });
  return bytes;
}

// Stub fetch serving one pak by URL, with HTTP Range
function stubFetch(url, body) {
  return (u, init) => {
    if (u !== url) {
      return Promise.resolve(new Response("missing", { status: 404 }));
    }
    const range = init !== undefined && init.headers !== undefined ?
      init.headers.Range :
      undefined;
    if (range === undefined) {
      return Promise.resolve(new Response(body, { status: 200 }));
    }
    const m = /^bytes=(\d+)-(\d+)$/.exec(range);
    const start = parseInt(m[1], 10);
    const end = Math.min(parseInt(m[2], 10), body.length - 1);
    return Promise.resolve(
      new Response(body.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${body.length}` },
      }),
    );
  };
}

/** Waits until the demo stops holding (CL_GetMessage reads again) */
async function untilRead(timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const r = demo.CL_GetMessage();
    if (r !== 0 || cls.demoplayback !== true) {
      return r;
    }
  }
  return 0;
}

/**
 * Plays a demo whose first message needs map, and parses that message.
 * Returns where the message starts.
 */
function startDemo(map, second) {
  const messages = [serverinfo(map)];
  if (second !== undefined) messages.push(second);
  demo.CL_PlayDemoFromData(demoData(messages));
  cls.signon = 0; // always grab until fully connected
  cls.demonum = 0; // in the attract loop
  printed.length = 0;

  const start = cls.demopos;
  assertEqual(demo.CL_GetMessage(), 1, "serverinfo message read");
  vid.recalc_refdef = 0;
  CL_ParseServerMessage();
  return start;
}

/** The checks after CL_ParseServerMessage for a map that isn't there yet */
function assertHolding(start, map) {
  assertEqual(cls.demoplayback, true, "still playing");
  assertEqual(cls.demopos, start, "rewound to the serverinfo message");
  assertEqual(cls.signon, 0, "rest of the message (svc_signonnum) discarded");
  assertEqual(Boolean(vid.recalc_refdef), true, "serverinfo recalcs refdef");
  assertEqual(
    printed.includes("Fetching " + map + "...\n"),
    true,
    "fetch announced: " + printed.join(""),
  );
  assertEqual(demo.CL_GetMessage(), 0, "no message while the map is fetched");
  assertEqual(cls.demopos, start, "nothing read while holding");
}

async function withDemo(fn) {
  const oldMessage = msg_state.net_message;
  const message = new common.sizebuf_t();
  message.data = new Uint8Array(1024);
  message.maxsize = 1024;
  msg_state.net_message = message;
  const saved = { demonum: cls.demonum, signon: cls.signon };
  const tempDir = await Deno.makeTempDir();
  try {
    await fn(tempDir);
  } finally {
    demo.CL_StopPlayback();
    cls.demonum = saved.demonum;
    cls.signon = saved.signon;
    msg_state.net_message = oldMessage;
    COM_SetLooseFileBasePath("static/");
    await Deno.remove(tempDir, { recursive: true });
  }
}

Deno.test("a demo holds for a loose map, then reads its serverinfo again", async () => {
  await withDemo(async (dir) => {
    const map = "maps/__demofetch_loose.bsp";
    await Deno.mkdir(dir + "/maps");
    await Deno.writeFile(dir + "/" + map, new Uint8Array([1, 2, 3]));
    COM_SetLooseFileBasePath(dir + "/");

    const start = startDemo(map);
    assertHolding(start, map);

    assertEqual(await untilRead(2000), 1, "serverinfo read again");
    assertEqual(cls.demoplayback, true, "still playing");
    assertEqual(COM_FindFile(map) !== null, true, "map fetched");
    assertEqual(
      msg_state.net_message.data[0],
      svc_serverinfo,
      "the same message",
    );
    assertEqual(
      printed.some((s) => s.startsWith("Couldn't fetch")),
      false,
      "no failure printed: " + printed.join(""),
    );
  });
});

Deno.test("a demo holds for a map in a lazily opened pak", async () => {
  const realFetch = globalThis.fetch;
  COM_SetLazyPakSize(0);
  try {
    await withDemo(async () => {
      const map = "maps/__demofetch_pak.bsp";
      const url = "http://demofetch.test/id1/pak0.pak";
      globalThis.fetch = stubFetch(
        url,
        makePak([[map, new Uint8Array(40000).fill(7)]]),
      );
      assertEqual(await COM_AddPakSequence(url), 1, "pak added");
      assertEqual(COM_FindFile(map), null, "map entry deferred");

      const start = startDemo(map);
      assertHolding(start, map);

      assertEqual(await untilRead(2000), 1, "serverinfo read again");
      assertEqual(COM_FindFile(map) !== null, true, "map fetched");
      assertEqual(
        printed.some((s) => s.startsWith("Couldn't fetch")),
        false,
        "no failure printed: " + printed.join(""),
      );
    });
  } finally {
    COM_SetLazyPakSize(COM_LAZY_PAK_SIZE);
    globalThis.fetch = realFetch;
  }
});

Deno.test("a map that can't be fetched ends the demo and the demo loop", async () => {
  await withDemo(async (dir) => {
    const map = "maps/__demofetch_missing.bsp";
    COM_SetLooseFileBasePath(dir + "/");

    const start = startDemo(map);
    assertHolding(start, map);

    await untilRead(2000);
    assertEqual(cls.demoplayback, false, "playback ended");
    assertEqual(cls.demonum, -1, "demo loop stopped");
    assertEqual(
      printed.includes("Couldn't fetch " + map + "\n"),
      true,
      "failure printed: " + printed.join(""),
    );
  });
});

Deno.test("a fetch that ends after the demo was replaced leaves the new demo alone", async () => {
  await withDemo(async (dir) => {
    const map = "maps/__demofetch_replaced.bsp";
    COM_SetLooseFileBasePath(dir + "/");

    const start = startDemo(map);
    assertHolding(start, map);

    // Another demo starts before the (failing) fetch ends
    demo.CL_PlayDemoFromData(demoData([[1]])); // svc_nop
    cls.demonum = 0;
    cls.signon = 0;
    const failed = "Couldn't fetch " + map + "\n";
    const end = Date.now() + 2000;
    while (printed.includes(failed) === false && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assertEqual(printed.includes(failed), true, "the old fetch ended");
    assertEqual(cls.demoplayback, true, "new demo still playing");
    assertEqual(cls.demonum, 0, "demo loop untouched");
    assertEqual(demo.CL_GetMessage(), 1, "new demo reads");
  });
});

Deno.test("intermission, finale and cutscene recalc the refdef", () => {
  const oldMessage = msg_state.net_message;
  const message = new common.sizebuf_t();
  message.data = new Uint8Array(64);
  message.maxsize = 64;
  msg_state.net_message = message;
  try {
    for (
      const [name, bytes] of [
        ["svc_intermission", [svc_intermission]],
        ["svc_finale", [svc_finale, ...enc.encode("The end"), 0]],
        ["svc_cutscene", [svc_cutscene, 0]],
      ]
    ) {
      vid.recalc_refdef = 0;
      message.data.set(bytes);
      message.cursize = bytes.length;
      CL_ParseServerMessage();
      assertEqual(Boolean(vid.recalc_refdef), true, name);
    }
  } finally {
    msg_state.net_message = oldMessage;
    vid.recalc_refdef = 0;
  }
});

// A demo of two one-byte messages after the "-1\n" track line
function demoDataDemoPause() {
  const data = new Uint8Array(3 + 2 * 17);
  data.set([0x2d, 0x31, 0x0a]);
  const view = new DataView(data.buffer);
  for (let m = 0; m < 2; m++) {
    const at = 3 + m * 17;
    view.setInt32(at, 1, true);
    data[at + 16] = 1; // svc_nop
  }

  return data.buffer;
}

Deno.test("pause during a demo freezes it, and a second pause resumes", () => {
  const { cl, cls } = client;
  const oldMessage = msg_state.net_message;
  const message = new common.sizebuf_t();
  message.data = new Uint8Array(16);
  message.maxsize = 16;
  msg_state.net_message = message;
  try {
    demo.CL_PlayDemoFromData(demoDataDemoPause());
    assertEqual(cls.demoplayback, true, "playing");
    assertEqual(cls.demopaused, false, "starts unpaused");
    cls.signon = 0; // always grab until fully connected

    cmd.Cmd_ExecuteString("pause", cmd.src_command);
    assertEqual(cls.demopaused, true, "paused");
    assertEqual(Boolean(cl.paused), true, "cl.paused shows the plaque");

    // CL_ReadFromServer has just advanced cl.time; a paused demo undoes it
    cl.oldtime = 1;
    cl.time = 1.5;
    const pos = cls.demopos;
    assertEqual(demo.CL_GetMessage(), 0, "no message while paused");
    assertEqual(cl.time, 1, "cl.time held");
    assertEqual(cls.demopos, pos, "nothing read");

    cmd.Cmd_ExecuteString("pause", cmd.src_command);
    assertEqual(cls.demopaused, false, "resumed");
    assertEqual(Boolean(cl.paused), false, "plaque gone");
    assertEqual(demo.CL_GetMessage(), 1, "reads again");

    // stopping a paused demo clears the pause
    cmd.Cmd_ExecuteString("pause", cmd.src_command);
    demo.CL_StopPlayback();
    assertEqual(cls.demopaused, false, "stop clears demopaused");
    assertEqual(Boolean(cl.paused), false, "stop clears cl.paused");
  } finally {
    msg_state.net_message = oldMessage;
    client.cls.demoplayback = false;
    client.cls.demodata = null;
    client.cls.state = client.ca_disconnected;
  }
});

function assertThrows(fn, prefix, message) {
  try {
    fn();
  } catch (e) {
    if (String(e.message).startsWith(prefix) !== true) {
      throw new Error(
        `${message}: expected an error starting ${
          JSON.stringify(prefix)
        }, got ${JSON.stringify(e.message)}`,
      );
    }
    return;
  }

  throw new Error(`${message}: nothing thrown`);
}

common.Con_SetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : consolejs._sprintf(fmt, ...args),
    ),
  () => {},
);

function output(fn) {
  printed.length = 0;
  fn();
  return printed.join("");
}

zone.Memory_Init();

cmd.Cbuf_Init();

cmd.Cmd_Init();

host_cmd.Host_InitCommands(quakeGame);

// a command that records its arguments
const ran = [];

cmd.Cmd_AddCommand(
  "zz_record",
  () => ran.push(cmd.Cmd_Args() === null ? "" : cmd.Cmd_Args()),
);

Deno.test("a demo message with a negative or oversized length is a Host_Error, not a Sys_Error", () => {
  const oldMessage = msg_state.net_message;
  const message = new common.sizebuf_t();
  message.data = new Uint8Array(16);
  message.maxsize = 16;
  msg_state.net_message = message;
  try {
    for (const size of [-1, 0x7fffffff]) {
      const data = new Uint8Array(32);
      new DataView(data.buffer).setInt32(0, size, true);
      client.cls.demoplayback = true;
      client.cls.demodata = data;
      client.cls.demopos = 0;
      client.cls.signon = 0;
      client.cls.state = client.ca_connected;
      output(() =>
        assertThrows(
          () => demo.CL_GetMessage(),
          "Host_Error: Demo message",
          "size " + size,
        )
      );
      assertEqual(client.cls.demoplayback, false, "playback stopped");
    }
  } finally {
    msg_state.net_message = oldMessage;
    client.cls.demoplayback = false;
    client.cls.demodata = null;
    client.cls.state = client.ca_disconnected;
  }
});
