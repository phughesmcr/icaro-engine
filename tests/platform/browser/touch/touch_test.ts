// touch.ts: aim assist and the weapon wheel.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertNear } from "../../../support/assert.ts";
import { menuState } from "../../../../src/ui/menu/menu_state.ts";
import { keyState } from "../../../../src/console/keys/key_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../../src/render/world_surfaces.ts");
const cvar = await import("../../../../src/console/cvar.ts");
const touch = await import("../../../../src/platform/browser/touch/touch.ts");
const aim_assist = await import("../../../../src/platform/ports/aim_assist.ts");
const q = await import("../../../../src/games/quake/constants.ts");

function registerCvars() {
  if (cvar.cvarFindVar("touch_aimassist") === null) {
    touch.touchRegisterCvars();
  }
  if (cvar.cvarFindVar("sv_aim") === null) {
    // server_init.ts's sv_aim, without importing the server
    cvar.cvarRegisterVariable({ name: "sv_aim", string: "0.93", value: 0.93 });
  }
}

Deno.test("aim assist levels map to sv_aim cones, clamped and rounded", () => {
  assertEqual(aim_assist.touchAimAssistCone(0), 1, "level 0 is off");
  assertEqual(aim_assist.touchAimAssistCone(2), 0.93, "level 2 is Quake's");
  assertEqual(aim_assist.touchAimAssistCone(4), 0.8, "level 4 is the widest");
  assertEqual(aim_assist.touchAimAssistLevel(2.6), 3, "rounds");
  assertEqual(aim_assist.touchAimAssistLevel(-3), 0, "clamps below");
  assertEqual(aim_assist.touchAimAssistLevel(9), 4, "clamps above");
});

Deno.test("touch_aimassist writes sv_aim only when it changes", () => {
  registerCvars();
  const sv_aim = cvar.cvarFindVar("sv_aim");
  const oldAim = sv_aim.string;
  const oldLevel = touch.touch_aimassist.string;
  const level = (s) => cvar.cvarSet("touch_aimassist", s);

  try {
    // At the default level, a console sv_aim stands
    cvar.cvarSet("sv_aim", "0.5");
    level("0");
    touch.touchAimAssistFrame();
    assertNear(sv_aim.value, 0.5, 1e-9, "default level leaves sv_aim alone");

    // A saved level other than the default is applied on the first frame
    level("3");
    touch.touchAimAssistFrame();
    assertNear(sv_aim.value, 0.87, 1e-9, "level 3 applied");

    // Later console edits stand until the level changes again
    cvar.cvarSet("sv_aim", "0.95");
    touch.touchAimAssistFrame();
    assertNear(sv_aim.value, 0.95, 1e-9, "console edit kept");

    level("0");
    touch.touchAimAssistFrame();
    assertNear(sv_aim.value, 1, 1e-9, "level 0 turns autoaim off");

    // Out of range or between levels: clamped and rounded
    level("9");
    touch.touchAimAssistFrame();
    assertNear(sv_aim.value, 0.8, 1e-9, "clamped to level 4");
    level("2.6");
    touch.touchAimAssistFrame();
    assertNear(sv_aim.value, 0.87, 1e-9, "rounded to level 3");
  } finally {
    level(oldLevel);
    touch.touchAimAssistFrame();
    cvar.cvarSet("sv_aim", oldAim);
  }
});

Deno.test("the Touch Controls page's last row is the Aim Assist slider", async () => {
  const cmd = await import("../../../../src/console/cmd.ts");
  const keys = await import("../../../../src/console/keys/keys.ts");
  const keyCodes = await import("../../../../src/platform/key_codes.ts");
  const menu = await import("../../../../src/games/quake/menu.ts");
  const menu_dispatch = await import(
    "../../../../src/ui/menu/dispatch.ts"
  );
  const menu_state_ns = await import(
    "../../../../src/ui/menu/menu_state.ts"
  );

  const hadWindow = "window" in globalThis;
  if (!hadWindow) globalThis.window = { devicePixelRatio: 1 };
  const oldLevel = touch.touch_aimassist.string;
  let sv_aim = null;
  let oldAim = "1";
  try {
    cmd.cbufInit();
    cmd.cmdInit();
    keys.keyInit();
    menu.mInit();
    registerCvars();
    sv_aim = cvar.cvarFindVar("sv_aim");
    oldAim = sv_aim.string;
    // a saved level that isn't in use: the slider goes by sv_aim
    cvar.cvarSet("touch_aimassist", "2");
    cvar.cvarSet("sv_aim", "1");

    // Options row 14 opens Touch Controls
    cmd.cmdExecuteString("menu_options");
    for (let i = 0; i < 64 && menu_dispatch.mAgentState().cursor !== 14; i++) {
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_touch,
      "Touch Controls open",
    );

    // Wrap to row 0, then up once to the last row (whatever rows come before)
    for (let i = 0; i < 64 && menu_dispatch.mAgentState().cursor !== 0; i++) {
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
    menu_dispatch.mKeydown(keyCodes.K_UPARROW);

    menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    assertEqual(touch.touch_aimassist.value, 1, "right steps up from off");
    assertNear(sv_aim.value, 0.97, 1e-9, "and sets sv_aim");
    // level 2, the one saved before, is written too
    menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    assertNear(sv_aim.value, 0.93, 1e-9, "level 2");

    // sv_aim set elsewhere (console, Autoaim row) moves the slider
    cvar.cvarSet("sv_aim", "0.87");
    menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    assertEqual(touch.touch_aimassist.value, 4, "steps from sv_aim's level");
    menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    assertEqual(touch.touch_aimassist.value, 4, "stops at the widest");
    for (let i = 0; i < 6; i++) menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
    assertEqual(touch.touch_aimassist.value, 0, "stops at off");
  } finally {
    cvar.cvarSet("touch_aimassist", oldLevel);
    if (sv_aim !== null) cvar.cvarSet("sv_aim", oldAim);
    keyState.keyDest = keyCodes.key_game;
    if (!hadWindow) delete globalThis.window;
  }
});

// Weapon wheel geometry and the overlay-button rule (port-roadmap items 11, 12)
const IN = 30;

const OUT = 190;

Deno.test("wheel: slots run clockwise from straight up", () => {
  const r = 90;
  const s = Math.SQRT1_2 * r;
  const cases = [
    [0, -r, 1],
    [s, -s, 2],
    [r, 0, 3],
    [s, s, 4],
    [0, r, 5],
    [-s, s, 6],
    [-r, 0, 7],
    [-s, -s, 8],
  ];

  for (const [dx, dy, slot] of cases) {
    assertEqual(
      touch.touchWheelSlotAt(dx, dy, IN, OUT),
      slot,
      `(${dx}, ${dy})`,
    );
  }
});

Deno.test("wheel: sector edges and the wrap past slot 1", () => {
  // 20 degrees either side of up is still slot 1; 25 degrees is the next slot
  const at = (deg) =>
    touch.touchWheelSlotAt(
      Math.sin(deg * Math.PI / 180) * 100,
      -Math.cos(deg * Math.PI / 180) * 100,
      IN,
      OUT,
    );
  assertEqual(at(20), 1, "+20");
  assertEqual(at(-20), 1, "-20");
  assertEqual(at(25), 2, "+25");
  assertEqual(at(-25), 8, "-25");
  assertEqual(at(180), 5, "180");
  assertEqual(at(350), 1, "350");
});

Deno.test("wheel: dead zone and far distance select nothing", () => {
  assertEqual(touch.touchWheelSlotAt(0, 0, IN, OUT), null, "centre");
  assertEqual(
    touch.touchWheelSlotAt(0, -29, IN, OUT),
    null,
    "inside dead zone",
  );
  assertEqual(
    touch.touchWheelSlotAt(0, -31, IN, OUT),
    1,
    "just outside dead zone",
  );
  assertEqual(touch.touchWheelSlotAt(0, -191, IN, OUT), null, "too far");
});

function weapons() {
  const out = [];
  for (let i = 0; i < 8; i++) out.push({ owned: false, ammo: false });
  return out;
}

Deno.test("wheel: weapons come from items and ammo stats", () => {
  const stats = new Int32Array(q.MAX_CL_STATS);
  stats[q.STAT_SHELLS] = 25;
  stats[q.STAT_ROCKETS] = 0;
  const w = touch.touchWheelWeapons(
    q.IT_AXE | q.IT_SHOTGUN | q.IT_ROCKET_LAUNCHER,
    stats,
    weapons(),
  );

  assertEqual(w[0].owned && w[0].ammo, true, "axe is owned and needs no ammo");
  assertEqual(w[1].owned && w[1].ammo, true, "shotgun with shells");
  assertEqual(w[2].owned, false, "no super shotgun");
  assertEqual(w[6].owned, true, "rocket launcher owned");
  assertEqual(w[6].ammo, false, "rocket launcher without rockets is dim");
  assertEqual(w[7].owned, false, "no lightning");
});

Deno.test("wheel: an unowned slot cancels, an owned one selects", () => {
  const stats = new Int32Array(q.MAX_CL_STATS);
  const w = touch.touchWheelWeapons(q.IT_AXE | q.IT_SHOTGUN, stats, weapons());

  assertEqual(touch.touchWheelSelect(0, -90, IN, OUT, w), 1, "axe (up)");
  assertEqual(
    touch.touchWheelSelect(64, -64, IN, OUT, w),
    2,
    "shotgun (up-right)",
  );
  assertEqual(
    touch.touchWheelSelect(0, 90, IN, OUT, w),
    null,
    "slot 5 not owned",
  );
  assertEqual(touch.touchWheelSelect(0, 0, IN, OUT, w), null, "centre");
});

Deno.test("buttons: quick save and load need a local single-player game", () => {
  const out = { save: false, load: false, console: false, chat: false };

  touch.touchButtonsVisible(true, false, false, out);
  assertEqual(out.save, true, "sp save");
  assertEqual(out.load, false, "sp load without a slot");
  assertEqual(out.console, true, "sp console");
  assertEqual(out.chat, false, "sp chat");

  touch.touchButtonsVisible(true, false, true, out);
  assertEqual(out.load, true, "sp load with a slot");

  touch.touchButtonsVisible(false, true, true, out);
  assertEqual(out.save, false, "mp save");
  assertEqual(out.load, false, "mp load even with a slot");
  assertEqual(out.chat, true, "mp chat");
  assertEqual(out.console, true, "mp console");

  touch.touchButtonsVisible(false, false, true, out);
  assertEqual(
    out.save || out.load || out.console || out.chat,
    false,
    "demo or menu: nothing",
  );
});

Deno.test("buttons: the bar shrinks to fit a narrow screen", () => {
  // touch_size 2 on a 320 px portrait screen: four buttons from x = 100
  const s = touch.touchBarScale(2, 100, 320, 4);
  if (!(s < 2 && s >= 0.5)) throw new Error(`scale ${s}`);
  const end = 100 + 4 * 44 * s + 3 * 6;
  if (end > 320 - 12 + 1e-9) throw new Error(`row ends at ${end}`);

  assertEqual(
    touch.touchBarScale(1, 60, 844, 4),
    1,
    "room to spare keeps touch_size",
  );
  assertEqual(touch.touchBarScale(1, 60, 100, 4), 0.5, "never below 0.5");
  assertEqual(touch.touchBarScale(1.5, 60, 320, 0), 1.5, "nothing shown");
  assertEqual(touch.touchBarScale(1.5, 60, 0, 4), 1.5, "no window");
});

// DOM-level: tap versus hold on WPN▶
const cmd = await import("../../../../src/console/cmd.ts");

const client = await import("../../../../src/client/session.ts");

const cl_input = await import("../../../../src/client/input.ts");
const { wireInput } = await import("../../../../src/wire/client.ts");
wireInput(null);

function makeEl() {
  const listeners = new Map();
  return {
    style: {},
    children: [],
    textContent: "",
    appendChild(c) {
      this.children.push(c);
      return c;
    },
    addEventListener(t, l) {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push(l);
    },
    removeEventListener(t, l) {
      const list = listeners.get(t);
      if (list !== undefined && list.includes(l)) {
        list.splice(list.indexOf(l), 1);
      }
    },
    getBoundingClientRect() {
      return { left: 500, top: 300, width: 56, height: 56 };
    },
    fire(t, e) {
      for (const l of (listeners.get(t) || []).slice()) l(e);
    },
  };
}

Deno.test("wheel: tap cycles; hold, slide and release sends the slot; release off-slot cancels; DOWN holds +movedown", async () => {
  const all = [];
  const docTarget = makeEl();
  const body = makeEl();
  docTarget.body = body;
  docTarget.visibilityState = "visible";
  docTarget.createElement = () => {
    const el = makeEl();
    all.push(el);
    return el;
  };
  const winTarget = makeEl();

  const saved = {};
  for (const name of ["document", "window", "innerWidth", "innerHeight"]) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  }
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: docTarget,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: winTarget,
  });
  Object.defineProperty(globalThis, "innerWidth", {
    configurable: true,
    value: 640,
  });
  Object.defineProperty(globalThis, "innerHeight", {
    configurable: true,
    value: 480,
  });

  const savedItems = client.cl.items;
  const impulses = [];
  cmd.cbufInit();
  cmd.cmdAddCommand("impulse", () => impulses.push(cmd.cmdArgv(1)));

  try {
    client.cl.items = q.IT_AXE | q.IT_SHOTGUN | q.IT_ROCKET_LAUNCHER;
    touch.touchInit(body);
    touch.touchEnable();

    const wpn = all.find((e) => e.textContent === "WPN▶");
    if (wpn === undefined) throw new Error("WPN button not created");
    const ev = (type, x, y) => ({
      type,
      changedTouches: [{ identifier: 7, clientX: x, clientY: y }],
      targetTouches: [],
      preventDefault() {},
    });
    const run = () => cmd.cbufExecute();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));

    // Quick tap: impulse 10 on release
    wpn.fire("touchstart", ev("touchstart", 528, 328));
    wpn.fire("touchend", ev("touchend", 528, 328));
    run();
    assertEqual(impulses.join(","), "10", "tap cycles");

    // Hold: the wheel opens centred on the button, (528, 328), inside the
    // 640x480 view. Slot 7 (rocket launcher) is straight left of it.
    impulses.length = 0;
    wpn.fire("touchstart", ev("touchstart", 528, 328));
    await wait(360);
    wpn.fire("touchmove", ev("touchmove", 528 - 92, 328));
    wpn.fire("touchend", ev("touchend", 528 - 92, 328));
    run();
    assertEqual(impulses.join(","), "7", "rocket launcher slot");

    // Release over an unowned slot (straight down is 5): cancel, and a
    // long hold is not a tap
    impulses.length = 0;
    wpn.fire("touchstart", ev("touchstart", 528, 328));
    await wait(360);
    wpn.fire("touchmove", ev("touchmove", 528, 328 + 92));
    wpn.fire("touchend", ev("touchend", 528, 328 + 92));
    run();
    assertEqual(impulses.length, 0, "unowned slot cancels");

    // Release in the middle: cancel
    wpn.fire("touchstart", ev("touchstart", 528, 328));
    await wait(360);
    wpn.fire("touchend", ev("touchend", 528, 328));
    run();
    assertEqual(impulses.length, 0, "release at the centre cancels");

    // A second finger cancelled on WPN▶ leaves the first finger's wheel open
    const ev2 = (type, id, x, y) => ({
      type,
      changedTouches: [{ identifier: id, clientX: x, clientY: y }],
      targetTouches: [],
      preventDefault() {},
    });
    wpn.fire("touchstart", ev("touchstart", 528, 328));
    await wait(360);
    wpn.fire("touchstart", ev2("touchstart", 9, 540, 340));
    wpn.fire("touchcancel", ev2("touchcancel", 9, 540, 340));
    wpn.fire("touchmove", ev("touchmove", 528 - 92, 328));
    wpn.fire("touchend", ev("touchend", 528 - 92, 328));
    run();
    assertEqual(
      impulses.join(","),
      "7",
      "other finger cancelled: the wheel still selects",
    );

    // The wheel's own finger cancelled: no impulse
    impulses.length = 0;
    wpn.fire("touchstart", ev("touchstart", 528, 328));
    await wait(360);
    wpn.fire("touchmove", ev("touchmove", 528 - 92, 328));
    wpn.fire("touchcancel", ev("touchcancel", 528 - 92, 328));
    wpn.fire("touchend", ev("touchend", 528 - 92, 328));
    run();
    assertEqual(impulses.length, 0, "cancel sends nothing");

    // Releasing all buttons (focus loss, menu) with the wheel open: no
    // impulse, and the pending hold timer is cleared too
    wpn.fire("touchstart", ev("touchstart", 528, 328));
    await wait(360);
    wpn.fire("touchmove", ev("touchmove", 528 - 92, 328));
    touch.touchReleaseButtons();
    wpn.fire("touchend", ev("touchend", 528 - 92, 328));
    wpn.fire("touchstart", ev("touchstart", 528, 328));
    touch.touchReleaseButtons();
    await wait(360);
    wpn.fire("touchend", ev("touchend", 528, 328));
    run();
    assertEqual(
      impulses.length,
      0,
      "release-all closes the wheel and its timer",
    );

    // DOWN holds +movedown while touched and lets go on touchend,
    // touchcancel and release-all
    const down = all.find((e) => e.textContent === "DOWN");
    if (down === undefined) throw new Error("DOWN button not created");
    cl_input.inDown.state = 0;
    down.fire("touchstart", ev("touchstart", 140, 40));
    assertEqual(cl_input.inDown.state & 1, 1, "DOWN held");
    down.fire("touchend", ev("touchend", 140, 40));
    assertEqual(cl_input.inDown.state & 1, 0, "DOWN let go on touchend");
    down.fire("touchstart", ev("touchstart", 140, 40));
    down.fire("touchcancel", ev("touchcancel", 140, 40));
    assertEqual(cl_input.inDown.state & 1, 0, "DOWN let go on touchcancel");
    down.fire("touchstart", ev("touchstart", 140, 40));
    touch.touchReleaseButtons();
    assertEqual(cl_input.inDown.state & 1, 0, "DOWN let go on release-all");
    cl_input.inDown.state = 0;

    touch.touchDisable();
  } finally {
    client.cl.items = savedItems;
    for (const name in saved) {
      if (saved[name] === undefined) delete globalThis[name];
      else Object.defineProperty(globalThis, name, saved[name]);
    }
  }
});
