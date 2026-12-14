// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { msgState } from "../../src/net/msg_state.ts";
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
const { sysError, sysIsFatalError, sysSetErrorDisplay, SysError } =
  await import(
    "../../src/platform/sys.ts"
  );
const { sysBrowserErrorDisplay } = await import(
  "../../src/platform/browser/error_display.ts"
);
sysSetErrorDisplay(sysBrowserErrorDisplay);
const { cls } = await import("../../src/client/session.ts");
const net_framing = await import("../../src/net/framing.ts");
const sizebuf = await import("../../src/net/sizebuf.ts");
const msgIo = await import("../../src/net/msg_write.ts");
const { SND_LARGEENTITY, svc_signonnum, svc_sound } = await import(
  "../../src/games/shared/protocol.ts"
);
await import("../support/client_calls.ts");

/** Runs fn, which must throw: what it threw and what it logged */
function capture(fn) {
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
function parseServerMessage(write) {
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

function assertHostError(result, text) {
  assertEqual(result.error instanceof HostError, true, "HostError");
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
    assertEqual(kicked.error instanceof HostEndGame, true, "HostEndGame");
    assertEqual(
      kicked.error.message,
      "Host_EndGame: kicked by 50%d\n",
      "with arguments",
    );
    assertEqual(
      capture(() => hostEndGame("fetching maps/%s.bsp\n")).error.message,
      "Host_EndGame: fetching maps/%s.bsp\n",
      "lone message",
    );
  } finally {
    cls.demonum = savedDemonum;
  }
});

Deno.test("Host_Frame catches HostError and HostEndGame only", () => {
  cbufInit();
  const savedMaxfps = host_maxfps.value;
  host_maxfps.value = 72;
  let thrown = null;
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
    let escaped = null;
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
    assertEqual(escaped.message, "still fatal", "Sys_Error message");
  } finally {
    host_maxfps.value = savedMaxfps;
    cmdRemoveCommand("hosterr_probe");
  }
});

Deno.test("Sys_Error shows markup in its message as text", () => {
  const children = ["canvas"];
  const document = {
    createElement: (tag) => ({
      tag,
      style: {},
      textContent: "",
      attributes: {},
      setAttribute(name, value) {
        this.attributes[name] = value;
      },
    }),
    body: {
      replaceChildren: (...nodes) => {
        children.splice(0, children.length, ...nodes);
      },
      set innerHTML(html) {
        throw new Error("parsed as HTML: " + html);
      },
    },
  };
  const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
  try {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: document,
    });
    const name = '<b>&amp;</b><img src=x onerror="alert(1)">';
    const { error } = capture(() => sysError("%s not found", name));
    assertEqual(sysIsFatalError(error), true, "fatal");
    assertEqual(error.message, name + " not found", "thrown");
    assertEqual(children.length, 1, "body children");
    assertEqual(children[0].tag, "pre", "element");
    assertEqual(children[0].attributes.role, "alert", "announced");
    assertEqual(
      children[0].textContent,
      "Sys_Error: " + name + " not found",
      "text",
    );
    assertEqual(
      children[0].style.cssText,
      "color:red;padding:20px;font-size:16px;",
      "style",
    );
  } finally {
    if (saved === undefined) delete globalThis.document;
    else Object.defineProperty(globalThis, "document", saved);
  }
});

Deno.test("Sys_Error formats its arguments, and only then", () => {
  for (
    const [args, expected] of [
      [["%s has %i frames", "a%d.mdl", 3], "a%d.mdl has 3 frames"],
      [["100%s.pak is not a packfile"], "100%s.pak is not a packfile"],
    ]
  ) {
    const { error, printed } = capture(() => sysError(...args));
    assertEqual(error instanceof SysError, true, "instanceof SysError");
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
