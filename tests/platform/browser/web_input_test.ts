// Input handling tests for web_input.ts / touch.ts (port-review IN-1, IN-2, IN-4, IN-5)
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";
import {
  makeElement,
  makeInputDom,
  withInputDom,
} from "../../support/fake_input_dom.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import { touchPort } from "../../../src/platform/ports/touch_port.ts";
import { inWebPort } from "../../../src/platform/ports/in_web_port.ts";
import {
  K_ABUTTON,
  K_INS,
  K_LTHUMB,
  K_PAUSE,
  K_SPACE,
} from "../../../src/platform/key_codes.ts";
import { keyLineString } from "../../../src/console/keys/tables.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");

const cmd = await import("../../../src/console/cmd.ts");
const keys = await import("../../../src/console/keys/keys.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
const cl_input = await import("../../../src/client/input.ts");
const cl_shared = await import("../../../src/client/cvars.ts");
const input = {
  ...await import("../../../src/platform/browser/web_input.ts"),
  ...await import("../../../src/platform/browser/input/keyboard.ts"),
  ...await import("../../../src/platform/browser/input/mouse.ts"),
  ...await import("../../../src/platform/browser/input/xr_controls.ts"),
};
const { keyStringToKeynum } = await import(
  "../../../src/console/keys/tables.ts"
);
const touch = await import("../../../src/platform/browser/touch/touch.ts");
const webxr = await import("../../../src/platform/browser/webxr.ts");
const { fingers, pointerEvent } = await import("../../support/touch_input.ts");
const sound = await import("../../../src/audio/output.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../../src/wire/server.ts"
);
wireServerPorts({ ...noClientPorts, audio: sound.audioOutputPorts });
const { wireInput } = await import("../../../src/wire/client.ts");
wireInput(null);
// The drivers this file loads, as a root's compose installs them
const { inputDriverDefaults, inputDriverInstall } = await import(
  "../../../src/platform/ports/input_port.ts"
);
const { inWebDriver } = await import(
  "../../../src/platform/browser/web_input.ts"
);
const { touchDriver } = await import(
  "../../../src/platform/browser/touch/touch.ts"
);
inputDriverInstall({ ...inputDriverDefaults, ...inWebDriver, ...touchDriver });
const { vidDriverInstall } = await import("../../../src/platform/vid_state.ts");
const { videoDriver } = await import("../../../src/platform/browser/video.ts");
vidDriverInstall(videoDriver);
const { vidXRInstall } = await import("../../../src/platform/vid_state.ts");
const { webxrDriver } = await import("../../../src/platform/browser/webxr.ts");
vidXRInstall(webxrDriver);
const { soundState } = sound;

function makeEvent(props) {
  const event = {
    code: "",
    key: "",
    repeat: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    target: null,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  return Object.assign(event, props);
}

// Records +test/-test button commands executed through the command buffer
const executed = [];
let commandsRegistered = false;

function registerTestCommands() {
  if (commandsRegistered) return;
  commandsRegistered = true;
  cmd.cbufInit();
  for (const name of ["ta", "tb", "tc"]) {
    cmd.cmdAddCommand("+" + name, () => executed.push("+" + name));
    cmd.cmdAddCommand("-" + name, () => executed.push("-" + name));
  }
}

function run() {
  cmd.cbufExecute();
  const out = executed.slice();
  executed.length = 0;
  return out;
}

// One fake DOM for the whole file: touch.ts creates its UI only once per module
const dom = makeInputDom();
const { window: windowTarget, body } = dom;

// Runs fn( dom ) on that page between inInit and inShutdown
function withFakeDom(fn) {
  registerTestCommands();
  return withInputDom(input, (page) => {
    run();
    return fn(page);
  }, { dom });
}

function bind(key, binding) {
  keys.keySetBinding(
    typeof key === "string" ? key.charCodeAt(0) : key,
    binding,
  );
}

function unbindAll() {
  for (let i = 0; i < keyCodes.KEY_COUNT; i++) keys.keySetBinding(i, "");
}

Deno.test("punctuation binds go by the key's place, with or without Shift", () => {
  withFakeDom((dom) => {
    unbindAll();
    bind(",", "+ta");
    bind(";", "+tb");
    bind("/", "+tc");

    // Shift+, makes '<' and Shift+; makes ':' but the keys stay ',' and ';'
    dom.document.fire(
      "keydown",
      makeEvent({ code: "Comma", key: "<", shiftKey: true }),
    );
    // the key comes up after Shift did
    dom.document.fire("keyup", makeEvent({ code: "Comma", key: "," }));
    assertEqual(run().join(","), "+ta,-ta", "Shift+, is ,");

    dom.document.fire(
      "keydown",
      makeEvent({ code: "Semicolon", key: ":", shiftKey: true }),
    );
    dom.document.fire("keyup", makeEvent({ code: "Semicolon", key: ";" }));
    assertEqual(run().join(","), "+tb,-tb", "Shift+; is ;");

    // Another layout: '/' sits on Shift+7 of a German one, but the key is Slash
    dom.document.fire(
      "keydown",
      makeEvent({ code: "Slash", key: "_", shiftKey: true }),
    );
    dom.document.fire("keyup", makeEvent({ code: "Slash", key: "-" }));
    assertEqual(run().join(","), "+tc,-tc", "Slash by place");

    // QuakeSpasm: NONUSBACKSLASH is '\\'
    unbindAll();
    bind("\\", "+ta");
    dom.document.fire(
      "keydown",
      makeEvent({ code: "IntlBackslash", key: "<" }),
    );
    dom.document.fire("keyup", makeEvent({ code: "IntlBackslash", key: "<" }));
    assertEqual(run().join(","), "+ta,-ta", "IntlBackslash");

    unbindAll();
  });
});

Deno.test("a key press carries the character the layout typed, apart from its place", () => {
  withFakeDom((dom) => {
    unbindAll();
    const saved = inWebPort.keyEvent;
    const menuBindGrab = inWebPort.menuBindGrab;
    const seen = [];
    inWebPort.keyEvent = (key, down, text) => {
      if (down) seen.push([key, text]);
    };
    const press = (props) => {
      dom.document.fire("keydown", makeEvent(props));
      dom.document.fire("keyup", makeEvent({ code: props.code }));
    };
    try {
      // AZERTY: the key in the Q place types 'a'; Shift+Digit0 types '0'
      press({ code: "KeyQ", key: "a" });
      press({ code: "Digit0", key: "0", shiftKey: true });
      press({ code: "KeyA", key: "A", shiftKey: true });
      assertEqual(
        JSON.stringify(seen.splice(0)),
        JSON.stringify([[113, 97], [48, 48], [97, 65]]),
        "layout characters",
      );

      // Dvorak: the comma place types 'w'; a character outside ASCII types nothing
      press({ code: "Comma", key: "w" });
      press({ code: "Digit2", key: "é" });
      press({ code: "BracketLeft", key: "Dead" });
      assertEqual(
        JSON.stringify(seen.splice(0)),
        JSON.stringify([[44, 119], [50, 0], [91, 0]]),
        "other layouts",
      );

      // AltGr (Ctrl+Alt on Windows) types '@' on a German layout
      press({
        code: "KeyQ",
        key: "@",
        ctrlKey: true,
        altKey: true,
        getModifierState: (m) => m === "AltGraph",
      });
      // Ctrl, Alt and Cmd chords, and named keys, leave it to the key
      press({ code: "KeyV", key: "v", ctrlKey: true });
      press({ code: "ArrowUp", key: "ArrowUp" });
      assertEqual(
        JSON.stringify(seen.splice(0)),
        JSON.stringify([[113, 64], [118, null], [128, null]]),
        "AltGr types, chords and named keys do not",
      );

      // Binding in the Keys menu takes the key's place
      inWebPort.menuBindGrab = () => true;
      press({ code: "Comma", key: "<", shiftKey: true });
      assertEqual(
        JSON.stringify(seen.splice(0)),
        JSON.stringify([[44, 44]]),
        "the key being bound",
      );
    } finally {
      inWebPort.keyEvent = saved;
      inWebPort.menuBindGrab = menuBindGrab;
    }
  });
});

Deno.test("numpad and non-ASCII keys map without aliasing special keys", () => {
  withFakeDom((dom) => {
    unbindAll();
    bind(keyCodes.K_UPARROW, "+ta");
    bind(K_PAUSE, "+tb");
    bind(";", "+tc");

    // Numpad 8 is KP_UPARROW; unbound, it is the up arrow (vid_win.c scantokey)
    const numpad8 = () => {
      dom.document.fire("keydown", makeEvent({ code: "Numpad8", key: "8" }));
      dom.document.fire("keyup", makeEvent({ code: "Numpad8", key: "8" }));
    };
    numpad8();
    assertEqual(run().join(","), "+ta,-ta", "numpad 8");
    bind(keyCodes.K_KP_UPARROW, "+tb");
    numpad8();
    assertEqual(run().join(","), "+tb,-tb", "numpad 8 bound as KP_UPARROW");

    // 'ÿ' is 255 = K_PAUSE; it must not press pause
    dom.document.fire("keydown", makeEvent({ code: "IntlRo", key: "ÿ" }));
    dom.document.fire("keyup", makeEvent({ code: "IntlRo", key: "ÿ" }));
    assertEqual(run().join(","), "", "non-ASCII key without a US fallback");

    // German 'ö' sits on the Semicolon key: falls back to ';'
    dom.document.fire("keydown", makeEvent({ code: "Semicolon", key: "ö" }));
    dom.document.fire("keyup", makeEvent({ code: "Semicolon", key: "ö" }));
    assertEqual(
      run().join(","),
      "+tc,-tc",
      "non-ASCII key on a punctuation key",
    );

    unbindAll();
  });
});

Deno.test("blur, hidden page and Meta release held keys and mouse buttons", () => {
  withFakeDom((dom) => {
    unbindAll();
    bind("w", "+ta");
    bind(keyCodes.K_MOUSE1, "+tb");

    // blur
    dom.document.fire("keydown", makeEvent({ code: "KeyW", key: "w" }));
    dom.window.fire("blur", {});
    // vid_win.c ClearAllStates sends an up event for every key; Key_Event
    // drops the stray ones (Ironwail), so unpressed MOUSE1 sends no -tb
    assertEqual(run().join(","), "+ta,-ta", "blur releases W");

    // visibilitychange to hidden
    dom.document.fire("keydown", makeEvent({ code: "KeyW", key: "w" }));
    dom.document.visibilityState = "hidden";
    dom.document.fire("visibilitychange", {});
    dom.document.visibilityState = "visible";
    assertEqual(run().join(","), "+ta,-ta", "hidden page releases W");

    // Meta down (macOS drops keyups while Cmd is held)
    dom.document.fire("keydown", makeEvent({ code: "KeyW", key: "w" }));
    dom.document.fire(
      "keydown",
      makeEvent({ code: "MetaLeft", key: "Meta", metaKey: true }),
    );
    dom.document.fire(
      "keydown",
      makeEvent({ code: "KeyS", key: "s", metaKey: true }),
    );
    assertEqual(
      run().join(","),
      "+ta,-ta",
      "Meta releases W, Cmd+S does not reach the game",
    );

    // Mouse button released outside the canvas (mouseup on window)
    dom.body.fire("mousedown", makeEvent({ button: 0 }));
    dom.window.fire("mouseup", makeEvent({ button: 0 }));
    assertEqual(run().join(","), "+tb,-tb", "mouseup on window");

    unbindAll();
  });
});

Deno.test("pointer lock loss releases held keys", () => {
  withFakeDom((dom) => {
    unbindAll();
    bind("w", "+ta");

    dom.document.pointerLockElement = dom.body;
    dom.document.fire("pointerlockchange", {});
    dom.document.fire("keydown", makeEvent({ code: "KeyW", key: "w" }));
    // pointer lock loss in game sends Escape (opens the menu); keep it out of the menu code
    keyState.keyDest = keyCodes.key_console;
    dom.document.pointerLockElement = null;
    dom.document.fire("pointerlockchange", {});
    keyState.keyDest = keyCodes.key_game;
    assertEqual(run().join(","), "+ta,-ta", "lock loss releases W");

    unbindAll();
  });
});

Deno.test("Cmd sends COMMAND, and with it bound plays like any other key", () => {
  withFakeDom((dom) => {
    unbindAll();
    bind("w", "+ta");
    bind("s", "+tb");
    const meta = (type) =>
      dom.document.fire(
        type,
        makeEvent({ code: "MetaLeft", key: "Meta", metaKey: true }),
      );
    const cmdS = () => makeEvent({ code: "KeyS", key: "s", metaKey: true });

    dom.document.pointerLockElement = dom.body;
    dom.document.fire("pointerlockchange", {});
    keyState.keyDest = keyCodes.key_game;
    bind(keyStringToKeynum("COMMAND"), "+tc");

    dom.document.fire("keydown", makeEvent({ code: "KeyW", key: "w" }));
    meta("keydown");
    const down = cmdS();
    dom.document.fire("keydown", down);
    assertEqual(run().join(","), "+ta,+tc,+tb", "W stays down, Cmd+S plays");
    assert(down.defaultPrevented, "Cmd+S saves no page");
    // macOS sends no keyup for S while Cmd is down
    meta("keyup");
    assertEqual(run().sort().join(","), "-ta,-tb,-tc", "all released");

    dom.document.pointerLockElement = null;
    keyState.keyDest = keyCodes.key_console;
    dom.document.fire("pointerlockchange", {});
    keyState.keyDest = keyCodes.key_game;
    run();
    meta("keydown");
    dom.document.fire("keydown", cmdS());
    meta("keyup");
    assertEqual(run().join(","), "+tc,-tc", "unlocked: Cmd+S is the browser's");

    unbindAll();
  });
});

Deno.test("browser default actions", () => {
  withFakeDom((dom) => {
    unbindAll();

    const cases = [
      [
        { code: "KeyS", key: "s", ctrlKey: true },
        false,
        "Ctrl+S without pointer lock",
      ],
      [{ code: "F5", key: "F5" }, true, "F5"],
      [{ code: "Slash", key: "/" }, true, "/ (Firefox quick find)"],
      [{ code: "Escape", key: "Escape" }, false, "Escape"],
      [{ code: "F12", key: "F12" }, false, "F12"],
      [
        { code: "KeyI", key: "I", ctrlKey: true, shiftKey: true },
        false,
        "Ctrl+Shift+I",
      ],
      [
        { code: "KeyI", key: "i", metaKey: true, altKey: true },
        false,
        "Cmd+Opt+I",
      ],
      [
        { code: "KeyR", key: "r", metaKey: true },
        false,
        "Cmd+R without pointer lock",
      ],
    ];

    for (const [props, expected, label] of cases) {
      const down = makeEvent(props);
      dom.document.fire("keydown", down);
      dom.document.fire("keyup", makeEvent(props));
      assertEqual(down.defaultPrevented, expected, label);
    }

    // In game with pointer lock the game owns Ctrl/Alt chords
    keyState.keyDest = keyCodes.key_game;
    dom.document.pointerLockElement = dom.body;
    dom.document.fire("pointerlockchange", {});
    const owned = [
      [{ code: "KeyS", key: "s", ctrlKey: true }, true, "Ctrl+S in game"],
      [{ code: "KeyF", key: "f", ctrlKey: true }, true, "Ctrl+F in game"],
      [{ code: "KeyW", key: "w", ctrlKey: true }, true, "Ctrl+W in game"],
      [{ code: "KeyD", key: "d", altKey: true }, true, "Alt+D in game"],
      [{ code: "AltLeft", key: "Alt" }, true, "Alt alone (Firefox menu bar)"],
      [
        { code: "F13", key: "F13", ctrlKey: true },
        false,
        "Ctrl chord on an unmapped key",
      ],
      [
        { code: "KeyI", key: "I", ctrlKey: true, shiftKey: true },
        false,
        "Ctrl+Shift+I in game",
      ],
    ];
    for (const [props, expected, label] of owned) {
      const down = makeEvent(props);
      dom.document.fire("keydown", down);
      dom.document.fire("keyup", makeEvent(props));
      assertEqual(down.defaultPrevented, expected, label);
    }

    // In the menu or console the browser keeps its Ctrl/Alt shortcuts
    keyState.keyDest = keyCodes.key_console;
    for (
      const props of [{ code: "KeyR", key: "r", ctrlKey: true }, {
        code: "ArrowLeft",
        key: "ArrowLeft",
        altKey: true,
      }]
    ) {
      const down = makeEvent(props);
      dom.document.fire("keydown", down);
      dom.document.fire("keyup", makeEvent(props));
      assertEqual(
        down.defaultPrevented,
        false,
        "chord outside the game: " + props.code,
      );
    }

    // ...but the game still receives the chord when the key is bound
    keyState.keyDest = keyCodes.key_game;
    bind("w", "+ta");
    run();
    dom.document.fire(
      "keydown",
      makeEvent({ code: "KeyW", key: "w", ctrlKey: true }),
    );
    dom.document.fire(
      "keyup",
      makeEvent({ code: "KeyW", key: "w", ctrlKey: true }),
    );
    assertEqual(run().join(","), "+ta,-ta", "Ctrl+W reaches the game");
    unbindAll();

    keyState.keyDest = keyCodes.key_console;
    dom.document.pointerLockElement = null;
    dom.document.fire("pointerlockchange", {});
    keyState.keyDest = keyCodes.key_game;
    run();

    const wheel = makeEvent({ deltaY: 1 });
    dom.body.fire("wheel", wheel);
    assertEqual(wheel.defaultPrevented, true, "wheel");

    const back = makeEvent({ button: 3 });
    dom.body.fire("mousedown", back);
    assertEqual(back.defaultPrevented, true, "mouse back button down");
    const backUp = makeEvent({ button: 3 });
    dom.window.fire("mouseup", backUp);
    assertEqual(backUp.defaultPrevented, true, "mouse back button up");

    run();
  });
});

Deno.test("a focused page button gets Tab, Enter and Space unless the game owns the keyboard", () => {
  withFakeDom((dom) => {
    unbindAll();
    bind(" ", "+ta");
    run();
    keyState.keyDest = keyCodes.key_game;
    const space = { code: "Space", key: " ", target: makeElement("BUTTON") };

    for (const code of ["Space", "Tab", "Enter"]) {
      const down = makeEvent({ ...space, code, key: code });
      dom.document.fire("keydown", down);
      assertEqual(down.defaultPrevented, false, code + " on a button");
    }
    assertEqual(run().join(","), "", "not sent to the game");

    // Pressed in the game, released after focus moved to a button
    dom.document.fire("keydown", makeEvent({ code: "Space", key: " " }));
    dom.document.fire("keyup", makeEvent(space));
    assertEqual(run().join(","), "+ta,-ta", "held key is released");

    keyState.keyDest = keyCodes.key_game;
    dom.document.pointerLockElement = dom.body;
    dom.document.fire("pointerlockchange", {});
    const locked = makeEvent(space);
    dom.document.fire("keydown", locked);
    dom.document.fire("keyup", makeEvent(space));
    assertEqual(locked.defaultPrevented, true, "Space with pointer lock");
    assertEqual(run().join(","), "+ta,-ta", "reaches the game");

    keyState.keyDest = keyCodes.key_console;
    dom.document.pointerLockElement = null;
    dom.document.fire("pointerlockchange", {});
    keyState.keyDest = keyCodes.key_game;
    unbindAll();
    run();
  });
});

Deno.test("a phone with a stylus counts as touch-first, a tablet with a trackpad doesn't", () => {
  withFakeDom(() => {
    const attached = new Set(["(pointer: coarse)", "(any-pointer: fine)"]);
    // withFakeDom restores the real one
    Object.defineProperty(globalThis, "matchMedia", {
      configurable: true,
      value: (q) => ({ matches: attached.has(q) }),
    });
    assertEqual(touch.touchIsMobile(), true, "stylus phone");

    attached.add("(any-hover: hover)");
    assertEqual(touch.touchIsMobile(), false, "trackpad");
  });
});

Deno.test("touchscreen laptop starts with the mouse and switches per pointer", () => {
  withFakeDom((dom) => {
    assertEqual(
      touch.touchIsMobile(),
      false,
      "coarse + fine pointer is not mobile",
    );
    assertEqual(input.inIsMobile(), false, "starts in mouse mode");

    dom.document.fire("pointerdown", { pointerType: "touch" });
    assertEqual(input.inIsMobile(), true, "touch switches to touch controls");

    dom.document.fire("pointermove", {
      pointerType: "mouse",
      movementX: 0,
      movementY: 0,
    });
    assertEqual(
      input.inIsMobile(),
      true,
      "a mouse event without movement does not switch",
    );

    dom.document.fire("pointermove", {
      pointerType: "mouse",
      movementX: 3,
      movementY: 0,
    });
    assertEqual(input.inIsMobile(), false, "mouse movement switches back");
  });
});

// The menu needs the surface size to map a point to its 320x200 space. The
// web_input.ts shims once dropped it, so the menu got
// y / undefined = NaN and the main-menu cursor broke on any hover or click.
Deno.test("menu mouse and touch positions reach the menu with the surface size", () => {
  const calls = [];
  const saved = {
    mMousemove: inWebPort.mMousemove,
    mMouseButton: inWebPort.mMouseButton,
    mTouchInput: inWebPort.mTouchInput,
  };
  Object.assign(inWebPort, {
    mMousemove: (...args) => calls.push(["move", ...args]),
    mMouseButton: (...args) => calls.push(["button", ...args]),
    mTouchInput: (...args) => calls.push(["tap", ...args]),
  });
  const savedDest = keyState.keyDest;
  try {
    withFakeDom((dom) => {
      unbindAll();
      keyState.keyDest = keyCodes.key_menu;
      dom.body.fire("mousemove", makeEvent({ clientX: 100, clientY: 50 }));
      dom.body.fire(
        "mousedown",
        makeEvent({ button: 0, clientX: 120, clientY: 60 }),
      );
      dom.window.fire(
        "mouseup",
        makeEvent({ button: 0, clientX: 120, clientY: 60 }),
      );
      assertEqual(
        JSON.stringify(calls),
        '[["move",100,50,640,480],["button",120,60,640,480]]',
        "mouse move and click carry the 640x480 surface size",
      );

      // A finger tap goes through the callback inInit installs
      calls.length = 0;
      dom.document.fire("pointerdown", { pointerType: "touch" });
      touch.touchShowMenu();
      const overlay = byId("touch-menu-controls");
      overlay.fire("pointerdown", pointerEvent("pointerdown", 1, 110, 70));
      overlay.fire("pointerup", pointerEvent("pointerup", 1, 110, 70));
      assertEqual(
        JSON.stringify(calls),
        '[["tap",110,70,640,480]]',
        "a menu tap carries the surface size",
      );

      // A drag sends arrow keys, except while a key is awaited: it ends that
      const { keyEvent, menuBindGrab } = { ...inWebPort };
      const pressed = [];
      const touchKeys = { ...touchPort };
      Object.assign(inWebPort, { menuBindGrab: () => true });
      Object.assign(touchPort, {
        keyEvent: (key, down) => down && pressed.push(key),
      });
      try {
        overlay.fire("pointerdown", pointerEvent("pointerdown", 2, 110, 70));
        overlay.fire("pointermove", pointerEvent("pointermove", 2, 110, 270));
        overlay.fire("pointerup", pointerEvent("pointerup", 2, 110, 270));
      } finally {
        Object.assign(inWebPort, { keyEvent, menuBindGrab });
        Object.assign(touchPort, touchKeys);
      }
      assertEqual(pressed.join(), String(keyCodes.K_ESCAPE), "only Escape");
      touch.touchHideMenu();
      dom.document.fire("pointermove", {
        pointerType: "mouse",
        movementX: 3,
        movementY: 0,
      });
      run();
    });
  } finally {
    Object.assign(inWebPort, saved);
    keyState.keyDest = savedDest;
  }
});

// A program that holds the cursor (setcursormode) is told where it is, in the
// pointer's CSS pixels on the surface, and the game does not look with it
Deno.test("a client program holding the cursor gets its position on the surface", () => {
  const calls = [];
  const saved = {
    csqcMouse: inWebPort.csqcMouse,
    csqcCursor: inWebPort.csqcCursor,
  };
  const savedDest = keyState.keyDest;
  let cursor = true;
  Object.assign(inWebPort, {
    csqcMouse: (...args) => {
      calls.push(args);
      return false;
    },
    csqcCursor: () => cursor,
  });
  try {
    withFakeDom((dom) => {
      keyState.keyDest = keyCodes.key_game;
      dom.body.fire("mousemove", makeEvent({ clientX: 100, clientY: 50 }));
      assertEqual(
        JSON.stringify(calls),
        "[[3,100,50,640,480]]",
        "CSIE_MOUSEABS with the surface's size",
      );
      calls.length = 0;
      cursor = false;
      dom.body.fire("mousemove", makeEvent({ clientX: 100, clientY: 50 }));
      assertEqual(calls.length, 0, "nothing once the program lets go");
    });
  } finally {
    Object.assign(inWebPort, saved);
    keyState.keyDest = savedDest;
  }
});

// Like a finger, a click tells the program where it is first: the pointer may
// not have moved since its last position (a menu that opened under it)
Deno.test("a click on a client program's cursor sends its place, then the key", () => {
  const calls = [];
  const saved = {
    csqcMouse: inWebPort.csqcMouse,
    csqcCursor: inWebPort.csqcCursor,
  };
  const savedDest = keyState.keyDest;
  let cursor = true;
  Object.assign(inWebPort, {
    csqcMouse: (...args) => {
      // the key is not queued yet
      calls.push([args.join(","), run().join(",")]);
      return false;
    },
    csqcCursor: () => cursor,
  });
  try {
    withFakeDom((dom) => {
      unbindAll();
      bind(keyCodes.K_MOUSE1, "+ta");
      keyState.keyDest = keyCodes.key_game;
      dom.body.fire(
        "mousedown",
        makeEvent({ button: 0, clientX: 100, clientY: 50 }),
      );
      assertEqual(
        JSON.stringify(calls),
        '[["3,100,50,640,480",""]]',
        "place first",
      );
      assertEqual(run().join(","), "+ta", "then the key");
      dom.window.fire("mouseup", makeEvent({ button: 0 }));
      run();
      assertEqual(calls.length, 1, "release sends no place");

      calls.length = 0;
      cursor = false;
      dom.body.fire(
        "mousedown",
        makeEvent({ button: 0, clientX: 100, clientY: 50 }),
      );
      assertEqual(calls.length, 0, "no program holds the cursor");
      assertEqual(run().join(","), "+ta", "the key still goes");
      dom.window.fire("mouseup", makeEvent({ button: 0 }));
      run();

      cursor = true;
      dom.document.pointerLockElement = dom.body;
      dom.document.fire("pointerlockchange", {});
      dom.body.fire(
        "mousedown",
        makeEvent({ button: 0, clientX: 100, clientY: 50 }),
      );
      assertEqual(calls.length, 0, "pointer locked");
      dom.window.fire("mouseup", makeEvent({ button: 0 }));
      keyState.keyDest = keyCodes.key_console;
      dom.document.pointerLockElement = null;
      dom.document.fire("pointerlockchange", {});
      keyState.keyDest = keyCodes.key_game;
      run();
      unbindAll();
    });
  } finally {
    Object.assign(inWebPort, saved);
    keyState.keyDest = savedDest;
  }
});

// The sv_autoload 1 prompt comes up over a game, where only the menu overlay
// delivers a tap on YES / NO
Deno.test("touch: a yes/no prompt over the game gets the menu overlay", () => {
  const saved = { keyModalActive: inWebPort.keyModalActive };
  const savedDest = keyState.keyDest;
  try {
    Object.assign(inWebPort, { keyModalActive: () => true });
    withFakeDom((dom) => {
      keyState.keyDest = keyCodes.key_game;
      dom.document.fire("pointerdown", { pointerType: "touch" });
      input.inUpdateTouch();
      assertEqual(
        byId("touch-menu-controls").style.display,
        "block",
        "overlay",
      );
      touch.touchHideMenu();
      dom.document.fire("pointermove", {
        pointerType: "mouse",
        movementX: 3,
        movementY: 0,
      });
      run();
    });
  } finally {
    Object.assign(inWebPort, saved);
    keyState.keyDest = savedDest;
  }
});

// Finds an element by id in the fake DOM
function byId(id, root = body) {
  for (const c of root.children) {
    if (c.id === id) return c;
    const found = byId(id, c);
    if (found) return found;
  }

  return null;
}

Deno.test("Touch_Disable releases FIRE/JUMP; joystick deadzone and run threshold", () => {
  withFakeDom(() => {
    touch.touchInit(document.body);
    touch.touchEnable();

    const touched = fingers(body);
    cl_input.inAttack.state = 0;
    cl_input.inJump.state = 0;
    touched.downOn(1, "touch-fire");
    touched.downOn(2, "touch-jump");
    assertEqual(cl_input.inAttack.state & 1, 1, "FIRE held");
    assertEqual(cl_input.inJump.state & 1, 1, "JUMP held");

    // The stick's knob offset, as a fraction of the radius
    touch.touchSetJoystick(0, -0.1);
    let move = touch.touchGetMoveInput();
    assertEqual(move.forward, 0, "deadzone forward");
    assertEqual(move.run, false, "deadzone run");

    // Half deflection: walking, rescaled past the deadzone
    touch.touchSetJoystick(0, -0.5);
    move = touch.touchGetMoveInput();
    assertEqual(
      Math.abs(move.forward - (0.5 - 0.15) / 0.75) < 1e-9,
      true,
      "half deflection",
    );
    assertEqual(move.run, false, "half deflection walks");

    // Full deflection backwards: running
    touch.touchSetJoystick(0, 1);
    move = touch.touchGetMoveInput();
    assertEqual(move.forward, -1, "full deflection backwards");
    assertEqual(move.run, true, "full deflection runs");

    touch.touchDisable();
    assertEqual(cl_input.inAttack.state & 1, 0, "FIRE released");
    assertEqual(cl_input.inJump.state & 1, 0, "JUMP released");
    assertEqual(touch.touchGetMoveInput().forward, 0, "joystick reset");

    cl_input.inAttack.state = 0;
    cl_input.inJump.state = 0;
  });
});

Deno.test("touch: look curve scales with screen size and drag speed", () => {
  const near = (a, b, m) =>
    assertEqual(Math.abs(a - b) < 1e-9, true, `${m}: ${a} vs ${b}`);

  // Phones (short side up to LOOK_SCREEN_REF) are unchanged; bigger screens
  // turn as far per screen fraction
  near(touch.touchLookScreenScale(844, 390), 1, "phone");
  near(touch.touchLookScreenScale(932, 430), 1, "largest phone");
  near(
    touch.touchLookScreenScale(1180, 820),
    820 / touch.LOOK_SCREEN_REF,
    "tablet",
  );
  near(
    touch.touchLookScreenScale(3840, 2160),
    touch.LOOK_SCREEN_MAX,
    "capped",
  );

  // Acceleration: off is 1; speed adds accel * speed / LOOK_ACCEL_SPEED,
  // up to LOOK_ACCEL_MAX; a zero or missing gap counts as the shortest
  near(touch.touchLookGain(100, 0, 0.01, 0), 1, "off");
  near(touch.touchLookGain(3, 4, 0.01, 1), 1.5, "500 px/s at 1");
  near(touch.touchLookGain(3, 4, 0.01, 2), 2, "500 px/s at 2");
  near(touch.touchLookGain(500, 0, 0.01, 1), touch.LOOK_ACCEL_MAX, "capped");
  near(touch.touchLookGain(4, 0, 0, 1), 2, "zero gap");
  near(touch.touchLookGain(4, 0, undefined, 1), 2, "missing timestamp");

  // Wired into drag look: a touch-first 1024x768 screen (a tablet), accel 1
  const accel = touch.touch_look_accel.value;
  const screenOn = touch.touch_look_screen.value;
  withFakeDom(() => {
    const saved = [windowTarget.innerWidth, windowTarget.innerHeight];
    windowTarget.innerWidth = 1024;
    windowTarget.innerHeight = 768;
    const desktopMatch = globalThis.matchMedia;
    Object.defineProperty(globalThis, "matchMedia", {
      configurable: true,
      value: (q) => ({ matches: q === "(pointer: coarse)" }),
    });
    try {
      touch.touch_look_accel.value = 1;
      touch.touchInit(document.body);
      touch.touchEnable();
      touch.touchGetLookDelta();
      const touched = fingers(body, 1024, 768);
      const sens = touch.touch_sensitivity.value;
      touched.down(1, 700, 100, { timeStamp: 1000 });
      touched.move(1, 710, 100, { timeStamp: 1020 });
      const scale = 768 / touch.LOOK_SCREEN_REF;
      const gain = 1 + (10 * scale / 0.02) / touch.LOOK_ACCEL_SPEED;
      near(
        touch.touchGetLookDelta().yaw,
        -10 * scale * 0.4 * sens * gain,
        "scaled and accelerated",
      );
      touched.up(1, 710, 100);

      // A drag from FIRE accelerates the same way
      const [fx, fy] = touched.centre("touch-fire");
      touched.down(2, fx, fy, { timeStamp: 2000 });
      touched.move(2, fx + 10, fy, { timeStamp: 2020 });
      near(
        touch.touchGetLookDelta().yaw,
        -10 * scale * 0.4 * sens * gain,
        "FIRE drag scaled and accelerated",
      );
      touched.up(2, fx + 10, fy);

      // touch_look_screen 0, accel 0: per pixel, as before
      touch.touch_look_screen.value = 0;
      touch.touch_look_accel.value = 0;
      touched.down(3, 700, 100, { timeStamp: 3000 });
      touched.move(3, 710, 100, { timeStamp: 3020 });
      near(touch.touchGetLookDelta().yaw, -10 * 0.4 * sens, "per pixel");
      touched.up(3, 710, 100);

      // A desktop touchscreen (a fine pointer too) isn't scaled
      touch.touch_look_screen.value = 1;
      Object.defineProperty(globalThis, "matchMedia", {
        configurable: true,
        value: desktopMatch,
      });
      touched.down(4, 700, 100, { timeStamp: 4000 });
      touched.move(4, 710, 100, { timeStamp: 4020 });
      near(touch.touchGetLookDelta().yaw, -10 * 0.4 * sens, "desktop");
      touched.up(4, 710, 100);
      touch.touchDisable();
    } finally {
      Object.defineProperty(globalThis, "matchMedia", {
        configurable: true,
        value: desktopMatch,
      });
      touch.touch_look_screen.value = screenOn;
      touch.touch_look_accel.value = accel;
      windowTarget.innerWidth = saved[0];
      windowTarget.innerHeight = saved[1];
    }
  });
});

Deno.test("touch: dragging from FIRE aims while it stays held; a second finger keeps it down", () => {
  withFakeDom(() => {
    touch.touchInit(document.body);
    touch.touchEnable();
    touch.touchGetLookDelta();

    const touched = fingers(body);
    const [x, y] = touched.centre("touch-fire");
    const sens = touch.touch_sensitivity.value;

    cl_input.inAttack.state = 0;
    touched.down(1, x, y);
    touched.move(1, x + 10, y - 5);
    const look = touch.touchGetLookDelta();
    assertEqual(
      Math.abs(look.yaw - (-10 * 0.4 * sens)) < 1e-9,
      true,
      "drag right turns right",
    );
    assertEqual(
      Math.abs(look.pitch - (-5 * 0.4 * sens)) < 1e-9,
      true,
      "drag up looks up",
    );
    assertEqual(cl_input.inAttack.state & 1, 1, "still firing while aiming");

    // Second finger on FIRE, first lifts: still held
    touched.down(2, x, y);
    touched.cancel(1);
    assertEqual(cl_input.inAttack.state & 1, 1, "held by the second finger");
    touched.up(2);
    assertEqual(
      cl_input.inAttack.state & 1,
      0,
      "released with the last finger",
    );

    touch.touchDisable();
    cl_input.inAttack.state = 0;
  });
});

Deno.test("touch: weapon buttons queue impulse 10 / 12", () => {
  withFakeDom(() => {
    touch.touchInit(document.body);
    touch.touchEnable();
    const impulses = [];
    cmd.cmdAddCommand("impulse", () => impulses.push(cmd.cmdArgv(1)));

    // WPN▶ cycles on release (a longer hold opens the weapon wheel)
    const touched = fingers(body);
    touched.downOn(1, "touch-weapon-next");
    touched.up(1);
    touched.downOn(2, "touch-weapon-prev");
    run();
    assertEqual(impulses.join(","), "10,12", "next then previous weapon");

    touch.touchDisable();
  });
});

Deno.test("touch: touch_lefthanded mirrors the layout", () => {
  const { string, value } = touch.touch_lefthanded;
  withFakeDom(() => {
    touch.touchInit(document.body);
    const fire = byId("touch-fire");
    const zone = byId("touch-move");
    try {
      touch.touch_lefthanded.string = "0";
      touch.touch_lefthanded.value = 0;
      touch.touchFrame();
      assertEqual(fire.style.left, "", "FIRE on the right");
      assertEqual(zone.style.left, "0", "stick on the left");

      touch.touch_lefthanded.string = "1";
      touch.touch_lefthanded.value = 1;
      touch.touchFrame();
      assertEqual(fire.style.right, "", "FIRE on the left");
      assertEqual(zone.style.right, "0", "stick on the right");
    } finally {
      touch.touch_lefthanded.string = string;
      touch.touch_lefthanded.value = value;
      touch.touchFrame();
    }
  });
});

Deno.test("touch: gyro turns and pitches the view with the phone, however it is held", () => {
  const savedScreen = Object.getOwnPropertyDescriptor(globalThis, "screen");
  const savedDME = Object.getOwnPropertyDescriptor(
    globalThis,
    "DeviceMotionEvent",
  );
  const savedGyro = [touch.touch_gyro.value, touch.touch_gyro.string];
  const orientation = { angle: 0 };
  Object.defineProperty(globalThis, "screen", {
    configurable: true,
    value: { orientation },
  });
  Object.defineProperty(globalThis, "DeviceMotionEvent", {
    configurable: true,
    value: function () {},
  });

  try {
    withFakeDom(() => {
      touch.touchInit(document.body);
      touch.touch_gyro.value = 1;
      touch.touch_gyro.string = "1";
      touch.touchEnable();
      touch.touchGetLookDelta();

      const motion = (t, alpha, beta, gamma) =>
        windowTarget.fire("devicemotion", {
          timeStamp: t,
          rotationRate: { alpha, beta, gamma },
        });

      // Each physical motion, as the rotationRate a phone reports for it: alpha,
      // beta and gamma are the rates about the device's x (short edge), y (long
      // edge) and z (out of the screen) axes, right-handed, however the phone
      // is held. Turning left is about the upright axis of the screen as held,
      // tilting its top edge back (away from the player) is about its
      // horizontal axis, and a steering-wheel roll to the left is about z.
      // Angle 90 holds the device's top edge on the left, 180 at the bottom, 270
      // on the right.
      // Degrees of view per 100 ms: yaw + is left, pitch + is down.
      const motions = [
        // angle, motion, [alpha, beta, gamma], yaw, pitch
        [0, "turn left", [0, 20, 0], 2, 0], // y points up
        [0, "tilt back", [-10, 0, 0], 0, 1], // x points right
        [0, "roll left", [0, 0, 30], 3, 0],
        [90, "turn left", [20, 0, 0], 2, 0], // x points up
        [90, "tilt back", [0, 10, 0], 0, 1], // y points left
        [90, "roll left", [0, 0, 30], 3, 0],
        [180, "turn left", [0, -20, 0], 2, 0], // y points down
        [180, "tilt back", [10, 0, 0], 0, 1], // x points left
        [180, "roll left", [0, 0, 30], 3, 0],
        [270, "turn left", [-20, 0, 0], 2, 0], // x points down
        [270, "tilt back", [0, -10, 0], 0, 1], // y points right
        [270, "roll left", [0, 0, 30], 3, 0],
      ];
      // The first event only sets the clock
      let t = 1000;
      motion(t, 0, 0, 0);
      for (const [angle, name, [alpha, beta, gamma], yaw, pitch] of motions) {
        orientation.angle = angle;
        motion(t += 100, alpha, beta, gamma);
        const look = touch.touchGetLookDelta();
        assertEqual(
          Math.abs(look.yaw - yaw) < 1e-9 &&
            Math.abs(look.pitch - pitch) < 1e-9,
          true,
          `${angle} ${name}: yaw ${look.yaw}, pitch ${look.pitch}`,
        );
      }

      // A long gap is skipped rather than integrated
      motion(5000, 10, 20, 0);
      assertEqual(touch.touchGetLookDelta().yaw, 0, "gap skipped");

      touch.touch_gyro.value = 0;
      touch.touch_gyro.string = "0";
      touch.touchFrame();
      motion(5100, 10, 20, 0);
      assertEqual(
        touch.touchGetLookDelta().yaw,
        0,
        "off when touch_gyro is 0",
      );

      touch.touchDisable();
    });
  } finally {
    [touch.touch_gyro.value, touch.touch_gyro.string] = savedGyro;
    for (
      const [name, desc] of [["screen", savedScreen], [
        "DeviceMotionEvent",
        savedDME,
      ]]
    ) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  }
});

Deno.test("touch: gyro modes turn the view always, while touching or while firing, and restart the smoothing", () => {
  const savedScreen = Object.getOwnPropertyDescriptor(globalThis, "screen");
  const savedDME = Object.getOwnPropertyDescriptor(
    globalThis,
    "DeviceMotionEvent",
  );
  Object.defineProperty(globalThis, "screen", {
    configurable: true,
    value: { orientation: { angle: 0 } },
  });
  Object.defineProperty(globalThis, "DeviceMotionEvent", {
    configurable: true,
    value: function () {},
  });
  const savedGyro = touch.touch_gyro.value;
  const setGyro = (v) => {
    touch.touch_gyro.value = v;
    touch.touch_gyro.string = String(v);
  };

  try {
    withFakeDom(() => {
      touch.touchInit(document.body);
      setGyro(2);
      touch.touchEnable();
      touch.touchGetLookDelta();
      let t = 1000;
      // 20 degrees per second of yaw for 0.1 s: 2 degrees
      const turn = () => {
        t += 100;
        windowTarget.fire("devicemotion", {
          timeStamp: t,
          rotationRate: { alpha: 0, beta: 20, gamma: 0 },
        });
        return touch.touchGetLookDelta().yaw;
      };
      const near = (a, b, m) =>
        assertEqual(Math.abs(a - b) < 1e-9, true, `${m}: ${a}`);
      turn(); // sets the clock

      // 2, touching: only while a finger is on the look area or a hold button
      near(turn(), 0, "touching mode, no finger");
      const touched = fingers(body);
      touched.down(1, 300, 100); // the look area
      near(turn(), 2, "touching mode, finger on the look area");
      touched.up(1);
      near(turn(), 0, "touching mode, finger lifted");
      touched.downOn(2, "touch-jump");
      near(turn(), 2, "touching mode, finger on JUMP");
      touched.up(2);

      // 3, firing: only while FIRE is held
      setGyro(3);
      touched.down(3, 300, 100);
      near(turn(), 0, "firing mode, finger on the look area");
      touched.up(3);
      touched.downOn(4, "touch-fire");
      near(turn(), 2, "firing mode, FIRE held");
      touched.up(4);
      near(turn(), 0, "firing mode, FIRE released");

      // 1, always
      setGyro(1);
      near(turn(), 2, "always");

      // Smoothing restarts from rest when the mode turns the gyro back on,
      // and after a gap: a 0.1 s step at time constant 0.1 s turns
      // 2 * (1 - 1/e)
      const smooth = touch.touch_gyro_smooth.value;
      try {
        touch.touch_gyro_smooth.value = 0.1;
        const smoothed = 2 * (1 - Math.exp(-1));
        setGyro(3);
        turn(); // inactive: the filter is cleared
        setGyro(1);
        near(turn(), smoothed, "smoothing starts from rest");
        t += 1000; // a gap: skipped, and the filter is cleared
        near(turn(), 0, "gap skipped");
        near(turn(), smoothed, "smoothing starts from rest after a gap");
      } finally {
        touch.touch_gyro_smooth.value = smooth;
      }

      setGyro(0);
      touch.touchFrame();
      touch.touchDisable();
    });
  } finally {
    setGyro(savedGyro);
    for (
      const [name, desc] of [["screen", savedScreen], [
        "DeviceMotionEvent",
        savedDME,
      ]]
    ) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  }
});

Deno.test("touch: gyro dead zone tightens slow rates and smoothing lags", () => {
  const f = { x: 0, y: 0, outX: 0, outY: 0 };
  const near = (a, b, m) =>
    assertEqual(Math.abs(a - b) < 1e-9, true, `${m}: ${a} vs ${b}`);

  // off: unchanged
  touch.gyroFilter(f, 3, -4, 0.01, 0, 0);
  near(f.outX, 3, "no filter yaw");
  near(f.outY, -4, "no filter pitch");

  // dead zone 10: speed 5 is scaled by 5 / 10, speed 20 passes
  touch.gyroFilter(f, 3, -4, 0.01, 10, 0);
  near(f.outX, 1.5, "tightened yaw");
  near(f.outY, -2, "tightened pitch");
  touch.gyroFilter(f, 12, -16, 0.01, 10, 0);
  near(f.outX, 12, "fast yaw untouched");
  near(f.outY, -16, "fast pitch untouched");

  // smoothing: a step reaches 1 - 1/e of the way after one time constant
  f.x = 0;
  f.y = 0;
  for (let i = 0; i < 5; i++) touch.gyroFilter(f, 10, 0, 0.01, 0, 0.05);
  near(f.outX, 10 * (1 - Math.exp(-1)), "one time constant");

  for (
    const [mode, aiming, firing, want] of [
      [0, true, true, false],
      [1, false, false, true],
      [2, true, false, true],
      [2, false, true, false],
      [3, true, false, false],
      [3, false, true, true],
    ]
  ) {
    assertEqual(
      touch.gyroModeActive(mode, aiming, firing),
      want,
      `mode ${mode} aiming ${aiming} firing ${firing}`,
    );
  }
});

Deno.test("touch: iOS motion permission is asked once, from a menu tap", async () => {
  const savedScreen = Object.getOwnPropertyDescriptor(globalThis, "screen");
  const savedDME = Object.getOwnPropertyDescriptor(
    globalThis,
    "DeviceMotionEvent",
  );
  let asked = 0;
  const DME = function () {};
  DME.requestPermission = () => {
    asked++;
    return Promise.resolve("granted");
  };
  Object.defineProperty(globalThis, "screen", {
    configurable: true,
    value: { orientation: { angle: 0 } },
  });
  Object.defineProperty(globalThis, "DeviceMotionEvent", {
    configurable: true,
    value: DME,
  });

  try {
    await withFakeDom(async () => {
      touch.touchInit(document.body);
      const menu = byId("touch-menu-controls");
      // A finger's pointer events, then the touch event that activates
      const tap = (id, cancelled = false) => {
        const fire = (type) =>
          menu.fire(type, pointerEvent(type, id, 50, 50, { isPrimary: true }));
        fire("pointerdown");
        fire(cancelled ? "pointercancel" : "pointerup");
        fire(cancelled ? "touchcancel" : "touchend");
      };
      const motion = (t) =>
        windowTarget.fire("devicemotion", {
          timeStamp: t,
          rotationRate: { alpha: 0, beta: 20, gamma: 0 },
        });
      const setGyro = (v) => {
        touch.touch_gyro.value = v;
        touch.touch_gyro.string = String(v);
      };

      touch.touchSetMenuCallback(() => {}, () => null);
      touch.touchShowMenu();

      // Off: a tap asks nothing
      setGyro(0);
      tap(1);
      assertEqual(asked, 0, "not asked while gyro is off");

      // On, but outside a gesture: entering the game does not ask
      setGyro(1);
      touch.touchHideMenu();
      touch.touchEnable();
      touch.touchFrame();
      assertEqual(asked, 0, "not asked outside a gesture");
      touch.touchDisable();
      touch.touchShowMenu();

      // A cancelled touch is not a user activation
      tap(2, true);
      assertEqual(asked, 0, "not asked on touchcancel");

      // The tap that turns gyro aiming on asks, once; later taps do not
      setGyro(0);
      touch.touchSetMenuCallback(() => setGyro(1), () => null);
      tap(3);
      assertEqual(asked, 1, "asked by the tap that turned it on");
      tap(4);
      assertEqual(asked, 1, "not asked again while pending");
      await Promise.resolve();
      tap(5);
      assertEqual(asked, 1, "not asked again once granted");

      // Granted: the game controls listen to the gyro
      touch.touchHideMenu();
      touch.touchEnable();
      touch.touchGetLookDelta();
      motion(1000);
      motion(1100);
      assertEqual(
        Math.abs(touch.touchGetLookDelta().yaw - 2) < 1e-9,
        true,
        "gyro on after permission",
      );

      setGyro(0);
      touch.touchFrame();
      touch.touchDisable();
    });
  } finally {
    for (
      const [name, desc] of [["screen", savedScreen], [
        "DeviceMotionEvent",
        savedDME,
      ]]
    ) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  }
});

Deno.test("touch: on-screen keyboard input is forwarded as Quake keys", () => {
  withFakeDom(() => {
    touch.touchInit(document.body);
    const field = byId("touch-keyboard-input");
    keys.keyInit(); // console key table
    keyState.keyDest = keyCodes.key_console;
    const line = () =>
      String.fromCharCode(
        ...keyState.keyLines[keyState.editLine].slice(1, keyState.keyLinePos),
      );
    const before = line();

    field.value = "hi";
    field.fire("input", { inputType: "insertText", data: "hi" });
    assertEqual(field.value, "", "field emptied after each input");
    assertEqual(line(), before + "hi", "typed into the console");

    field.fire("input", { inputType: "deleteContentBackward", data: null });
    assertEqual(line(), before + "h", "backspace");

    field.fire("keydown", {
      key: "Enter",
      isComposing: true,
      preventDefault() {},
    });
    assertEqual(line(), before + "h", "an input method's Enter is not sent");

    for (const id of ["touch-back", "touch-keyboard"]) {
      assertEqual(byId(id).tagName, "BUTTON", id + " is a button");
    }

    // Backspace on the (always empty) field only arrives as keydown
    field.fire("keydown", { key: "Backspace", preventDefault() {} });
    assertEqual(line(), before, "backspace from keydown");

    keyState.keyDest = keyCodes.key_game;
  });
});

// iOS and Android send a mousedown before a tap's click. Reaching the body, it
// closed the menu, and Back's Escape then opened it again.
Deno.test("outside the game the keypad is the arrows, Enter and editing keys", () => {
  withFakeDom((dom) => {
    unbindAll();
    bind(keyCodes.K_KP_UPARROW, "+tb");
    run();
    keys.keyInit(); // console key table
    keyState.keyDest = keyCodes.key_console;
    const line = () => keyLineString(keyState.keyLines[keyState.editLine], 1);
    const press = (code, key) => {
      dom.document.fire("keydown", makeEvent({ code, key }));
      dom.document.fire("keyup", makeEvent({ code, key }));
    };
    press("KeyX", "x");
    press("KeyY", "y");
    press("Numpad4", "4");
    assertEqual(keyState.keyLinePos, 2, "keypad 4 moves the cursor left");
    press("NumpadDecimal", ".");
    assertEqual(line(), "x", "keypad . deletes");
    press("Numpad7", "7");
    assertEqual(keyState.keyLinePos, 1, "keypad 7 goes home");
    const editLine = keyState.editLine;
    press("NumpadEnter", "Enter");
    assertEqual(keyState.editLine !== editLine, true, "keypad Enter submits");
    press("Numpad8", "8");
    assertEqual(line(), "x", "keypad 8 recalls the line");
    assertEqual(run().includes("+tb"), false, "KP_UPARROW's bind is not run");
    keyState.keyDest = keyCodes.key_game;
    unbindAll();
  });
});

Deno.test("touch: pressing a button of the page is not a mouse press in the game", () => {
  const oldDest = keyState.keyDest;
  try {
    withFakeDom((dom) => {
      touch.touchInit(document.body);
      unbindAll();
      keyState.keyDest = keyCodes.key_game;
      bind(keyCodes.K_MOUSE1, "+ta");
      // the fake elements don't bubble, so hand the event on as a browser would
      const press = (el) => {
        let stopped = false;
        const down = makeEvent({ button: 0 });
        down.stopPropagation = () => stopped = true;
        el.fire("mousedown", down);
        if (!stopped) dom.body.fire("mousedown", down);
        dom.window.fire("mouseup", makeEvent({ button: 0 }));
        return run().join(",");
      };

      assertEqual(press(makeElement()), "+ta,-ta", "elsewhere on the page");
      for (const id of ["touch-back", "touch-keyboard", "touch-portrait"]) {
        assertEqual(press(byId(id)), "", id);
      }

      unbindAll();
    });
  } finally {
    keyState.keyDest = oldDest;
  }
});

// wake_lock_test.ts covers pending grants and visibility
Deno.test("Touch_Enable holds the wake lock and Touch_Disable releases it", async () => {
  const requests = [];
  Object.defineProperty(navigator, "wakeLock", {
    configurable: true,
    value: {
      request() {
        const lock = makeElement("LOCK");
        lock.released = false;
        lock.release = () => {
          lock.released = true;
          lock.fire("release", {});
          return Promise.resolve();
        };
        requests.push(lock);
        return Promise.resolve(lock);
      },
    },
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));

  try {
    withFakeDom(() => {
      touch.touchInit(document.body);
      touch.touchEnable();
    });
    await flush();
    assertEqual(requests.length, 1, "requested on enable");
    assertEqual(requests[0].released, false, "lock kept while enabled");

    withFakeDom(() => {
      touch.touchDisable();
    });
    await flush();
    assertEqual(requests[0].released, true, "released on disable");
  } finally {
    delete navigator.wakeLock;
  }
});

Deno.test("XR buttons sharing a Quake key keep it held until all are released", () => {
  withFakeDom(() => {
    unbindAll();
    bind(K_SPACE, "+ta");
    bind(keyCodes.K_MOUSE1, "+tb");
    keyState.keyDest = keyCodes.key_game;
    const xr = webxr.xrInput;

    // Hold A, tap the left trigger: jump stays down while A is held
    xr.buttonA = true;
    input.inXRButtons();
    xr.leftTrigger = 1;
    input.inXRButtons();
    xr.leftTrigger = 0;
    input.inXRButtons();
    assertEqual(run().join(","), "+ta", "jump held while A is down");
    xr.buttonA = false;
    input.inXRButtons();
    assertEqual(run().join(","), "-ta", "jump released with A");

    // Attack held when the session ends is released
    xr.rightTrigger = 1;
    input.inXRButtons();
    input.inClearAllStates();
    assertEqual(
      run().join(","),
      "+tb,-tb",
      "attack released once on clear (stray key-ups dropped)",
    );
    xr.rightTrigger = 0;
    input.inXRButtons();
    assertEqual(run().join(","), "", "no second release");

    // A button held across a key_dest change sends nothing new until
    // it is pressed again (no key in the console, attack in game)
    keyState.keyDest = keyCodes.key_console;
    xr.rightTrigger = 1;
    input.inXRButtons();
    keyState.keyDest = keyCodes.key_game;
    input.inXRButtons();
    assertEqual(
      run().join(","),
      "",
      "held trigger does not fire after leaving the console",
    );
    xr.rightTrigger = 0;
    input.inXRButtons();
    xr.rightTrigger = 1;
    input.inXRButtons();
    xr.rightTrigger = 0;
    input.inXRButtons();
    assertEqual(run().join(","), "+tb,-tb", "a new press fires");

    unbindAll();
  });
});

Deno.test("switching to touch under pointer lock clears keys now, not on the later lock change", () => {
  withFakeDom((dom) => {
    unbindAll();
    bind("w", "+ta");
    keyState.keyDest = keyCodes.key_game;

    let exited = false;
    dom.document.exitPointerLock = () => {
      exited = true;
    };
    dom.document.pointerLockElement = dom.body;
    dom.document.fire("pointerlockchange", {});
    dom.document.fire("keydown", makeEvent({ code: "KeyW", key: "w" }));

    dom.document.fire("pointerdown", { pointerType: "touch" });
    assertEqual(exited, true, "pointer lock dropped");
    assertEqual(run().join(","), "+ta,-ta", "W released at the switch");

    // A finger lands on JUMP before the lock change arrives
    touch.touchEnable();
    cl_input.inJump.state = 0;
    fingers(document.body).downOn(7, "touch-jump");

    dom.document.pointerLockElement = null;
    dom.document.fire("pointerlockchange", {});
    assertEqual(
      cl_input.inJump.state & 1,
      1,
      "JUMP still held after the lock change",
    );
    assertEqual(keyState.keyDest, keyCodes.key_game, "no menu opened");

    touch.touchDisable();
    delete dom.document.exitPointerLock;
    dom.document.fire("pointermove", {
      pointerType: "mouse",
      movementX: 3,
      movementY: 0,
    });
    cl_input.inJump.state = 0;
    run();
    unbindAll();
  });
});

Deno.test("autorepeat keeps one key; keyup of a Cmd-held key still releases", () => {
  withFakeDom((dom) => {
    unbindAll();
    bind("w", "+ta");
    keyState.keyDest = keyCodes.key_game;

    dom.document.fire("keydown", makeEvent({ code: "KeyW", key: "w" }));
    dom.document.fire(
      "keydown",
      makeEvent({ code: "KeyW", key: "W", repeat: true, shiftKey: true }),
    );
    dom.document.fire(
      "keyup",
      makeEvent({ code: "KeyW", key: "W", shiftKey: true }),
    );
    assertEqual(
      run().join(","),
      "+ta,-ta",
      "repeat with a different key value releases W once",
    );

    dom.document.fire(
      "keydown",
      makeEvent({ code: "KeyW", key: "w", metaKey: true }),
    );
    dom.document.fire(
      "keyup",
      makeEvent({ code: "KeyW", key: "w", metaKey: true }),
    );
    assertEqual(run().join(","), "", "Cmd+W is not passed to the game");

    unbindAll();
  });
});

Deno.test("keyboard lock is requested in game and released in the menu", async () => {
  await withFakeDom(async (dom) => {
    const calls = [];
    let rejectNext = false;
    const oldNavigator = Object.getOwnPropertyDescriptor(
      globalThis,
      "navigator",
    );
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        keyboard: {
          lock(codes) {
            calls.push(["lock", codes]);
            const r = rejectNext ?
              Promise.reject(new Error("no")) :
              Promise.resolve();
            rejectNext = false;
            return r;
          },
          unlock() {
            calls.push(["unlock"]);
          },
        },
      },
    });

    try {
      unbindAll();
      keyState.keyDest = keyCodes.key_game;
      dom.document.pointerLockElement = dom.body;
      dom.document.fire("pointerlockchange", {});
      assertEqual(calls.length, 1, "locked once");
      assertEqual(calls[0][0], "lock", "lock");
      assertEqual(calls[0][1].includes("KeyW"), true, "W is locked (Ctrl+W)");
      assertEqual(
        calls[0][1].includes("Escape"),
        false,
        "Escape stays the way out",
      );
      assertEqual(calls[0][1].includes("F12"), false, "F12 stays free");

      dom.document.fire("keydown", makeEvent({ code: "KeyA", key: "a" }));
      dom.document.fire("keyup", makeEvent({ code: "KeyA", key: "a" }));
      assertEqual(calls.length, 1, "no repeated lock");

      // Menu opened: released
      keyState.keyDest = keyCodes.key_menu;
      dom.document.fire("keydown", makeEvent({ code: "KeyA", key: "a" }));
      dom.document.fire("keyup", makeEvent({ code: "KeyA", key: "a" }));
      assertEqual(calls.length, 2, "unlocked in the menu");
      assertEqual(calls[1][0], "unlock", "unlock");

      // Fullscreen without pointer lock also counts as owning the keyboard
      dom.document.pointerLockElement = null;
      dom.document.fire("pointerlockchange", {});
      keyState.keyDest = keyCodes.key_game;
      dom.document.fullscreenElement = dom.body;
      dom.document.fire("fullscreenchange", {});
      assertEqual(calls.length, 3, "locked in fullscreen");
      dom.document.fullscreenElement = null;
      dom.document.fire("fullscreenchange", {});
      assertEqual(calls.length, 4, "unlocked on leaving fullscreen");

      // A rejected lock is retried on the next change
      rejectNext = true;
      dom.document.fullscreenElement = dom.body;
      dom.document.fire("fullscreenchange", {});
      await flush();
      assertEqual(calls.length, 5, "lock attempted");
      dom.document.fire("fullscreenchange", {});
      assertEqual(calls.length, 6, "retried after the rejection");
    } finally {
      if (oldNavigator === undefined) delete globalThis.navigator;
      else Object.defineProperty(globalThis, "navigator", oldNavigator);
      dom.document.fullscreenElement = null;
      dom.document.pointerLockElement = null;
      unbindAll();
    }
  });
});

Deno.test("every numpad code maps as WinQuake scantokey does", () => {
  withFakeDom((dom) => {
    unbindAll();
    const expected = {
      Numpad7: keyCodes.K_HOME,
      Numpad8: keyCodes.K_UPARROW,
      Numpad9: keyCodes.K_PGUP,
      Numpad4: keyCodes.K_LEFTARROW,
      Numpad6: keyCodes.K_RIGHTARROW,
      Numpad1: keyCodes.K_END,
      Numpad2: keyCodes.K_DOWNARROW,
      Numpad3: keyCodes.K_PGDN,
      Numpad0: K_INS,
      NumpadDecimal: keyCodes.K_DEL,
      NumpadEnter: keyCodes.K_ENTER,
      Numpad5: 53,
      NumpadAdd: 43,
      NumpadSubtract: 45,
      NumpadDivide: 47,
      NumpadMultiply: 42,
    };
    for (const code in expected) {
      bind(expected[code], "+ta");
      // NumLock state must not matter: key is a digit or a navigation name
      for (const key of ["5", "Home"]) {
        dom.document.fire("keydown", makeEvent({ code, key }));
        dom.document.fire("keyup", makeEvent({ code, key }));
        assertEqual(run().join(","), "+ta,-ta", code + " with key " + key);
      }
      bind(expected[code], "");
    }

    unbindAll();
  });
});

// Residual coverage: touch menu, fullscreen race, touch run speed

await import("../../../src/host/startup.ts");

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

Deno.test("menu overlay taps select; drags send arrow keys and never tap", () => {
  withFakeDom(() => {
    touch.touchInit(document.body);
    const menu = document.body.children.find((c) =>
      c.id === "touch-menu-controls"
    );
    assertEqual(menu != null, true, "menu overlay exists");

    touch.touchShowMenu();
    assertEqual(menu.style.display, "block", "shown");

    unbindAll();
    bind(keyCodes.K_RIGHTARROW, "+ta");
    bind(keyCodes.K_LEFTARROW, "+tb");
    bind(keyCodes.K_DOWNARROW, "+tc");
    bind(keyCodes.K_UPARROW, "+ta");
    keyState.keyDest = keyCodes.key_game;

    const taps = [];
    const surface = {
      getBoundingClientRect() {
        return { left: 10, top: 20, width: 300, height: 200 };
      },
    };
    touch.touchSetMenuCallback((...args) => taps.push(args), () => surface);

    let prevented = 0;
    const preventDefault = () => prevented++;
    // Finger 4 lands while another is down
    const fire = (type, id, x, y) =>
      menu.fire(
        type,
        pointerEvent(type, id, x, y, {
          isPrimary: id !== 4,
          preventDefault,
        }),
      );

    // Tap: coordinates relative to the surface, on release
    fire("pointerdown", 1, 110, 70);
    assertEqual(taps.length, 0, "nothing on pointerdown");
    fire("pointerup", 1, 110, 70);
    assertEqual(
      JSON.stringify(taps),
      "[[100,50,300,200]]",
      "tap relative to the surface rect",
    );
    menu.fire("touchstart", { preventDefault });
    assertEqual(prevented, 2, "pointerdown and touchstart prevented");

    // A small wobble is still a tap
    fire("pointerdown", 2, 50, 50);
    fire("pointermove", 2, 60, 55);
    fire("pointerup", 2, 60, 55);
    assertEqual(taps.length, 2, "wobble under the drag step taps");

    // Second finger and foreign ids are ignored
    fire("pointerdown", 3, 0, 0);
    fire("pointerdown", 4, 200, 200);
    fire("pointerup", 4, 200, 200);
    assertEqual(taps.length, 2, "other finger does not tap");
    fire("pointerup", 3, 0, 0);
    assertEqual(taps.length, 3, "first finger taps");

    // Cancel does not tap
    fire("pointerdown", 5, 0, 0);
    fire("pointercancel", 5, 0, 0);
    assertEqual(taps.length, 3, "cancel does not tap");

    run();

    // Horizontal drag: one key per 24 px, locked to the first axis
    fire("pointerdown", 6, 0, 0);
    fire("pointermove", 6, 30, 2);
    assertEqual(run().join(","), "+ta,-ta", "drag right: one key");
    fire("pointermove", 6, 30, 90);
    assertEqual(
      run().join(","),
      "",
      "vertical movement ignored once horizontal",
    );
    fire("pointermove", 6, -30, 90);
    assertEqual(run().join(","), "+tb,-tb,+tb,-tb", "drag back left: two keys");
    fire("pointerup", 6, -30, 90);
    assertEqual(taps.length, 3, "a drag does not tap");

    // Vertical drag
    fire("pointerdown", 7, 0, 0);
    fire("pointermove", 7, 3, 50);
    assertEqual(run().join(","), "+tc,-tc,+tc,-tc", "drag down: two keys");
    fire("pointermove", 7, 3, 0);
    assertEqual(run().join(","), "+ta,-ta,+ta,-ta", "drag up: two keys");
    fire("pointerup", 7, 3, 0);

    // Without a surface the window size is used
    touch.touchSetMenuCallback((...args) => taps.push(args));
    fire("pointerdown", 8, 5, 6);
    fire("pointerup", 8, 5, 6);
    assertEqual(
      JSON.stringify(taps[3]),
      "[5,6,640,480]",
      "window-relative fallback",
    );

    touch.touchSetMenuCallback(null);
    fire("pointerdown", 9, 5, 6);
    fire("pointerup", 9, 5, 6);
    assertEqual(taps.length, 4, "no callback, no tap");

    touch.touchHideMenu();
    assertEqual(menu.style.display, "none", "hidden");
    unbindAll();
    run();
  });
});

Deno.test("fullscreen request has a pending guard and does not latch after a mid-request exit", async () => {
  const savedScreen = Object.getOwnPropertyDescriptor(globalThis, "screen");
  const orientation = deferred();
  Object.defineProperty(globalThis, "screen", {
    configurable: true,
    value: { orientation: { lock: () => orientation.promise } },
  });

  await withFakeDom(async (dom) => {
    touch.touchInit(document.body);
    dom.document.fullscreenElement = null;
    dom.document.fire("fullscreenchange", {}); // reset state left by other tests

    let requests = 0;
    let entered = deferred();
    const root = {
      requestFullscreen() {
        requests++;
        return entered.promise;
      },
    };
    dom.document.documentElement = root;
    dom.document.fullscreenElement = null;

    try {
      // Two taps while the first request is pending: one request
      const first = touch.touchRequestFullscreen();
      await touch.touchRequestFullscreen();
      assertEqual(requests, 1, "pending guard");

      // Fullscreen is granted, the orientation lock is still pending, and the
      // user leaves fullscreen: the state must not stay latched as activated
      dom.document.fullscreenElement = root;
      entered.resolve();
      await flush();
      dom.document.fullscreenElement = null;
      dom.document.fire("fullscreenchange", {});
      orientation.resolve();
      await first;

      entered = deferred();
      entered.resolve();
      await touch.touchRequestFullscreen();
      assertEqual(requests, 2, "a later tap can enter fullscreen again");

      // Now stay in fullscreen: no more requests
      dom.document.fullscreenElement = root;
      await touch.touchRequestFullscreen();
      await touch.touchRequestFullscreen();
      assertEqual(requests, 2, "already fullscreen");

      // Leaving resets the guard
      dom.document.fullscreenElement = null;
      dom.document.fire("fullscreenchange", {});
      await touch.touchRequestFullscreen();
      assertEqual(requests, 3, "requestable again after leaving fullscreen");
    } finally {
      dom.document.fullscreenElement = null;
      dom.document.fire("fullscreenchange", {});
      delete dom.document.documentElement;
      if (savedScreen) Object.defineProperty(globalThis, "screen", savedScreen);
      else delete globalThis.screen;
    }
  });
});

Deno.test("IN: a browser that refuses pointer lock gets fullscreen from clicks instead", async () => {
  const savedScreen = Object.getOwnPropertyDescriptor(globalThis, "screen");
  Object.defineProperty(globalThis, "screen", {
    configurable: true,
    value: { orientation: { lock: () => Promise.resolve() } },
  });

  let lockRequests = 0;
  let fsRequests = 0;
  const click = (dom) => {
    dom.body.fire("mousedown", makeEvent({ button: 0 }));
    dom.window.fire("mouseup", makeEvent({ button: 0 }));
  };
  const setup = (dom) => {
    touch.touchInit(document.body);
    dom.document.fullscreenElement = null;
    dom.document.fire("fullscreenchange", {}); // reset state left by other tests
    lockRequests = 0;
    fsRequests = 0;
    dom.body.requestPointerLock = () => {
      lockRequests++;
    };
    dom.document.documentElement = {
      requestFullscreen() {
        fsRequests++;
        return Promise.resolve();
      },
    };
    unbindAll();
    keyState.keyDest = keyCodes.key_game;
  };
  const teardown = (dom) => {
    delete dom.body.requestPointerLock;
    delete dom.document.documentElement;
    run();
  };

  try {
    // Samsung TV browser: every pointer lock request is refused
    await withFakeDom(async (dom) => {
      setup(dom);
      try {
        click(dom);
        assertEqual(lockRequests, 1, "first click asks for pointer lock");
        dom.document.fire("pointerlockerror", {});
        await flush();
        assertEqual(fsRequests, 0, "one refusal may be transient");

        click(dom);
        assertEqual(
          lockRequests,
          2,
          "second click asks for pointer lock again",
        );
        dom.document.fire("pointerlockerror", {});
        await flush();
        assertEqual(fsRequests, 1, "a second refusal falls back to fullscreen");

        // fullscreenElement stayed null: as if the user left fullscreen
        click(dom);
        await flush();
        assertEqual(lockRequests, 2, "no more pointer lock requests");
        assertEqual(fsRequests, 2, "a later click asks for fullscreen");
      } finally {
        teardown(dom);
      }
    });

    // Desktop: a refusal after a lock has worked (Escape cooldown) is temporary
    await withFakeDom(async (dom) => {
      setup(dom);
      try {
        dom.document.pointerLockElement = dom.body;
        dom.document.fire("pointerlockchange", {});
        keyState.keyDest = keyCodes.key_console; // keep the lock-loss Escape out of the menu code
        dom.document.pointerLockElement = null;
        dom.document.fire("pointerlockchange", {});
        keyState.keyDest = keyCodes.key_game;

        for (let i = 0; i < 3; i++) {
          click(dom);
          dom.document.fire("pointerlockerror", {});
          await flush();
        }
        assertEqual(fsRequests, 0, "no fullscreen fallback");
        assertEqual(lockRequests, 3, "each click still asks for pointer lock");
      } finally {
        teardown(dom);
      }
    });
  } finally {
    if (savedScreen) Object.defineProperty(globalThis, "screen", savedScreen);
    else delete globalThis.screen;
  }
});

// Minimal session history. popstate fires synchronously on the fake window;
// with deferForward, forward() waits for flush() as in a browser.
function makeFakeHistory(win) {
  const h = {
    entries: [{ state: null, url: "index.html" }],
    index: 0,
    deferForward: false,
    queue: [],
    get state() {
      return this.entries[this.index].state;
    },
    replaceState(state, _title, url) {
      this.entries[this.index] = {
        state: state,
        url: url ?? this.entries[this.index].url,
      };
    },
    pushState(state, _title, url) {
      const top = this.entries[this.index];
      this.entries.length = this.index + 1;
      this.entries.push({ state: state, url: url ?? top.url });
      this.index++;
    },
    go(delta) {
      const next = this.index + delta;
      if (next < 0 || next >= this.entries.length) return;
      this.index = next;
      win.fire("popstate", { state: this.entries[next].state });
    },
    back() {
      this.go(-1);
    },
    forward() {
      if (this.deferForward) this.queue.push(1);
      else this.go(1);
    },
    flush() {
      while (this.queue.length > 0) this.go(this.queue.shift());
    },
  };
  return h;
}

Deno.test("IN: browser Back sends Escape once the guard is armed, and keeps the room URL", async () => {
  const saved = {};
  for (const name of ["history", "navigator"]) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  }
  const restore = (name) => {
    if (saved[name] === undefined) delete globalThis[name];
    else Object.defineProperty(globalThis, name, saved[name]);
  };
  const setNavigator = (value) =>
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: value,
    });

  // Fake clock for the duplicate-press window
  let now = 0;
  Object.defineProperty(performance, "now", {
    configurable: true,
    value: () => now,
  });

  try {
    const h = makeFakeHistory(windowTarget);
    Object.defineProperty(globalThis, "history", {
      configurable: true,
      value: h,
    });

    await withFakeDom((dom) => {
      const key = (code, key) => {
        dom.document.fire("keydown", makeEvent({ code: code, key: key }));
        dom.document.fire("keyup", makeEvent({ code: code, key: key }));
      };
      // key_message: an Escape returns to key_game, a second one would open the menu
      const back = () => {
        now += 1000;
        keyState.keyDest = keyCodes.key_message;
        h.back();
      };

      try {
        keyState.keyDest = keyCodes.key_message;
        key("Escape", "Escape");
        assertEqual(
          h.entries.length,
          1,
          "Escape is not a user activation: not armed",
        );

        setNavigator({ userAgent: "", userActivation: { isActive: false } });
        key("ShiftLeft", "Shift");
        assertEqual(h.entries.length, 1, "no activation reported: not armed");
        restore("navigator");

        dom.document.fire("touchend", makeEvent({}));
        assertEqual(
          h.entries.length,
          3,
          "a tap pushes two marked entries and the guard",
        );
        assertEqual(h.index, 2, "on the guard entry");
        dom.document.fire("mousedown", makeEvent({ button: 0 }));
        assertEqual(h.entries.length, 3, "armed only once");

        back();
        assertEqual(
          keyState.keyDest,
          keyCodes.key_game,
          "Back sends Escape",
        );
        assertEqual(h.index, 2, "and returns to the guard entry");

        // connection.ts / menu.ts write the room into the current entry
        h.replaceState(null, "", "index.html?room=abc");
        back();
        assertEqual(
          keyState.keyDest,
          keyCodes.key_game,
          "Back after replaceState still sends Escape",
        );
        assertEqual(
          h.entries[h.index].url,
          "index.html?room=abc",
          "room URL survives",
        );

        // Second Back before the first forward() lands
        h.deferForward = true;
        back();
        h.back();
        assertEqual(h.index, 0, "both Backs stayed on the page");
        h.flush();
        h.deferForward = false;
        assertEqual(h.index, 2, "back on the guard entry");
        assertEqual(
          keyState.keyDest,
          keyCodes.key_game,
          "a double Back sends one Escape",
        );

        // A gamepad button the browser also treats as Back: the poll sends Escape
        setNavigator({
          userAgent: "",
          getGamepads: () => [{
            connected: true,
            index: 0,
            buttons: [{ pressed: false }, { pressed: true }],
          }],
        });
        back();
        assertEqual(
          keyState.keyDest,
          keyCodes.key_message,
          "held gamepad Escape: no second Escape",
        );
        assertEqual(h.index, 2, "guard restored anyway");
        restore("navigator");

        // A remote that sends an Escape keydown and a Back for one press
        now += 1000;
        keyState.keyDest = keyCodes.key_message;
        key("Escape", "Escape");
        assertEqual(
          keyState.keyDest,
          keyCodes.key_game,
          "the keydown sent Escape",
        );
        keyState.keyDest = keyCodes.key_message;
        h.back();
        assertEqual(
          keyState.keyDest,
          keyCodes.key_message,
          "the Back right after it did not",
        );
      } finally {
        keyState.keyDest = keyCodes.key_game;
        run();
      }
    });

    // inShutdown stopped listening: a Back now just navigates
    now += 1000;
    keyState.keyDest = keyCodes.key_message;
    h.back();
    assertEqual(
      keyState.keyDest,
      keyCodes.key_message,
      "no Escape after shutdown",
    );
    keyState.keyDest = keyCodes.key_game;
  } finally {
    delete performance.now;
    restore("navigator");
    restore("history");
  }
});

Deno.test("touch joystick run speed in IN_Move", async () => {
  const { clientMovevars } = await import(
    "../../../src/client/predict/movevars.ts"
  );
  const oldFwd = cl_shared.cl_forwardspeed.value;

  withFakeDom(() => {
    touch.touchInit(document.body);
    touch.touchEnable();
    const key = cl_input.cl_movespeedkey.value;
    const near = (a, b, m) =>
      assertEqual(Math.abs(a - b) < 1e-6, true, m + ": " + a + " vs " + b);
    const move = () => {
      const cmd = { forwardmove: 0, sidemove: 0, upmove: 0 };
      input.inMove(cmd);
      return cmd;
    };

    cl_input.inSpeed.state = 0;

    try {
      // Default speeds, then Always Run (cl_forwardspeed 400)
      for (const fwdspeed of [200, 400]) {
        cl_shared.cl_forwardspeed.value = fwdspeed;
        const fwd = fwdspeed;
        const back = cl_input.cl_backspeed.value;
        const top = Math.min(fwd * key, clientMovevars.maxspeed);
        const tag = " (cl_forwardspeed " + fwd + ")";

        // Continuous ramp: stick magnitude (0..1 past the deadzone)
        // times run speed, capped at maxspeed
        touch.touchSetJoystick(0, -0.5);
        near(
          move().forwardmove,
          top * (0.5 - 0.15) / 0.75,
          "half deflection" + tag,
        );

        touch.touchSetJoystick(0, -0.9);
        near(
          move().forwardmove,
          top,
          "full speed at the outer threshold" + tag,
        );

        touch.touchSetJoystick(0, -1);
        near(move().forwardmove, top, "full deflection forward" + tag);

        touch.touchSetJoystick(0, 1);
        near(
          move().forwardmove,
          -Math.min(back * key, clientMovevars.maxspeed),
          "full deflection backward" + tag,
        );

        // Monotonic with no jump: a small step in deflection is a small step in speed
        let prev = 0;
        for (let d = 0.15; d <= 1; d += 0.005) {
          touch.touchSetJoystick(0, -d);
          const f = move().forwardmove;
          assertEqual(f >= prev - 1e-9, true, "monotonic at " + d + tag);
          assertEqual(f - prev < top * 0.02, true, "no jump at " + d + tag);
          prev = f;
        }
      }

      // Walk speed is reached mid-throw at default speeds
      cl_shared.cl_forwardspeed.value = 200;
      const top = Math.min(200 * key, clientMovevars.maxspeed);
      touch.touchSetJoystick(0, -(0.15 + 0.75 * 200 / top));
      near(move().forwardmove, 200, "mid-throw walks at cl_forwardspeed");
    } finally {
      cl_shared.cl_forwardspeed.value = oldFwd;
    }

    touch.touchDisable();
    near(move().forwardmove, 0, "released");
  });
});

Deno.test("gamepad stick input hides the touch overlay until the next touch", async () => {
  const { cls } = await import("../../../src/client/session.ts");
  const { ca_connected } = await import(
    "../../../src/host/client_port.ts"
  );
  const oldDest = keyState.keyDest;
  const oldState = cls.state;
  const oldDemo = cls.demoplayback;
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const pad = {
    index: 0,
    connected: true,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { getGamepads: () => [pad] },
  });

  try {
    withFakeDom((dom) => {
      keyState.keyDest = keyCodes.key_game;
      cls.state = ca_connected;
      cls.demoplayback = false;
      touch.touchInit(document.body);

      dom.document.fire("pointerdown", { pointerType: "touch" });
      input.inUpdateTouch();
      assertEqual(touch.touchIsEnabled(), true, "touch overlay is up in game");

      // Stick inside the deadzone changes nothing
      pad.axes = [0.05, 0, 0, 0];
      input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      input.inUpdateTouch();
      assertEqual(
        touch.touchIsEnabled(),
        true,
        "a resting stick keeps the overlay",
      );

      // Stick past the deadzone hides it, and the per-frame update keeps it hidden
      pad.axes = [0, -1, 0, 0];
      input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      input.inUpdateTouch();
      input.inUpdateTouch();
      assertEqual(
        touch.touchIsEnabled(),
        false,
        "pad input hides the overlay",
      );
      assertEqual(input.inIsMobile(), true, "touch mode itself stays on");

      // A touch brings it back
      pad.axes = [0, 0, 0, 0];
      dom.document.fire("pointerdown", { pointerType: "touch" });
      input.inUpdateTouch();
      assertEqual(
        touch.touchIsEnabled(),
        true,
        "touch shows the overlay again",
      );

      // Hidden again, then a disconnect: the next game starts with the overlay
      pad.axes = [0, -1, 0, 0];
      input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      input.inUpdateTouch();
      assertEqual(touch.touchIsEnabled(), false, "pad input hides it again");
      cls.state = 0;
      input.inUpdateTouch();
      cls.state = ca_connected;
      pad.axes = [0, 0, 0, 0];
      input.inUpdateTouch();
      assertEqual(
        touch.touchIsEnabled(),
        true,
        "a new game shows the overlay",
      );

      // Hidden again, then the pad is unplugged: the overlay comes back
      pad.axes = [0, -1, 0, 0];
      input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      input.inUpdateTouch();
      assertEqual(
        touch.touchIsEnabled(),
        false,
        "pad input hides it once more",
      );
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: { getGamepads: () => [] },
      });
      input.inCommands();
      input.inUpdateTouch();
      assertEqual(
        touch.touchIsEnabled(),
        true,
        "unplugging the pad shows the overlay",
      );
    });
  } finally {
    keyState.keyDest = oldDest;
    cls.state = oldState;
    cls.demoplayback = oldDemo;
    if (savedNav) Object.defineProperty(globalThis, "navigator", savedNav);
    else delete globalThis.navigator;
  }
});

Deno.test("IN: hiding the page opens the menu in single player only", async () => {
  const { cls } = await import("../../../src/client/session.ts");
  const { ca_connected } = await import(
    "../../../src/host/client_port.ts"
  );
  const { sv, svs } = await import("../../../src/server/state.ts");
  const oldDest = keyState.keyDest;
  const oldState = cls.state;
  const oldDemo = cls.demoplayback;
  const oldActive = sv.active;
  const oldMax = svs.maxclients;

  // keys.ts opens the menu through the GameClient, as clHostRegister
  // installs it, so leaving it in place is the real app state
  const { TC_BindClient } = await import("../../support/client_bind.ts");
  const agent = await import("../../../apps/headless/agent/api.ts");
  TC_BindClient().initMenus();

  // Hides the page and returns the resulting key_dest
  const hide = (dom, setup) => {
    keyState.keyDest = keyCodes.key_game;
    cls.state = ca_connected;
    cls.demoplayback = false;
    sv.active = true;
    svs.maxclients = 1;
    setup();
    dom.document.visibilityState = "hidden";
    dom.document.fire("visibilitychange", {});
    dom.document.visibilityState = "visible";
    return keyState.keyDest;
  };

  try {
    withFakeDom((dom) => {
      assertEqual(
        hide(dom, () => {}),
        keyCodes.key_menu,
        "single player opens the menu",
      );
      assertEqual(
        hide(dom, () => {
          svs.maxclients = 4;
        }),
        keyCodes.key_game,
        "multiplayer keeps playing",
      );
      assertEqual(
        hide(dom, () => {
          cls.demoplayback = true;
        }),
        keyCodes.key_game,
        "demo keeps playing",
      );
      assertEqual(
        hide(dom, () => {
          sv.active = false;
        }),
        keyCodes.key_game,
        "no local server (remote game)",
      );
      assertEqual(
        hide(dom, () => {
          keyState.keyDest = keyCodes.key_console;
        }),
        keyCodes.key_console,
        "console is left alone",
      );
      assertEqual(
        hide(dom, () => {
          agent.agentAttach("lockstep");
        }),
        keyCodes.key_game,
        "an attached agent keeps playing",
      );
      agent.agentDetach();
    });
  } finally {
    keyState.keyDest = oldDest;
    cls.state = oldState;
    cls.demoplayback = oldDemo;
    sv.active = oldActive;
    svs.maxclients = oldMax;
  }
});

Deno.test("IN: a program holding the cursor keeps its own menu: no Escape on lock loss or hiding, a pause instead", async () => {
  const { cls } = await import("../../../src/client/session.ts");
  const { ca_connected } = await import("../../../src/host/client_port.ts");
  const { sv, svs } = await import("../../../src/server/state.ts");
  const { TC_BindClient } = await import("../../support/client_bind.ts");
  TC_BindClient().initMenus();
  const saved = {
    csqcCursor: inWebPort.csqcCursor,
    csqcPauseWish: inWebPort.csqcPauseWish,
    cbufAddText: inWebPort.cbufAddText,
    cl: inWebPort.cl,
  };
  const old = [
    keyState.keyDest,
    cls.state,
    cls.demoplayback,
    sv.active,
    svs.maxclients,
  ];
  let cursor = true;
  let wish = -1;
  const queued = [];
  const clStand = { paused: 0 };
  Object.assign(inWebPort, {
    csqcCursor: () => cursor,
    csqcPauseWish: () => wish,
    cbufAddText: (text) => queued.push(text),
    cl: clStand,
  });
  try {
    withFakeDom((dom) => {
      cls.state = ca_connected;
      cls.demoplayback = false;
      sv.active = true;
      svs.maxclients = 1;
      const hide = () => {
        keyState.keyDest = keyCodes.key_game;
        dom.document.visibilityState = "hidden";
        dom.document.fire("visibilitychange", {});
        dom.document.visibilityState = "visible";
      };
      const loseLock = () => {
        keyState.keyDest = keyCodes.key_game;
        dom.document.pointerLockElement = dom.body;
        dom.document.fire("pointerlockchange", {});
        dom.document.pointerLockElement = null;
        dom.document.fire("pointerlockchange", {});
      };
      const press = () =>
        dom.document.fire("keydown", makeEvent({ code: "KeyW", key: "w" }));
      /** the frame after an input: what was sent since the last call */
      const frame = () => {
        input.inCommands();
        const sent = queued.join("");
        queued.length = 0;
        return sent;
      };
      const reset = () => {
        // get any resume of an earlier case out of the way
        press();
        frame();
        cursor = true;
        wish = -1;
        clStand.paused = 0;
        queued.length = 0;
      };

      // the lock the program let go of is no Escape
      loseLock();
      assertEqual(
        keyState.keyDest,
        keyCodes.key_game,
        "lock loss, cursor held",
      );
      cursor = false;
      loseLock();
      assertEqual(keyState.keyDest, keyCodes.key_menu, "lock loss, no cursor");
      reset();

      // a cursor screen that never calls setpause: paused for the hidden
      // page, with no menu of the engine's, and the first input resumes
      hide();
      assertEqual(keyState.keyDest, keyCodes.key_game, "no engine menu");
      assertEqual(frame(), "setpause 1\n", "paused, not toggled");
      press();
      assertEqual(frame(), "setpause 0\n", "the first input resumes");
      press();
      assertEqual(frame(), "", "once");
      reset();

      // a pointer press resumes as well
      hide();
      frame();
      dom.document.fire("pointerdown", makeEvent({ pointerType: "mouse" }));
      assertEqual(frame(), "setpause 0\n", "a pointer press");
      reset();

      // tab switch: the lock is lost, the program takes the Escape, opens its
      // menu and asks for the pause (queued: a hidden page runs no frames,
      // so cl.paused is 0 still); then the page is hidden
      wish = 1;
      loseLock();
      hide();
      assertEqual(
        queued.join(""),
        "",
        "the page adds no pause to the program's",
      );
      press();
      assertEqual(frame(), "", "and its first input ends none");
      reset();
      // the other order: hidden first, then the lock
      wish = 1;
      hide();
      loseLock();
      press();
      assertEqual(frame(), "", "hidden before the lock was lost");
      assertEqual(
        keyState.keyDest,
        keyCodes.key_game,
        "no menu of the engine's",
      );
      reset();

      // the page's pause is on, and the program asks for its own after the
      // player's first input, which it hears first
      hide();
      frame();
      press();
      wish = 1;
      assertEqual(frame(), "", "the program's pause outlives the page's");
      reset();
      // or asks for none: the pause ends
      hide();
      frame();
      wish = 0;
      press();
      assertEqual(frame(), "setpause 0\n", "the program wants none");
      reset();

      // a pause the program took already is left to it
      clStand.paused = 1;
      hide();
      assertEqual(frame(), "", "already paused: nothing sent");
      press();
      assertEqual(frame(), "", "and not ended");
      reset();

      // no cursor held: the engine's menu, as before, and no setpause
      cursor = false;
      hide();
      assertEqual(keyState.keyDest, keyCodes.key_menu, "the engine's menu");
      assertEqual(frame(), "", "no setpause");
      reset();

      // not in multiplayer
      svs.maxclients = 4;
      hide();
      assertEqual(frame(), "", "multiplayer is left alone");
    });
  } finally {
    Object.assign(inWebPort, saved);
    [keyState.keyDest, cls.state, cls.demoplayback, sv.active, svs.maxclients] =
      old;
  }
});

Deno.test("audio is unlocked when a finger lifts, which browsers count as a gesture", () => {
  withFakeDom((dom) => {
    // earlier tests can leave sound blocked, which skips the callback
    while (soundState.sndBlocked > 0) sound.sUnblockSound();
    let unlocks = 0;
    sound.sSetCallbacks({
      onUnlockAudio: () => unlocks++,
      onBlockSound: () => {},
      onUnblockSound: () => {},
    });
    try {
      dom.document.fire("touchend", makeEvent({}));
      assertEqual(unlocks, 1, "touchend");

      input.inShutdown();
      dom.document.fire("touchend", makeEvent({}));
      assertEqual(unlocks, 1, "listener removed");
    } finally {
      sound.sSetCallbacks(null);
    }
  });
});

Deno.test("QuakeSpasm: the mouse back and forward buttons are MOUSE4 and MOUSE5", () => {
  const oldDest = keyState.keyDest;
  try {
    withFakeDom((dom) => {
      unbindAll();
      keyState.keyDest = keyCodes.key_game;
      bind(keyCodes.K_MOUSE4, "+ta");
      bind(keyCodes.K_MOUSE5, "+tb");

      for (const [button, out] of [[3, "+ta,-ta"], [4, "+tb,-tb"]]) {
        const down = makeEvent({ button });
        dom.body.fire("mousedown", down);
        const up = makeEvent({ button });
        dom.window.fire("mouseup", up);
        assertEqual(run().join(","), out, "button " + button);
        assertEqual(down.defaultPrevented, true, "down kept from the page");
        assertEqual(up.defaultPrevented, true, "up kept from the page");
      }

      unbindAll();
    });
  } finally {
    keyState.keyDest = oldDest;
  }
});

Deno.test("QuakeSpasm: in game, pad buttons send the controller keys while they are bound", async () => {
  const { cls } = await import("../../../src/client/session.ts");
  const { ca_connected } = await import(
    "../../../src/host/client_port.ts"
  );
  const { cvarSet } = await import("../../../src/console/cvar.ts");
  const oldDest = keyState.keyDest;
  const oldState = cls.state;
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const pad = {
    index: 0,
    connected: true,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { getGamepads: () => [pad] },
  });
  const press = (i, down) => {
    pad.buttons[i] = { pressed: down, value: down ? 1 : 0 };
    input.inCommands();
  };

  try {
    withFakeDom(() => {
      unbindAll();
      keyState.keyDest = keyCodes.key_game;
      cls.state = ca_connected;

      // Bound: A sends ABUTTON, a stick click LTHUMB
      bind(K_ABUTTON, "+ta");
      bind(K_SPACE, "+tb");
      bind(K_LTHUMB, "+tc");
      press(0, true);
      press(0, false);
      press(10, true);
      press(10, false);
      assertEqual(run().join(","), "+ta,-ta,+tc,-tc", "controller keys");

      // Unbound: A falls back to Space
      keys.keySetBinding(K_ABUTTON, "");
      press(0, true);
      press(0, false);
      assertEqual(run().join(","), "+tb,-tb", "keyboard fallback");

      // The key released is the one pressed, even if key_dest changes
      bind(K_ABUTTON, "+ta");
      press(0, true);
      keyState.keyDest = keyCodes.key_console;
      press(0, false);
      keyState.keyDest = keyCodes.key_game;
      assertEqual(run().join(","), "+ta,-ta", "released after console");

      // joy_enable 0 ignores the pad
      cvarSet("joy_enable", "0");
      try {
        press(0, true);
        press(0, false);
        assertEqual(run().join(","), "", "joy_enable 0");
      } finally {
        cvarSet("joy_enable", "1");
      }

      unbindAll();
    });
  } finally {
    keyState.keyDest = oldDest;
    cls.state = oldState;
    if (savedNav) Object.defineProperty(globalThis, "navigator", savedNav);
    else delete globalThis.navigator;
  }
});

Deno.test("pad buttons send keys from IN_Commands before signing on, and once with IN_Move", async () => {
  const { cls, cl } = await import("../../../src/client/session.ts");
  const { ca_connected } = await import(
    "../../../src/host/client_port.ts"
  );
  const { cvarSet } = await import("../../../src/console/cvar.ts");
  const oldDest = keyState.keyDest;
  const oldState = cls.state;
  const oldSignon = cls.signon;
  const oldYaw = cl.viewangles[1];
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const pad = {
    index: 0,
    connected: true,
    axes: [1, 1, 1, 1],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { getGamepads: () => [pad] },
  });
  const hold = (i, down) => {
    pad.buttons[i] = { pressed: down, value: down ? 1 : 0 };
  };

  try {
    await withFakeDom(() => {
      unbindAll();
      // Not signed on, so inMove never runs
      cls.state = 0;
      cls.signon = 0;
      bind(keyCodes.K_UPARROW, "+tb");
      bind(K_ABUTTON, "+tc");
      run();

      // Start sends Escape, which leaves message mode
      keyState.keyDest = keyCodes.key_message;
      hold(9, true);
      input.inCommands();
      assertEqual(keyState.keyDest, keyCodes.key_game, "Start");
      hold(9, false);
      input.inCommands();

      // The d-pad, one down and one up over several frames
      hold(12, true);
      input.inCommands();
      input.inCommands();
      assertEqual(run().join(","), "+tb", "d-pad down");
      hold(12, false);
      input.inCommands();
      input.inCommands();
      assertEqual(run().join(","), "-tb", "d-pad up");
      assertEqual(cl.viewangles[1], oldYaw, "IN_Commands leaves the view");

      // Signed on, both run each frame: still one press, one release
      cls.state = ca_connected;
      cls.signon = 4;
      pad.axes = [0, 0, 0, 0];
      const frame = () => {
        input.inCommands();
        input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      };
      hold(0, true);
      frame();
      frame();
      hold(0, false);
      frame();
      assertEqual(run().join(","), "+tc,-tc", "one press");

      // inMove alone no longer sends buttons
      hold(0, true);
      input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      assertEqual(run().join(","), "", "buttons are IN_Commands'");

      // joy_enable 0 releases what the pad holds
      input.inCommands();
      cvarSet("joy_enable", "0");
      input.inCommands();
      assertEqual(run().join(","), "+tc,-tc", "released");
    });
  } finally {
    cvarSet("joy_enable", "1");
    pad.buttons = pad.buttons.map(() => ({ pressed: false, value: 0 }));
    input.inCommands();
    unbindAll();
    run();
    keyState.keyDest = oldDest;
    cls.state = oldState;
    cls.signon = oldSignon;
    if (savedNav) Object.defineProperty(globalThis, "navigator", savedNav);
  }
});

Deno.test("vid_fullscreen asks the page for fullscreen and vid_windowed leaves it", async () => {
  const savedScreen = Object.getOwnPropertyDescriptor(globalThis, "screen");
  Object.defineProperty(globalThis, "screen", {
    configurable: true,
    value: { orientation: { lock: () => Promise.resolve() } },
  });

  await withFakeDom(async (dom) => {
    touch.touchInit(document.body);
    dom.document.fullscreenElement = null;
    dom.document.fire("fullscreenchange", {}); // reset state left by other tests

    assertEqual(cmd.cmdExists("vid_fullscreen"), true, "vid_fullscreen");
    assertEqual(cmd.cmdExists("vid_windowed"), true, "vid_windowed");

    let entered = 0;
    let left = 0;
    const root = {
      requestFullscreen() {
        entered++;
        dom.document.fullscreenElement = root;
        return Promise.resolve();
      },
    };
    dom.document.documentElement = root;
    dom.document.exitFullscreen = () => {
      left++;
      dom.document.fullscreenElement = null;
      return Promise.resolve();
    };

    try {
      cmd.cbufAddText("vid_fullscreen\n");
      cmd.cbufExecute();
      await flush();
      assertEqual(entered, 1, "vid_fullscreen enters fullscreen");

      cmd.cbufAddText("vid_windowed\n");
      cmd.cbufExecute();
      await flush();
      assertEqual(left, 1, "vid_windowed leaves it");

      // Already windowed: nothing to exit
      cmd.cbufAddText("vid_windowed\n");
      cmd.cbufExecute();
      await flush();
      assertEqual(left, 1, "vid_windowed in a window does nothing");

      // An imported QS or IW config's "vid_fullscreen 0" leaves, "1" enters
      cmd.cbufAddText("vid_fullscreen 1\n");
      cmd.cbufExecute();
      await flush();
      assertEqual(entered, 2, "vid_fullscreen 1 enters fullscreen");
      cmd.cbufAddText('vid_fullscreen "0"\n');
      cmd.cbufExecute();
      await flush();
      assertEqual(entered, 2, "vid_fullscreen 0 doesn't ask for fullscreen");
      assertEqual(left, 2, "vid_fullscreen 0 leaves fullscreen");
    } finally {
      dom.document.fullscreenElement = null;
      dom.document.fire("fullscreenchange", {});
      delete dom.document.documentElement;
      delete dom.document.exitFullscreen;
      if (savedScreen) Object.defineProperty(globalThis, "screen", savedScreen);
      else delete globalThis.screen;
    }
  });
});

Deno.test("the mouse and touch turn nothing in a paused game or the console, and don't pile up", async () => {
  const { cl } = await import("../../../src/client/session.ts");
  const { touchState } = await import(
    "../../../src/platform/browser/touch/touch_state.ts"
  );
  const oldDest = keyState.keyDest;
  const oldPaused = cl.paused;
  const oldYaw = cl.viewangles[1];
  try {
    withFakeDom((dom) => {
      dom.document.pointerLockElement = dom.body;
      dom.document.fire("pointerlockchange", {});
      const mouse = (dx) =>
        dom.body.fire("mousemove", { movementX: dx, movementY: 0 });

      keyState.keyDest = keyCodes.key_game;
      cl.paused = 0;
      mouse(4);
      assertEqual(input.inMouseMove().mx !== 0, true, "turns in game");

      // Not while paused, in a chat line or the console, and not later either
      for (
        const [dest, paused] of [
          [keyCodes.key_game, 1],
          [keyCodes.key_message, 0],
          [keyCodes.key_console, 0],
        ]
      ) {
        keyState.keyDest = dest;
        cl.paused = paused;
        mouse(4);
        assertEqual(input.inMouseMove().mx, 0, "held " + dest + "/" + paused);
      }
      keyState.keyDest = keyCodes.key_game;
      cl.paused = 0;
      assertEqual(input.inMouseMove().mx, 0, "nothing piled up");

      // Touch and gyro look: the same, and drained
      touch.touchInit(document.body);
      touch.touchEnable();
      cl.viewangles[1] = 0;
      cl.paused = 1;
      touchState.lookYaw = 5;
      input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      assertEqual(cl.viewangles[1], 0, "paused: touch look held");
      cl.paused = 0;
      input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      assertEqual(cl.viewangles[1], 0, "touch look didn't pile up");
      touchState.lookYaw = 5;
      input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      assertEqual(cl.viewangles[1] !== 0, true, "touch look turns in game");
      touch.touchDisable();
    });
  } finally {
    keyState.keyDest = oldDest;
    cl.paused = oldPaused;
    cl.viewangles[1] = oldYaw;
  }
});

Deno.test("force_centerview levels the view", async () => {
  const { cl } = await import("../../../src/client/session.ts");
  const old = cl.viewangles[0];
  try {
    withFakeDom(() => {
      cl.viewangles[0] = 40;
      cmd.cmdExecuteString("force_centerview");
      assertEqual(cl.viewangles[0], 0, "pitch");
    });
  } finally {
    cl.viewangles[0] = old;
  }
});

Deno.test("Option on a Mac types its ASCII character, Alt elsewhere stays a chord", () => {
  withFakeDom((dom) => {
    unbindAll();
    const saved = inWebPort.keyEvent;
    const seen = [];
    inWebPort.keyEvent = (key, down, text) => {
      if (down) seen.push([key, text]);
    };
    const old = Object.getOwnPropertyDescriptor(navigator, "platform");
    const press = (props) => {
      dom.document.fire("keydown", makeEvent(props));
      dom.document.fire("keyup", makeEvent({ code: props.code }));
    };
    try {
      Object.defineProperty(navigator, "platform", {
        value: "MacIntel",
        configurable: true,
      });
      press({ code: "KeyL", key: "@", altKey: true });
      press({ code: "KeyL", key: "¬", altKey: true });
      press({ code: "KeyN", key: "Dead", altKey: true });
      press({ code: "KeyL", key: "l", altKey: true, ctrlKey: true });
      assertEqual(
        JSON.stringify(seen.splice(0)),
        JSON.stringify([[108, 64], [108, 0], [110, 0], [108, null]]),
        "Mac",
      );

      Object.defineProperty(navigator, "platform", {
        value: "Win32",
        configurable: true,
      });
      press({ code: "KeyL", key: "l", altKey: true });
      assertEqual(
        JSON.stringify(seen.splice(0)),
        JSON.stringify([[108, null]]),
        "Windows",
      );
    } finally {
      inWebPort.keyEvent = saved;
      if (old) Object.defineProperty(navigator, "platform", old);
      else delete navigator.platform;
    }
  });
});
