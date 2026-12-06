import { assertEqual } from "./support/assert.js";
import { msg_state } from "../src/core/msg_state.ts";
// Host_Error, Host_EndGame and Sys_Error take printf-style arguments, as in
// C. A lone message is left as it is, whatever % it holds.

// Bootstrap the client renderer graph in its established safe import order.
await import("../src/render/gl_rsurf.ts");

const { CL_ParseServerMessage } = await import(
  "../src/core/client/cl_parse.ts"
);
const { Host_EndGame, Host_Error } = await import("../src/core/host.ts");
const { Sys_Error, Sys_IsFatalError } = await import("../src/platform/sys.ts");
await import("../src/platform/browser/sys_browser.ts");
const { cls } = await import("../src/core/client/client.ts");
const net = await import("../src/core/net.ts");
const common = await import("../src/core/common.ts");
const { SND_LARGEENTITY, svc_signonnum, svc_sound } = await import(
  "../src/games/quake/protocol.ts"
);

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
    data: net.net_message.data,
    maxsize: net.net_message.maxsize,
    cursize: net.net_message.cursize,
    common: msg_state.net_message,
    state: cls.state,
    signon: cls.signon,
  };
  try {
    msg_state.net_message = net.net_message; // Host_Init does this
    net.net_message.data = new Uint8Array(64);
    net.net_message.maxsize = 64;
    common.SZ_Clear(net.net_message);
    write(net.net_message);
    cls.signon = 4;
    return capture(() => CL_ParseServerMessage());
  } finally {
    net.net_message.data = saved.data;
    net.net_message.maxsize = saved.maxsize;
    net.net_message.cursize = saved.cursize;
    msg_state.net_message = saved.common;
    cls.state = saved.state;
    cls.signon = saved.signon;
  }
}

function assertHostError(result, text) {
  assertEqual(result.error.message, "Host_Error: " + text, "thrown");
  assertEqual(
    result.printed.includes("Host_Error: " + text + "\n"),
    true,
    "printed (got " + result.printed + ")",
  );
}

Deno.test("a repeated svc_signonnum names both signon numbers", () => {
  const result = parseServerMessage((m) => {
    common.MSG_WriteByte(m, svc_signonnum);
    common.MSG_WriteByte(m, 1);
  });
  assertHostError(result, "Received signon 1 when at 4");
});

Deno.test("a sound from an entity past MAX_EDICTS names the entity", () => {
  const result = parseServerMessage((m) => {
    common.MSG_WriteByte(m, svc_sound);
    common.MSG_WriteByte(m, SND_LARGEENTITY);
    common.MSG_WriteShort(m, 0xFFFF); // entity
    common.MSG_WriteByte(m, 0); // channel
    common.MSG_WriteByte(m, 0); // sound
  });
  assertHostError(result, "CL_ParseStartSoundPacket: ent = 65535");
});

Deno.test("a lone Host_Error message keeps a % from a name", () => {
  const text = "Model maps/100%sure_%d%i%f%%.bsp not found";
  // twice: the reentrancy flag is clear again after the first
  assertHostError(capture(() => Host_Error(text)), text);
  assertHostError(capture(() => Host_Error(text)), text);
});

Deno.test("a % in a Host_Error argument isn't formatted again", () => {
  const result = capture(() => Host_Error("%s not found: %i", "a%d%s", 7));
  assertHostError(result, "a%d%s not found: 7");
});

Deno.test("Host_EndGame formats its arguments, and only then", () => {
  const savedDemonum = cls.demonum;
  try {
    cls.demonum = -1;
    assertEqual(
      capture(() => Host_EndGame("kicked by %s\n", "50%d")).error.message,
      "Host_EndGame: kicked by 50%d\n",
      "with arguments",
    );
    assertEqual(
      capture(() => Host_EndGame("fetching maps/%s.bsp\n")).error.message,
      "Host_EndGame: fetching maps/%s.bsp\n",
      "lone message",
    );
  } finally {
    cls.demonum = savedDemonum;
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
    const { error } = capture(() => Sys_Error("%s not found", name));
    assertEqual(Sys_IsFatalError(error), true, "fatal");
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
    const { error, printed } = capture(() => Sys_Error(...args));
    assertEqual(error.message, expected, "thrown");
    assertEqual(printed, "Sys_Error: " + expected, "printed");
    assertEqual(Sys_IsFatalError(error), true, "fatal");
  }
});
