// in_web.ts: raw mouse pointer lock (unadjustedMovement, its retry and the
// fullscreen fallback) and the browser input handlers.
import { assertEqual } from "./assert.js";
import { key_state } from "../src/core/key_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const cmd = await import("../src/core/cmd.ts");
const cvar = await import("../src/core/cvar.ts");
const keys = await import("../src/core/keys.ts");
const input = await import("../src/platform/browser/in_web.ts");
const { sensitivity } = await import("../src/core/client/cl_main.ts");

function makeElement(tag) {
  const listeners = new Map();
  return {
    tagName: tag,
    style: {},
    children: [],
    textContent: "",
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type);
      if (list && list.includes(listener)) {
        list.splice(list.indexOf(listener), 1);
      }
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 640, height: 480 };
    },
    fire(type, event) {
      for (const l of (listeners.get(type) || []).slice()) l(event);
    },
  };
}

function makeEvent(props) {
  return Object.assign({
    button: 0,
    clientX: 0,
    clientY: 0,
    target: null,
    preventDefault() {},
    stopPropagation() {},
  }, props);
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

cmd.Cbuf_Init();

cmd.Cmd_Init();

// Installs a fake DOM, runs IN_Init, then fn( dom, requests ); requests
// records the options of each requestPointerLock call. lockResult( options )
// returns what requestPointerLock returns.
async function withFakeDom(lockResult, fn) {
  const saved = {};
  for (const name of ["document", "window", "matchMedia"]) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  }

  const doc = makeElement("DOCUMENT");
  const body = makeElement("BODY");
  doc.body = body;
  doc.pointerLockElement = null;
  doc.visibilityState = "visible";
  doc.fullscreenElement = null;
  doc.createElement = (tag) => makeElement(tag.toUpperCase());
  let fullscreenRequests = 0;
  doc.documentElement = {
    requestFullscreen() {
      fullscreenRequests++;
      return Promise.resolve();
    },
  };
  const win = makeElement("WINDOW");
  win.innerWidth = 640;
  win.innerHeight = 480;

  const requests = [];
  body.requestPointerLock = (options) => {
    requests.push(options === undefined ? "plain" : JSON.stringify(options));
    return lockResult(options);
  };

  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: doc,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: win,
  });
  Object.defineProperty(globalThis, "matchMedia", {
    configurable: true,
    value: (q) => ({ matches: q === "(any-pointer: fine)" }),
  });

  const oldRaw = cvar.Cvar_FindVar("in_rawmouse")?.string ?? null;

  try {
    input.IN_Init(body);
    key_state.key_dest = keys.key_game;
    await fn({
      doc,
      body,
      win,
      requests,
      fullscreen: () => fullscreenRequests,
    });
  } finally {
    if (oldRaw !== null) cvar.Cvar_Set("in_rawmouse", oldRaw);
    input.IN_Shutdown();
    cmd.Cbuf_Execute();
    for (const name in saved) {
      if (saved[name] === undefined) delete globalThis[name];
      else Object.defineProperty(globalThis, name, saved[name]);
    }
  }
}

function click(dom) {
  dom.body.fire("mousedown", makeEvent({ button: 0 }));
  dom.win.fire("mouseup", makeEvent({ button: 0 }));
}

const RAW = JSON.stringify({ unadjustedMovement: true });

function notSupported() {
  const error = new Error("unadjustedMovement not supported");
  error.name = "NotSupportedError";
  return error;
}

Deno.test("in_rawmouse is registered, archived and off by default", async () => {
  await withFakeDom(() => Promise.resolve(), (dom) => {
    const v = cvar.Cvar_FindVar("in_rawmouse");
    assertEqual(v !== null && v.string, "0", "default 0");
    assertEqual(v.archive, true, "archived");

    click(dom);
    assertEqual(
      dom.requests.join(","),
      "plain",
      "off: a normal pointer lock request",
    );
  });
});

Deno.test("in_rawmouse 1 asks for unadjustedMovement", async () => {
  await withFakeDom(() => Promise.resolve(), async (dom) => {
    cvar.Cvar_Set("in_rawmouse", "1");
    click(dom);
    await flush();
    assertEqual(dom.requests.join(","), RAW, "raw request");
  });
});

Deno.test("a rejected unadjustedMovement retries without it and is not a refusal", async () => {
  await withFakeDom(
    (options) =>
      options === undefined ?
        Promise.resolve() :
        Promise.reject(notSupported()),
    async (dom) => {
      cvar.Cvar_Set("in_rawmouse", "1");

      // Chrome fires pointerlockerror and rejects the promise
      click(dom);
      dom.doc.fire("pointerlockerror", {});
      await flush();
      assertEqual(
        dom.requests.join(","),
        RAW + ",plain",
        "retried without the option",
      );

      // A second click: no raw request again, and the first rejection
      // didn't count towards the fullscreen fallback
      click(dom);
      dom.doc.fire("pointerlockerror", {});
      await flush();
      assertEqual(
        dom.requests.join(","),
        RAW + ",plain,plain",
        "later locks skip the option",
      );
      assertEqual(
        dom.fullscreen(),
        0,
        "one real refusal: no fullscreen fallback yet",
      );
    },
  );
});

Deno.test("a raw request refused for another reason still counts as a refusal", async () => {
  await withFakeDom(
    () =>
      Promise.reject(new DOMException("no user activation", "NotAllowedError")),
    async (dom) => {
      cvar.Cvar_Set("in_rawmouse", "1");

      for (let i = 0; i < 2; i++) {
        click(dom);
        dom.doc.fire("pointerlockerror", {});
        await flush();
      }

      assertEqual(
        dom.requests.join(","),
        RAW + "," + RAW,
        "option kept: it was not the problem",
      );
      assertEqual(dom.fullscreen(), 1, "two refusals fall back to fullscreen");
    },
  );
});

Deno.test("one refusal counts once whichever of event and rejection comes first", async () => {
  await withFakeDom(
    () =>
      Promise.reject(new DOMException("no user activation", "NotAllowedError")),
    async (dom) => {
      cvar.Cvar_Set("in_rawmouse", "1");

      // The rejection settles first, then the event arrives
      click(dom);
      await flush();
      dom.doc.fire("pointerlockerror", {});
      assertEqual(dom.fullscreen(), 0, "one refusal: no fullscreen fallback");

      // The second refusal, event first this time, reaches the fallback
      click(dom);
      dom.doc.fire("pointerlockerror", {});
      await flush();
      assertEqual(dom.fullscreen(), 1, "two refusals fall back to fullscreen");
    },
  );
});

Deno.test("NotSupportedError with a late event does not count the raw request", async () => {
  let plain = 0;
  await withFakeDom((options) => {
    if (options !== undefined) return Promise.reject(notSupported());
    plain++;
    return Promise.reject(new DOMException("refused", "NotAllowedError"));
  }, async (dom) => {
    cvar.Cvar_Set("in_rawmouse", "1");

    // Raw rejected, retried plain; both events arrive after the rejections
    click(dom);
    await flush();
    dom.doc.fire("pointerlockerror", {});
    dom.doc.fire("pointerlockerror", {});
    assertEqual(
      dom.requests.join(","),
      RAW + ",plain",
      "retried without the option",
    );
    assertEqual(dom.fullscreen(), 0, "only the plain refusal counted");

    click(dom);
    dom.doc.fire("pointerlockerror", {});
    await flush();
    assertEqual(plain, 2, "second click is plain");
    assertEqual(
      dom.fullscreen(),
      1,
      "second plain refusal falls back to fullscreen",
    );
  });
});

Deno.test("a request that throws on the option or returns no promise still locks", async () => {
  await withFakeDom((options) => {
    if (options !== undefined) throw new TypeError("no arguments");
    return undefined;
  }, (dom) => {
    cvar.Cvar_Set("in_rawmouse", "1");
    click(dom);
    click(dom);
    assertEqual(
      dom.requests.join(","),
      RAW + ",plain,plain",
      "throw: retried plain, then plain only",
    );
  });

  await withFakeDom(() => undefined, (dom) => {
    cvar.Cvar_Set("in_rawmouse", "1");
    click(dom);
    dom.doc.fire("pointerlockerror", {});
    click(dom);
    dom.doc.fire("pointerlockerror", {});
    assertEqual(
      dom.requests.join(","),
      RAW + "," + RAW,
      "no promise: option kept",
    );
    assertEqual(dom.fullscreen(), 1, "events count as refusals");
  });
});

Deno.test("a raw request settling after IN_Shutdown is ignored", async () => {
  let reject = null;
  let after = 0;
  await withFakeDom((options) => {
    if (options === undefined) after++;
    return new Promise((_resolve, r) => {
      reject = r;
    });
  }, (dom) => {
    cvar.Cvar_Set("in_rawmouse", "1");
    click(dom);
    assertEqual(dom.requests.join(","), RAW, "raw request pending");
  });

  reject(notSupported());
  await flush();
  assertEqual(after, 0, "no retry after shutdown");
});

Deno.test("a click while a raw request is unsettled makes no second request", async () => {
  let reject = null;
  await withFakeDom(() =>
    new Promise((_resolve, r) => {
      reject = r;
    }), async (dom) => {
    cvar.Cvar_Set("in_rawmouse", "1");
    click(dom);
    click(dom);
    assertEqual(dom.requests.join(","), RAW, "one request while pending");

    reject(new DOMException("refused", "NotAllowedError"));
    await flush();
    dom.doc.fire("pointerlockerror", {});
    click(dom);
    assertEqual(
      dom.requests.join(","),
      RAW + "," + RAW,
      "settled: the next click asks again",
    );
    assertEqual(dom.fullscreen(), 0, "the refusal counted once");
  });
});

function makeEventTarget() {
  const listeners = new Map();
  return {
    listeners: listeners,
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    removeEventListener(type, listener) {
      if (listeners.get(type) === listener) listeners.delete(type);
    },
  };
}

Deno.test("mouse input uses the registered sensitivity cvar", () => {
  let registered = cvar.Cvar_FindVar("sensitivity");
  if (registered === null) {
    cvar.Cvar_RegisterVariable(sensitivity);
    registered = cvar.Cvar_FindVar("sensitivity");
  }
  assertEqual(registered, sensitivity, "registered sensitivity binding");

  const oldDocumentDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "document",
  );
  const oldSensitivity = sensitivity.string;
  const documentTarget = makeEventTarget();
  const inputTarget = makeEventTarget();
  documentTarget.body = inputTarget;
  documentTarget.pointerLockElement = null;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: documentTarget,
  });

  try {
    cvar.Cvar_Set("sensitivity", "7");
    input.IN_Init(inputTarget);
    documentTarget.pointerLockElement = inputTarget;
    documentTarget.listeners.get("pointerlockchange")();
    inputTarget.listeners.get("mousemove")({ movementX: 2, movementY: -1 });

    const movement = input.IN_MouseMove();
    assertEqual(movement.mx, 14, "horizontal mouse sensitivity");
    assertEqual(movement.my, -7, "vertical mouse sensitivity");
  } finally {
    input.IN_Shutdown();
    cvar.Cvar_Set("sensitivity", oldSensitivity);
    if (oldDocumentDescriptor === undefined) {
      delete globalThis.document;
    } else {
      Object.defineProperty(globalThis, "document", oldDocumentDescriptor);
    }
  }
});
