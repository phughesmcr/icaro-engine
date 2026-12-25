// web_input.ts: raw mouse pointer lock (unadjustedMovement, its retry and the
// fullscreen fallback) and the browser input handlers.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
import { makeInputDom, withInputDom } from "../../support/fake_input_dom.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const cmd = await import("../../../src/console/cmd.ts");
const cvar = await import("../../../src/console/cvar.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
const input = {
  ...await import("../../../src/platform/browser/web_input.ts"),
  ...await import("../../../src/platform/browser/input/mouse.ts"),
};
const { sensitivity } = await import("../../../src/client/connection.ts");
const { wireInput } = await import("../../../src/wire/client.ts");
wireInput(null);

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

cmd.cbufInit();

cmd.cmdInit();

// Installs a fake DOM, runs inInit, then fn( dom, requests ); requests
// records the options of each requestPointerLock call. lockResult( options )
// returns what requestPointerLock returns.
async function withFakeDom(lockResult, fn) {
  const dom = makeInputDom();
  const { document: doc, window: win, body } = dom;
  let fullscreenRequests = 0;
  doc.documentElement = {
    requestFullscreen() {
      fullscreenRequests++;
      return Promise.resolve();
    },
  };

  const requests = [];
  body.requestPointerLock = (options) => {
    requests.push(options === undefined ? "plain" : JSON.stringify(options));
    return lockResult(options);
  };

  const oldRaw = cvar.cvarFindVar("in_rawmouse")?.string ?? null;

  try {
    await withInputDom(input, async () => {
      keyState.keyDest = keyCodes.key_game;
      await fn({
        doc,
        body,
        win,
        requests,
        fullscreen: () => fullscreenRequests,
      });
    }, { dom });
  } finally {
    if (oldRaw !== null) cvar.cvarSet("in_rawmouse", oldRaw);
    cmd.cbufExecute();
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
    const v = cvar.cvarFindVar("in_rawmouse");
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
    cvar.cvarSet("in_rawmouse", "1");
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
      cvar.cvarSet("in_rawmouse", "1");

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
      cvar.cvarSet("in_rawmouse", "1");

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
      cvar.cvarSet("in_rawmouse", "1");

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
    cvar.cvarSet("in_rawmouse", "1");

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
    cvar.cvarSet("in_rawmouse", "1");
    click(dom);
    click(dom);
    assertEqual(
      dom.requests.join(","),
      RAW + ",plain,plain",
      "throw: retried plain, then plain only",
    );
  });

  await withFakeDom(() => undefined, (dom) => {
    cvar.cvarSet("in_rawmouse", "1");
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
    cvar.cvarSet("in_rawmouse", "1");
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
    cvar.cvarSet("in_rawmouse", "1");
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

Deno.test("mouse input reads cl_main's sensitivity cvar", () => {
  // clInit registers it in the game
  if (cvar.cvarFindVar("sensitivity") === null) {
    cvar.cvarRegisterVariable(sensitivity);
  }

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
    cvar.cvarSet("sensitivity", "7");
    input.inInit(inputTarget);
    documentTarget.pointerLockElement = inputTarget;
    documentTarget.listeners.get("pointerlockchange")();
    inputTarget.listeners.get("mousemove")({ movementX: 2, movementY: -1 });

    const movement = input.inMouseMove();
    assertEqual(movement.mx, 14, "horizontal mouse sensitivity");
    assertEqual(movement.my, -7, "vertical mouse sensitivity");
  } finally {
    input.inShutdown();
    cvar.cvarSet("sensitivity", oldSensitivity);
    if (oldDocumentDescriptor === undefined) {
      delete globalThis.document;
    } else {
      Object.defineProperty(globalThis, "document", oldDocumentDescriptor);
    }
  }
});
