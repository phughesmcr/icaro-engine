import type { SizeBuf } from "../../src/net/sizebuf.ts";
import { assertEqual, assertInstanceOf } from "../support/assert.ts";
import { msgState } from "../../src/net/msg_read.ts";
// hostError, hostEndGame and sysError take printf-style arguments, as in
// C. A lone message is left as it is, whatever % it holds.

// Bootstrap the client renderer graph in its established safe import order.
await import("../../src/render/world_surfaces.ts");

const { clParseServerMessage } = await import(
  "../../src/client/net/parse/message.ts"
);
const { hostEndGame, hostError } = await import("../../src/host/abort.ts");
const { hostFrame } = await import("../../src/host/frame.ts");
const { host_maxfps } = await import("../../src/sim/rules_cvars.ts");
const { HostEndGame, HostError } = await import(
  "../../src/util/host_error.ts"
);
const { cbufAddText, cbufInit, cmdAddCommand, cmdRemoveCommand } = await import(
  "../../src/console/cmd.ts"
);
const { sysError, sysIsFatalError, SysError } = await import(
  "../../src/platform/sys.ts"
);
const { ClientStatic, cls } = await import("../../src/client/session.ts");
const net_framing = await import("../../src/net/framing.ts");
const sizebuf = await import("../../src/net/sizebuf.ts");
const msgIo = await import("../../src/net/msg_write.ts");
const { SND_LARGEENTITY, svc_signonnum, svc_sound } = await import(
  "../../src/games/shared/protocol.ts"
);
await import("../support/client_calls.ts");
const { TC_BindClientHost } = await import("../support/client_host_bind.ts");

/** What a throwing function threw and what it logged */
interface Captured {
  error: unknown;
  printed: string;
}

/** Runs fn, which must throw: what it threw and what it logged */
function capture(fn: () => void): Captured {
  const saved = {
    log: console.log,
    error: console.error,
    debug: console.debug,
  };
  let printed = "";
  console.log = console.error = console.debug = (text) => {
    printed += String(text);
  };
  try {
    fn();
  } catch (error) {
    return { error, printed };
  } finally {
    console.log = saved.log;
    console.error = saved.error;
    console.debug = saved.debug;
  }
  throw new Error("expected a throw");
}

/** Parses a server message holding the bytes write() puts there */
function parseServerMessage(write: (message: SizeBuf) => void): Captured {
  const saved = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
    common: msgState.netMessage,
    state: cls.state,
    signon: cls.signon,
  };
  try {
    msgState.netMessage = net_framing.netMessage; // hostInit does this
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;
    sizebuf.szClear(net_framing.netMessage);
    write(net_framing.netMessage);
    cls.signon = 4;
    return capture(() => clParseServerMessage());
  } finally {
    net_framing.netMessage.data = saved.data;
    net_framing.netMessage.maxsize = saved.maxsize;
    net_framing.netMessage.cursize = saved.cursize;
    msgState.netMessage = saved.common;
    cls.state = saved.state;
    cls.signon = saved.signon;
  }
}

function assertHostError(result: Captured, text: string): void {
  assertInstanceOf(result.error, HostError);
  assertEqual(result.error.message, "Host_Error: " + text, "thrown");
  assertEqual(
    result.printed.includes("Host_Error: " + text),
    true,
    "printed (got " + result.printed + ")",
  );
}

Deno.test("a repeated svc_signonnum names both signon numbers", () => {
  const result = parseServerMessage((m) => {
    msgIo.msgWriteByte(m, svc_signonnum);
    msgIo.msgWriteByte(m, 1);
  });
  assertHostError(result, "Received signon 1 when at 4");
});

Deno.test("a sound from an entity past MAX_EDICTS names the entity", () => {
  const result = parseServerMessage((m) => {
    msgIo.msgWriteByte(m, svc_sound);
    msgIo.msgWriteByte(m, SND_LARGEENTITY);
    msgIo.msgWriteShort(m, 0xFFFF); // entity
    msgIo.msgWriteByte(m, 0); // channel
    msgIo.msgWriteByte(m, 0); // sound
  });
  assertHostError(result, "CL_ParseStartSoundPacket: ent = 65535");
});

Deno.test("a lone Host_Error message keeps a % from a name", () => {
  const text = "Model maps/100%sure_%d%i%f%%.bsp not found";
  // twice: the reentrancy flag is clear again after the first
  assertHostError(capture(() => hostError(text)), text);
  assertHostError(capture(() => hostError(text)), text);
});

Deno.test("a % in a Host_Error argument isn't formatted again", () => {
  const result = capture(() => hostError("%s not found: %i", "a%d%s", 7));
  assertHostError(result, "a%d%s not found: 7");
});

Deno.test("Host_EndGame formats its arguments, and only then", () => {
  const savedDemonum = cls.demonum;
  try {
    cls.demonum = -1;
    const kicked = capture(() => hostEndGame("kicked by %s\n", "50%d"));
    assertInstanceOf(kicked.error, HostEndGame);
    assertEqual(
      kicked.error.message,
      "Host_EndGame: kicked by 50%d\n",
      "with arguments",
    );
    const lone = capture(() => hostEndGame("fetching maps/%s.bsp\n"));
    assertInstanceOf(lone.error, HostEndGame);
    assertEqual(
      lone.error.message,
      "Host_EndGame: fetching maps/%s.bsp\n",
      "lone message",
    );
  } finally {
    cls.demonum = savedDemonum;
  }
});

Deno.test("Host_EndGame takes the loading plaque of a level that never comes down, before the client leaves", () => {
  const calls: string[] = [];
  const restore = TC_BindClientHost({
    cls: Object.assign(new ClientStatic(), { demonum: -1 }),
    endLoadingPlaque: () => calls.push("plaque"),
    clDisconnect: () => calls.push("disconnect"),
  });
  try {
    capture(() => hostEndGame("Server disconnected\n"));
  } finally {
    restore();
  }
  assertEqual(calls.join(), "plaque,disconnect");
});

Deno.test("Host_Frame catches HostError and HostEndGame only", () => {
  cbufInit();
  const savedMaxfps = host_maxfps.value;
  host_maxfps.value = 72;
  let thrown: Error | "sys" | null = null;
  cmdAddCommand("hosterr_probe", () => {
    if (thrown === "sys") sysError("still fatal");
    throw thrown;
  });
  const run = () => {
    cbufAddText("hosterr_probe\n");
    hostFrame(1);
  };
  try {
    thrown = new HostError("Host_Error: caught");
    run();
    thrown = new HostEndGame("Host_EndGame: caught");
    run();

    thrown = new Error("Host_Error: not a host error");
    let escaped: unknown = null;
    try {
      run();
    } catch (e) {
      escaped = e;
    }
    assertEqual(escaped, thrown, "a plain Error is rethrown");
    assertEqual(escaped instanceof HostError, false, "not a HostError");

    thrown = new Error("Host_EndGame: not the end");
    escaped = null;
    try {
      run();
    } catch (e) {
      escaped = e;
    }
    assertEqual(escaped, thrown, "a plain EndGame message is rethrown");
    assertEqual(escaped instanceof HostEndGame, false, "not a HostEndGame");

    thrown = "sys";
    escaped = null;
    try {
      run();
    } catch (e) {
      escaped = e;
    }
    assertEqual(sysIsFatalError(escaped), true, "Sys_Error still fatal");
    assertInstanceOf(escaped, SysError);
    assertEqual(escaped.message, "still fatal", "Sys_Error message");
  } finally {
    host_maxfps.value = savedMaxfps;
    cmdRemoveCommand("hosterr_probe");
  }
});

Deno.test("Sys_Error formats its arguments, and only then", () => {
  for (
    const [[format, ...args], expected] of [
      [["%s has %i frames", "a%d.mdl", 3], "a%d.mdl has 3 frames"],
      [["100%s.pak is not a packfile"], "100%s.pak is not a packfile"],
    ] satisfies [args: [format: string, ...args: unknown[]], expected: string][]
  ) {
    const { error, printed } = capture(() => sysError(format, ...args));
    assertInstanceOf(error, SysError);
    assertEqual(error instanceof Error, true, "instanceof Error");
    assertEqual(error.name, "Error", "name stays Error");
    assertEqual(error.sysError, true, "sysError flag");
    assertEqual(error.message, expected, "thrown");
    assertEqual(printed, "Sys_Error: " + expected, "printed");
    assertEqual(sysIsFatalError(error), true, "fatal");
  }
  assertEqual(
    sysIsFatalError(new SysError("direct")),
    true,
    "direct SysError",
  );
  assertEqual(sysIsFatalError(new Error("plain")), false, "plain Error");
});

Deno.test("Host_Error unloads the client's progs: its open files are saved and its handles freed", async () => {
  const { clQcvm, prSwitchQCVM } = await import("../../src/vm/progs.ts");
  const { prAppendString, prSetStringsData } = await import(
    "../../src/vm/progs_strings.ts"
  );
  const { pfFopen, pfFputs } = await import(
    "../../src/vm/builtins/files.ts"
  );
  const { USER_FILE_PREFIX } = await import(
    "../../src/console/console_state.ts"
  );
  localStorage.clear();
  prSwitchQCVM(clQcvm);
  try {
    const buffer = new ArrayBuffer(64 * 4);
    clQcvm.prGlobalsFloat = new Float32Array(buffer);
    clQcvm.prGlobalsInt = new Int32Array(buffer);
    prSetStringsData(new Uint8Array(4096));
    clQcvm.prStringTempOfs = 1;
    clQcvm.prArgc = 2;
    clQcvm.prGlobalsInt[4] = prAppendString("hosterror.txt"); // OFS_PARM0
    clQcvm.prGlobalsFloat[7] = 2; // OFS_PARM1: FRIK_FILE_WRITE
    pfFopen();
    clQcvm.prGlobalsFloat[4] = clQcvm.prGlobalsFloat[1]; // OFS_RETURN
    clQcvm.prGlobalsInt[7] = prAppendString("kept");
    pfFputs();
  } finally {
    prSwitchQCVM(null);
  }

  const result = capture(() => hostError("boom"));
  assertHostError(result, "boom");
  assertEqual(
    localStorage.getItem(USER_FILE_PREFIX + "data/hosterror.txt"),
    "kept",
    "saved",
  );
  assertEqual(clQcvm.builtinState.files.handles.length, 0, "freed");
  localStorage.clear();
});

Deno.test("Host_Error unloads the server's progs even with no server active, keeping its builtin table and extfields", async () => {
  const { svQcvm } = await import("../../src/vm/progs.ts");
  const table = svQcvm.prBuiltins;
  const extfields = svQcvm.extfields;
  svQcvm.builtinState.searches.push({ flags: 0, entries: [] });
  svQcvm.builtinState.json.next = 9;
  svQcvm.extfields.alpha = 5;

  const result = capture(() => hostError("boom"));
  assertHostError(result, "boom");
  assertEqual(svQcvm.builtinState.searches.length, 0, "searches freed");
  assertEqual(svQcvm.builtinState.json.next, 1, "JSON freed");
  assertEqual(svQcvm.prBuiltins === table, true, "builtin table kept");
  assertEqual(svQcvm.extfields === extfields, true, "extfields kept");
  assertEqual(extfields.alpha === 5, false, "extfields reset in place");
});
