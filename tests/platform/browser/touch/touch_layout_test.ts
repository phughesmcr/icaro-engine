import { assert, assertEqual, assertExists } from "../../../support/assert.ts";
import {
  type FakeElement,
  makeInputDom,
  withFakeGlobals,
} from "../../../support/fake_input_dom.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
import { fingers } from "../../../support/touch_input.ts";
import { menuState } from "../../../../src/ui/menu/menu_state.ts";
import { cmdState } from "../../../../src/console/cmd_state.ts";
import { cvarState } from "../../../../src/console/cvar_state.ts";
import {
  type TLButtonOut,
  tlState,
} from "../../../../src/platform/browser/touch/touch_layout.ts";
import { Model } from "../../../../src/sim/model/types.ts";
import { keyState } from "../../../../src/console/keys/key_state.ts"; // Touch HUD layout profiles (touch_layout.ts), the touch controls placing
// buttons from them (touch.ts), and the layout editor (touch_editor.ts)

// Bootstrap the renderer's circular module graph in its safe order
await import("../../../../src/render/world_surfaces.ts");

const cmd = await import("../../../../src/console/cmd.ts");
const cvar = await import("../../../../src/console/cvar.ts");
const tl = await import(
  "../../../../src/platform/browser/touch/touch_layout.ts"
);
const touch = await import("../../../../src/platform/browser/touch/touch.ts");
const editor = await import(
  "../../../../src/platform/browser/touch/touch_editor.ts"
);
import { sbarState } from "../../../../src/games/quake/status_bar_state.ts";
const sbar = await import("../../../../src/games/quake/status_bar.ts");
const { touchPort, touchSetFootprint } = await import(
  "../../../../src/platform/ports/touch_port.ts"
);
// as sbarInit does
touchSetFootprint(sbar.sbarGetFootprint);
const sbar_common = await import(
  "../../../../src/games/quake/status_bar_common.ts"
);
const hud_cvars = await import("../../../../src/games/shared/hud_cvars.ts");
const { cl } = await import("../../../../src/client/session.ts");
const { vid } = await import("../../../../src/platform/vid_state.ts");
import { TC_Set } from "../../../support/client_bind.ts";
const { drawSetExternals } = await import("../../../../src/ui/canvas.ts");
const { wireInput } = await import("../../../../src/wire/client.ts");
wireInput(null);
// The drivers this file loads, as a root's compose installs them
const { inputDriverDefaults, inputDriverInstall } = await import(
  "../../../../src/platform/ports/input_port.ts"
);
const { touchDriver } = await import(
  "../../../../src/platform/browser/touch/touch.ts"
);
inputDriverInstall({ ...inputDriverDefaults, ...touchDriver });
const { vidDriverInstall } = await import(
  "../../../../src/platform/vid_state.ts"
);
const { videoDriver } = await import(
  "../../../../src/platform/browser/video.ts"
);
vidDriverInstall(videoDriver);

// Keep the tests off Deno's own localStorage, which persists on disk
const memoryStorage = new Map<string, string>();
tl.tlSetStorage({
  getItem: (k) => memoryStorage.get(k) ?? null,
  setItem: (k, v) => memoryStorage.set(k, String(v)),
});

// MODEL

// For tlButton and tlCustom to fill
const blank = (): TLButtonOut => ({
  cx: NaN,
  cy: NaN,
  size: NaN,
  hidden: false,
  atDefault: false,
});

Deno.test("layouts: unreadable storage gives one default profile", () => {
  for (const text of [null, "", "not json", "[]", '{"profiles":5}', "null"]) {
    const s = tl.tlParse(text);
    assertEqual(s.profiles.length, 1, "one profile for " + text);
    assertEqual(s.active, "Layout 1", "active for " + text);
    assertEqual(
      Object.keys(s.profiles[0].buttons).length,
      0,
      "no overrides for " + text,
    );
  }
});

Deno.test("layouts: stored values are checked, clamped and capped", () => {
  const custom = [];
  for (let i = 0; i < 12; i++) {
    custom.push({
      label: "LONGLABEL",
      command: "say hi\nquit",
      slot: i === 0 ? 1 : 0,
      side: { size: 1 },
      up: { cx: 1e9, cy: 60 },
    });
  }
  const s = tl.tlParse(JSON.stringify({
    active: "Mine",
    profiles: [
      {
        name: "Mine",
        buttons: {
          "touch-fire": {
            hidden: true,
            side: { cx: 300, cy: -5, size: 999 },
            up: { cx: 9, cy: "x", size: 70 },
          },
          "touch-jump": { cx: 300, cy: 300, side: 5, up: null }, // no places
          "touch-chat": { hidden: true, side: { cx: 5, cy: 5 } },
          "touch-pause": { hidden: true }, // the menu button can't be hidden
          nonsense: { cx: 1 },
        },
        custom,
      },
      { name: "Mine" }, // same name: renamed
      7, // not a profile
      [], // nor is this
      ...Array.from({ length: 10 }, (_, i) => ({ name: "P" + i })),
    ],
  }));

  assertEqual(s.profiles.length, tl.TL_MAX_PROFILES, "profiles capped");
  assertEqual(s.active, "Mine", "active kept");
  assertEqual(s.profiles[1].name, "Mine 2", "duplicate name made unique");
  const p = s.profiles[0];
  const fire = p.buttons["touch-fire"];
  assertEqual(fire.side.cx + "," + fire.side.cy, "300,0", "clamped");
  assertEqual(fire.side.size, tl.TL_MAX_SIZE, "size clamped");
  assertEqual(fire.up.cx, undefined, "half a place is no place");
  assertEqual(fire.up.size, 70, "but its size is kept");
  assertEqual(fire.hidden, true, "hidden kept");
  const jump = p.buttons["touch-jump"];
  assertEqual(Object.keys({ ...jump.side, ...jump.up }).length, 0, "defaults");
  assertEqual(jump.hidden, false, "shown, as it starts");
  assertEqual(p.buttons["touch-chat"].hidden, true, "bar button hidden");
  assertEqual(
    p.buttons["touch-chat"].side.cx,
    undefined,
    "bar buttons don't move",
  );
  assertEqual(p.buttons["touch-pause"], undefined, "menu button dropped");
  assertEqual(p.buttons["nonsense"], undefined, "unknown id dropped");
  assertEqual(p.custom.length, tl.TL_MAX_CUSTOM, "custom buttons capped");
  assertEqual(p.custom[0].label, "LONGLA", "label cut to 6");
  assertEqual(p.custom[0].command, "say hi quit", "newline removed");
  assertEqual(p.custom[0].side.size, tl.TL_MIN_SIZE, "custom size clamped");
  assertEqual(p.custom[0].up.cx, 4000, "custom place clamped");
  assertEqual(
    p.custom.map((c) => c.slot).sort().join(""),
    "01234567",
    "each has its own default place",
  );

  // An unknown active name falls back to the first profile
  const t = tl.tlParse(JSON.stringify({ active: "Gone", profiles: [{}] }));
  assertEqual(t.active, "Layout 1", "unknown active");
});

Deno.test("layouts: buttons, custom buttons and profiles", () => {
  tl.tlSetStore(tl.tlParse(null));
  const at = (id: string, upright: boolean) => {
    const b = tl.tlButton(id, upright, blank());
    return `${b.cx},${b.cy},${b.size}`;
  };

  assertEqual(at("touch-fire", false), "100,112,88", "FIRE default");
  assertEqual(at("touch-fire", true), "60,140,88", "FIRE upright default");
  const v = tlState.tlVersion;
  tl.tlMoveButton("touch-fire", false, 70, 48);
  assertEqual(tlState.tlVersion > v, true, "a change bumps the version");
  tl.tlSizeButton("touch-fire", false, 80);
  assertEqual(at("touch-fire", false), "70,48,80", "FIRE moved");
  assertEqual(at("touch-fire", true), "60,140,88", "not the other way up");
  tl.tlSizeButton("touch-fire", true, 100);
  assertEqual(at("touch-fire", true), "60,140,100", "resized where it was");
  tl.tlMoveButton("touch-fire", true, 90, 300);
  assertEqual(at("touch-fire", false), "70,48,80", "its side place stays");
  // SAVE, LOAD and CON start hidden, to leave the top to the HUD
  for (const id of ["touch-quicksave", "touch-quickload", "touch-console"]) {
    assertEqual(tl.tlHidden(id), true, id);
  }
  assertEqual(tl.tlHidden("touch-chat"), false, "CHAT shown");
  tl.tlHideButton("touch-console", false);
  assertEqual(tl.tlHidden("touch-console"), false, "CON shown");
  tl.tlHideButton("touch-console", true);
  assertEqual(tl.tlHidden("touch-console"), true, "CON hidden");
  tl.tlHideButton("touch-pause", true);
  assertEqual(tl.tlHidden("touch-pause"), false, "the menu button stays");

  assertEqual(tl.tlAddCustom("GL", "impulse 6"), 0, "first custom button");
  const customAt = (i: number, upright: boolean) => {
    const b = tl.tlCustom(i, upright, blank());
    return `${b.cx},${b.cy},${b.size}`;
  };
  tl.tlMoveCustom(0, true, 200, 400);
  tl.tlSizeCustom(0, true, 60);
  tl.tlSetCustom(0, { command: "+attack" });
  assertEqual(customAt(0, true), "200,400,60", "moved upright");
  assertEqual(customAt(0, false), "240,110,52", "not on its side");
  assertEqual(tl.tlActive().custom[0].command, "+attack", "command set");
  assertEqual(tl.tlActive().custom[0].label, "GL", "label kept");

  // A new profile copies the current one; deleting goes back to the first
  const name = tl.tlAddProfile();
  assertEqual(name, "Layout 2", "new profile");
  assertEqual(tl.tlActive().custom.length, 1, "copied custom buttons");
  assertEqual(customAt(0, true), "200,400,60", "with their places");
  assertEqual(at("touch-fire", false), "70,48,80", "copied side places");
  assertEqual(at("touch-fire", true), "90,300,100", "and upright ones");
  assertEqual(tl.tlRenameActive("Layout 1"), "Layout 1 2", "unique rename");
  tl.tlHideButton("touch-fire", true);
  tl.tlResetButtons(true);
  assertEqual(at("touch-fire", true), "60,140,88", "reset upright");
  assertEqual(at("touch-fire", false), "70,48,80", "reset leaves its side");
  assertEqual(tl.tlHidden("touch-fire"), true, "and what is hidden");
  tl.tlResetButtons(false);
  assertEqual(at("touch-fire", false), "100,112,88", "reset on its side");
  assertEqual(customAt(0, true), "200,400,60", "reset keeps custom buttons");
  assertEqual(tl.tlDeleteActive(), true, "deleted");
  assertEqual(tl.tlStore().active, "Layout 1", "first profile active");
  assertEqual(
    at("touch-fire", true),
    "90,300,100",
    "the first profile kept its FIRE",
  );
  assertEqual(tl.tlHidden("touch-fire"), false, "shown there");
  assertEqual(tl.tlDeleteActive(), false, "the last profile stays");
  assertEqual(tl.tlSetActive("nope"), false, "no such profile");

  for (let i = 1; i < tl.TL_MAX_CUSTOM; i++) tl.tlAddCustom("", "");
  assertEqual(tl.tlAddCustom("", ""), -1, "custom buttons full");
  const second = customAt(1, false);
  tl.tlRemoveCustom(0);
  assertEqual(tl.tlActive().custom.length, tl.TL_MAX_CUSTOM - 1, "removed");
  assertEqual(customAt(0, false), second, "the others stay where they are");
  const last = tl.tlAddCustom("", "");
  assertEqual(customAt(last, false), "240,110,52", "a new one fills the gap");
  tl.tlSetStore(tl.tlParse(null));
});

Deno.test("layouts: custom buttons run commands as Key_Event runs bindings", () => {
  assertEqual(tl.tlBindDown("+attack", 1001), "+attack 1001\n", "+ down");
  assertEqual(tl.tlBindUp("+attack", 1001), "-attack 1001\n", "+ up");
  assertEqual(tl.tlBindDown("impulse 9", 1002), "impulse 9\n", "plain down");
  assertEqual(tl.tlBindUp("impulse 9", 1002), "", "plain up");
  assertEqual(tl.tlBindDown("", 1003), "", "empty down");
  assertEqual(tl.tlBindUp("", 1003), "", "empty up");
});

Deno.test("layouts: saved to and read from storage", () => {
  try {
    tl.tlSetStore(tl.tlParse(null));
    tl.tlMoveButton("touch-fire", false, 200, 150);
    tl.tlMoveButton("touch-fire", true, 80, 250);
    tl.tlSave();
    const back = tl.tlParse(memoryStorage.get("icaro_touch_layouts") ?? null);
    const { side, up } = back.profiles[0].buttons["touch-fire"];
    assertEqual([side.cx, up.cx].join(), "200,80", "round trip, both ways up");
    // The second FIRE starts hidden, and stays shown once brought back
    const fire2 = () => tl.tlHidden("touch-fire2");
    tl.tlSetStore(back);
    assertEqual(fire2(), true, "hidden in a saved profile that left it");
    tl.tlHideButton("touch-fire2", false);
    tl.tlSetStore(tl.tlParse(memoryStorage.get("icaro_touch_layouts") ?? null));
    assertEqual(fire2(), false, "shown after reading back");
  } finally {
    tl.tlSetStore(tl.tlParse(null));
  }
});

// TOUCH CONTROLS AND EDITOR (fake DOM)

const dom = makeInputDom();
const { window: windowTarget, body } = dom;

function byId(id: string, root = body): FakeElement | null {
  for (const c of root.children) {
    if (c.id === id) return c;
    const found = byId(id, c);
    if (found !== null) return found;
  }
  return null;
}

// The first element under root that is wanted, or null
function find(
  wanted: (el: FakeElement) => boolean,
  root = body,
): FakeElement | null {
  if (wanted(root)) return root;
  for (const c of root.children) {
    const found = find(wanted, c);
    if (found !== null) return found;
  }
  return null;
}
const labelled = (text: string, root = body) =>
  find((el) => el.textContent === text, root);

const executed: string[] = [];
function registerTestCommands() {
  if (cmd.cmdExists("+tl")) return;
  cmd.cbufInit();
  cmd.cmdAddCommand("+tl", () => executed.push("+tl " + cmd.cmdArgv(1)));
  cmd.cmdAddCommand("-tl", () => executed.push("-tl " + cmd.cmdArgv(1)));
  cmd.cmdAddCommand("tlsay", () => executed.push("tlsay"));
}

function run() {
  cmd.cbufExecute();
  const out = executed.slice();
  executed.length = 0;
  return out;
}

function withFakeDom(fn: () => void) {
  return withFakeGlobals(dom, fn, { pointer: "(pointer: coarse)" });
}

function pointer(
  type: string,
  x: number,
  y: number,
  target: FakeElement | null,
) {
  return {
    type,
    pointerId: 7,
    clientX: x,
    clientY: y,
    target,
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
  };
}

function setup() {
  if (cvar.cvarFindVar("touch_size") === null) touch.touchRegisterCvars();
  registerTestCommands();
  run();
  touch.touchInit(body);
}

Deno.test("touch controls place, hide and add buttons from the active layout", () => {
  withFakeDom(() => {
    setup();
    tl.tlSetStore(tl.tlParse(null));
    try {
      touch.touchEnable();
      tl.tlMoveButton("touch-jump", false, 60, 70);
      tl.tlSizeButton("touch-jump", false, 80);
      tl.tlHideButton("touch-fire", true);
      tl.tlHideButton("touch-chat", true);
      tl.tlAddCustom("ATK", "+tl");
      tl.tlAddCustom("", "tlsay");
      touch.touchFrame(); // sees the new tlVersion

      const jump = byId("touch-jump");
      assertExists(jump);
      assertEqual(jump.style.width, "80px", "JUMP resized");
      assertEqual(
        jump.style.right,
        "calc(env(safe-area-inset-right, 0px) + 20px)",
        "JUMP moved",
      );
      assertEqual(
        jump.style.bottom,
        "calc(env(safe-area-inset-bottom, 0px) + 30px)",
        "JUMP raised",
      );
      assertEqual(byId("touch-fire")?.style.display, "none", "FIRE hidden");
      assertEqual(byId("touch-chat")?.style.display, "none", "CHAT hidden");

      const touched = fingers(body);
      const atk = byId("touch-custom-1");
      assertExists(atk, "custom button made");
      assertEqual(atk.textContent, "ATK", "its label");
      assertEqual(
        byId("touch-custom-2")?.textContent,
        "2",
        "no label: its number",
      );

      // Off-screen positions (a layout from a bigger screen) are kept on it
      tl.tlMoveCustom(1, false, 3000, 3000);
      tl.tlSizeCustom(1, false, 50);
      touch.touchFrame();
      assertEqual(
        byId("touch-custom-2")?.style.right,
        "calc(env(safe-area-inset-right, 0px) + 590px)",
        "clamped to the left edge",
      );

      // A +command is held while the finger stays, released on lift
      touched.downOn(1, "touch-custom-1");
      assertEqual(run().join("|"), "+tl 1001", "pressed");
      touched.up(1);
      assertEqual(run().join("|"), "-tl 1001", "released");
      touched.downOn(2, "touch-custom-2");
      touched.up(2);
      assertEqual(run().join("|"), "tlsay", "a plain command runs once");

      // Disabling the controls lets go of a held one
      touched.downOn(3, "touch-custom-1");
      run();
      touch.touchDisable();
      assertEqual(run().join("|"), "-tl 1001", "released on disable");

      // So does removing it, and changing its command
      touch.touchEnable();
      touched.downOn(4, "touch-custom-1");
      run();
      tl.tlSetCustom(0, { command: "tlsay" });
      touch.touchFrame();
      assertEqual(run().join("|"), "-tl 1001", "released on a new command");
      tl.tlRemoveCustom(1);
      touch.touchFrame();
      assertEqual(
        byId("touch-custom-2"),
        null,
        "removed button's element gone",
      );
    } finally {
      touch.touchDisable();
      tl.tlSetStore(tl.tlParse(null));
      touch.touchRelayout();
      run();
    }
  });
});

Deno.test("layout editor: shows the controls, drags a button, keeps keys from the game", () => {
  withFakeDom(() => {
    setup();
    tl.tlSetStore(tl.tlParse(null));
    try {
      tl.tlHideButton("touch-fire", true);
      tl.tlAddCustom("X", "tlsay");
      editor.teOpen();
      assertEqual(editor.teIsOpen(), true, "open");
      assertEqual(
        byId("touch-controls")?.style.display,
        "block",
        "controls shown",
      );
      assertEqual(
        byId("touch-fire")?.style.display,
        "flex",
        "hidden FIRE shown",
      );
      assertEqual(
        byId("touch-fire")?.style.borderStyle,
        "dashed",
        "and marked",
      );

      // The fake rects all cover the screen: the custom button is on top
      const layer = byId("touch-layout-editor");
      const down = pointer("pointerdown", 300, 300, layer);
      windowTarget.fire("pointerdown", down);
      assertEqual(down.stopped, true, "the game doesn't see the pointer");
      const start = tl.tlCustom(0, false, blank()).cx;
      windowTarget.fire("pointermove", pointer("pointermove", 280, 290, layer));
      windowTarget.fire("pointerup", pointer("pointerup", 280, 290, layer));
      assertEqual(
        tl.tlCustom(0, false, blank()).cx,
        start + 20,
        "dragged left",
      );
      assertEqual(tl.tlCustom(0, false, blank()).cy, 120, "and up");

      // Touch input does nothing while editing
      const touched = fingers(body);
      touched.downOn(5, "touch-custom-1");
      touched.up(5);
      assertEqual(run().length, 0, "no command while editing");

      // Keys stop at the editor; Escape closes it
      const key = {
        type: "keydown",
        key: "a",
        stopped: false,
        stopPropagation() {
          this.stopped = true;
        },
        preventDefault() {},
      };
      windowTarget.fire("keydown", key);
      assertEqual(key.stopped, true, "typed keys kept from the game");
      windowTarget.fire("keydown", {
        type: "keydown",
        key: "Escape",
        stopPropagation() {},
        preventDefault() {},
      });
      assertEqual(editor.teIsOpen(), false, "Escape closes");
      assertEqual(
        byId("touch-controls")?.style.display,
        "none",
        "controls hidden again",
      );
      assertEqual(
        byId("touch-fire")?.style.display,
        "none",
        "FIRE hidden again",
      );
      assertEqual(
        (windowTarget.listeners.get("keydown") || []).length,
        0,
        "listeners removed",
      );
    } finally {
      editor.teClose();
      tl.tlSetStore(tl.tlParse(null));
      touch.touchRelayout();
    }
  });
});

Deno.test("layout editor: brings the second FIRE back, and drags it from the stick side", () => {
  const { string, value } = touch.touch_lefthanded;
  withFakeDom(() => {
    setup();
    try {
      for (const mirror of [0, 1]) {
        tl.tlSetStore(tl.tlParse(null));
        touch.touch_lefthanded.string = String(mirror);
        touch.touch_lefthanded.value = mirror;
        touch.touchFrame();
        editor.teOpen();
        const layer = byId("touch-layout-editor");
        const [x, y] = fingers(body).centre("touch-fire2");
        const toCentre = mirror === 1 ? -20 : 20;
        windowTarget.fire("pointerdown", pointer("pointerdown", x, y, layer));
        windowTarget.fire("pointerup", pointer("pointerup", x, y, layer));
        labelled("Show")?.fire("click", {});
        assertEqual(tl.tlHidden("touch-fire2"), false, "shown");
        const before = tl.tlButton("touch-fire2", false, blank()).cx;
        windowTarget.fire("pointerdown", pointer("pointerdown", x, y, layer));
        windowTarget.fire(
          "pointermove",
          pointer("pointermove", x + toCentre, y, layer),
        );
        windowTarget.fire(
          "pointerup",
          pointer("pointerup", x + toCentre, y, layer),
        );
        assertEqual(
          tl.tlButton("touch-fire2", false, blank()).cx,
          before + 20,
          `further from its own edge, mirrored ${mirror}`,
        );
        editor.teClose();
      }
    } finally {
      editor.teClose();
      tl.tlSetStore(tl.tlParse(null));
      touch.touch_lefthanded.string = string;
      touch.touch_lefthanded.value = value;
      touch.touchFrame();
    }
  });
});

Deno.test("layout editor: each way up has its own buttons, also when turned mid-drag", () => {
  withFakeDom(() => {
    setup();
    const old = touch.touch_lefthanded.string;
    const { innerWidth, innerHeight } = windowTarget;
    const turn = (w: number, h: number) => {
      windowTarget.innerWidth = w;
      windowTarget.innerHeight = h;
      windowTarget.fire("resize", { type: "resize" });
    };
    const at = (upright: boolean) => {
      const b = tl.tlButton("touch-jump", upright, blank());
      return `${b.cx},${b.cy},${b.size}`;
    };
    try {
      for (const mirror of [0, 1]) {
        cvar.cvarSet("touch_lefthanded", String(mirror));
        const edge = mirror === 1 ? "left" : "right";
        const out = mirror === 1 ? 1 : -1; // away from the action-side edge
        tl.tlSetStore(tl.tlParse(null));
        turn(375, 812);
        touch.touchFrame();
        editor.teOpen();
        const layer = byId("touch-layout-editor");
        assertExists(layer);
        const fire = (type: string, x: number, y: number) =>
          windowTarget.fire(type, pointer(type, x, y, layer));
        assert(labelled("Upright: ", layer) !== null, "says it is upright");

        let [x, y] = fingers(body, 375, 812).centre("touch-jump");
        fire("pointerdown", x, y);
        fire("pointermove", x + 10 * out, y - 20);
        assertEqual(at(true), "58,68,64", "dragged upright");
        assertEqual(at(false), "48,48,64", "not on its side");

        // Turned with the finger still down: the drag ends where it was
        turn(812, 375);
        assert(labelled("On its side: ", layer) !== null, "says it turned");
        assertEqual(
          byId("touch-jump")?.style[edge],
          `calc(env(safe-area-inset-${edge}, 0px) + 16px)`,
          "JUMP where it is on its side",
        );
        fire("pointermove", x, y - 90);
        fire("pointerup", x, y - 90);
        assertEqual(at(true), "58,68,64", "upright kept");
        assertEqual(at(false), "48,48,64", "nothing moved");

        // JUMP is still picked: the slider changes this way up only
        const slider = find(
          (el) => "type" in el && el.type === "range",
          layer,
        );
        assertExists(slider);
        Object.assign(slider, { value: "90" });
        slider.fire("input", {});
        [x, y] = fingers(body, 812, 375).centre("touch-jump");
        fire("pointerdown", x, y);
        fire("pointermove", x + 30 * out, y - 5);
        fire("pointerup", x + 30 * out, y - 5);
        assertEqual(at(false), "78,53,90", "resized and dragged on its side");
        assertEqual(at(true), "58,68,64", "upright as it was");

        // A Reset first tapped the other way up does nothing on the first tap
        const reset = labelled("Reset", layer);
        assertExists(reset);
        reset.fire("click", {});
        turn(375, 812);
        reset.fire("click", {});
        assertEqual(at(true), "58,68,64", "asks again after the turn");
        reset.fire("click", {});
        assertEqual(at(true), "48,48,64", "upright reset");
        assertEqual(at(false), "78,53,90", "its side kept");
        editor.teClose();
        tl.tlSetStore(
          tl.tlParse(memoryStorage.get("icaro_touch_layouts") ?? null),
        );
        assertEqual(at(false), "78,53,90", "saved");
      }
    } finally {
      editor.teClose();
      turn(innerWidth, innerHeight);
      cvar.cvarSet("touch_lefthanded", old);
      tl.tlSetStore(tl.tlParse(null));
      touch.touchFrame();
    }
  });
});

Deno.test("touch_layout switches profiles", () => {
  tl.tlSetStore(tl.tlParse(JSON.stringify({
    profiles: [{ name: "One" }, { name: "Two Thumbs" }],
  })));
  try {
    withFakeGlobals(makeInputDom(), () => { // switching lays the controls out
      registerTestCommands();
      if (!cmd.cmdExists("touch_layout")) editor.teInit();
      cmd.cmdExecuteString("touch_layout Two Thumbs");
      assertEqual(tl.tlStore().active, "Two Thumbs", "switched");
      cmd.cmdExecuteString("touch_layout nope");
      assertEqual(tl.tlStore().active, "Two Thumbs", "unknown name ignored");
    });
  } finally {
    tl.tlSetStore(tl.tlParse(null));
  }
});

Deno.test("Touch Controls menu: Enter on Edit Layout opens the editor, the arrows don't", async () => {
  const keys = await import("../../../../src/console/keys/keys.ts");
  const keyCodes = await import("../../../../src/platform/key_codes.ts");
  const menu = await import("../../../../src/games/quake/menu.ts");
  const menu_dispatch = await import(
    "../../../../src/ui/menu/dispatch.ts"
  );
  const menu_state_ns = await import(
    "../../../../src/ui/menu/menu_state.ts"
  );
  using _window = "window" in globalThis ?
    null :
    stubGlobal("window", { devicePixelRatio: 1 });
  const savedCvars = [];
  try {
    cmd.cbufInit();
    cmd.cmdInit();
    keys.keyInit();
    menu.mInit();
    if (cvar.cvarFindVar("touch_size") === null) touch.touchRegisterCvars();
    // Stands in for teInit's command, so the test sees what the row runs
    let opened = 0;
    cmd.cmdAddCommand("touch_editlayout", () => {});
    const command = cmdState.cmdFunctions.get("touch_editlayout");
    assertExists(command);
    command.fn = () => opened++;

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

    // Find the row by what Enter does (other rows may come and go). Enter
    // steps the cvars of the rows it passes, put back in finally
    for (const v of cvarState.cvarVars.values()) {
      savedCvars.push([v.name, v.string]);
    }
    let row = -1;
    for (let i = 0; i < 64 && row < 0; i++) {
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      cmd.cbufExecute();
      if (opened > 0) row = menu_dispatch.mAgentState().cursor;
      else menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
    assertEqual(opened, 1, "a row opens the editor");
    assertEqual(
      menuState.mState,
      menu_state_ns.m_touch,
      "still in Touch Controls",
    );
    menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
    menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    cmd.cbufExecute();
    assertEqual(opened, 1, "arrows don't open it");
    assertEqual(
      menu_dispatch.mAgentState().cursor,
      row,
      "arrows don't move the row",
    );
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute();
    assertEqual(opened, 2, "Enter opens it again");
  } finally {
    for (const [name, value] of savedCvars) {
      if (cvar.cvarVariableString(name) !== value) cvar.cvarSet(name, value);
    }
    keyState.keyDest = keyCodes.key_game;
  }
});

Deno.test("held buttons let go when hidden or when the editor opens", async () => {
  const ci = await import("../../../../src/client/input.ts");
  withFakeDom(() => {
    setup();
    tl.tlSetStore(tl.tlParse(null));
    try {
      touch.touchEnable();
      tl.tlAddCustom("A", "+tl");
      touch.touchFrame();
      const a = byId("touch-custom-1");
      assertExists(a);

      const touched = fingers(body);
      touched.downOn(1, a.id);
      assertEqual(run().join("|"), "+tl 1001", "custom pressed");
      tl.tlSetCustom(0, { hidden: true });
      touch.touchFrame();
      assertEqual(run().join("|"), "-tl 1001", "released when hidden");

      tl.tlSetCustom(0, { hidden: false });
      touch.touchFrame();
      touched.downOn(2, a.id);
      run();
      editor.teOpen();
      assertEqual(run().join("|"), "-tl 1001", "released when editing");
      editor.teClose();

      touch.touchEnable();
      touched.downOn(3, "touch-fire");
      assertEqual(ci.inAttack.state & 1, 1, "FIRE held");
      tl.tlHideButton("touch-fire", true);
      touch.touchFrame();
      assertEqual(ci.inAttack.state & 1, 0, "FIRE let go when hidden");

      // A turned screen moves the controls from under the fingers
      tl.tlHideButton("touch-fire", false);
      touch.touchFrame();
      touched.downOn(4, "touch-fire");
      const [w, h] = [window.innerWidth, window.innerHeight];
      try {
        window.innerWidth = Math.min(w, h);
        window.innerHeight = Math.max(w, h) + 1;
        touch.touchFrame();
        assertEqual(ci.inAttack.state & 1, 0, "FIRE let go on a turn");
      } finally {
        window.innerWidth = w;
        window.innerHeight = h;
        touch.touchFrame();
      }
    } finally {
      editor.teClose();
      touch.touchDisable();
      tl.tlSetStore(tl.tlParse(null));
      touch.touchRelayout();
      run();
    }
  });
});

Deno.test("layout editor: a mirrored layout drags the other way", () => {
  withFakeDom(() => {
    setup();
    tl.tlSetStore(tl.tlParse(null));
    const old = touch.touch_lefthanded.string;
    try {
      cvar.cvarSet("touch_lefthanded", "1");
      tl.tlAddCustom("X", "tlsay");
      editor.teOpen();
      const layer = byId("touch-layout-editor");
      const start = tl.tlCustom(0, false, blank()).cx;
      windowTarget.fire("pointerdown", pointer("pointerdown", 300, 300, layer));
      windowTarget.fire("pointermove", pointer("pointermove", 280, 300, layer));
      windowTarget.fire("pointerup", pointer("pointerup", 280, 300, layer));
      // Measured from the left edge now, so moving left brings it closer
      assertEqual(
        tl.tlCustom(0, false, blank()).cx,
        start - 20,
        "dragged left",
      );
    } finally {
      editor.teClose();
      cvar.cvarSet("touch_lefthanded", old);
      tl.tlSetStore(tl.tlParse(null));
      touch.touchRelayout();
    }
  });
});

// THE HUD
//
// The default buttons keep off the HUD: status_bar.ts's sbarGetFootprint, read
// through tlHudEdges and tlHudLift by touchLayout.

const edges = (near: number, far: number, bottom: number, top: number) => ({
  near,
  far,
  bottom,
  top,
});
const blankEdges = () => edges(NaN, NaN, NaN, NaN);

Deno.test("HUD: footprint rectangles measured from the action-side edge", () => {
  // off centre, so the two sides give different edges
  const rect = { x: 100, y: 303, w: 480, h: 72 };
  const e = tl.tlHudEdges(rect, 812, 375, false, blankEdges());
  assertEqual([e.near, e.far, e.bottom, e.top].join(), "232,712,0,72", "right");
  tl.tlHudEdges(rect, 812, 375, true, e);
  assertEqual([e.near, e.far, e.bottom, e.top].join(), "100,580,0,72", "left");
  tl.tlHudEdges({ x: 24, y: 290, w: 156, h: 72 }, 812, 375, true, e);
  assertEqual(
    [e.near, e.far, e.bottom, e.top].join(),
    "24,180,13,85",
    "corner",
  );
  assertEqual(tl.tlHudOverlap(48, 48, 64, edges(0, 0, 0, 0)), false, "empty");
});

Deno.test("HUD: the least lift that clears every rectangle", () => {
  const m = tl.TL_HUD_MARGIN;
  const jump = { x: 48, y: 48, size: 64 };
  const fire = { x: 100, y: 112, size: 88 };
  const bar = edges(0, 400, 0, 72); // under both
  assertEqual(tl.tlHudLift([jump, fire], 2, [], 0, 300), 0, "no HUD");
  assertEqual(
    tl.tlHudLift([jump, fire], 2, [edges(166, 646, 0, 72)], 1, 300),
    0,
    "beside it",
  );
  // JUMP's bottom edge (16) to the bar's top and the margin
  assertEqual(
    tl.tlHudLift([jump, fire], 2, [bar], 1, 300),
    72 + m - 16,
    "bar",
  );
  // A column part way up, beside FIRE, in the way of that lift: rise past it
  const column = edges(0, 36, 100, 260);
  assertEqual(
    tl.tlHudLift([jump, fire], 2, [bar, column], 2, 300),
    260 + m - 16,
    "over the column",
  );
  // ...unless that's too high: then clear the bar alone
  assertEqual(
    tl.tlHudLift([jump, fire], 2, [bar, column], 2, 200),
    72 + m - 16,
    "the bar first",
  );
  // Too short a screen for that: up to the edge, if that clears the bar
  const least = 72 + m - 16;
  for (const [most, lift] of [[least - 1, 0], [least, least]]) {
    assertEqual(
      tl.tlHudLift([jump, fire], 2, [bar, column], 2, least - 2, most),
      lift,
      `${most} px of room`,
    );
  }
  // The column alone, where nothing touches it: no lift
  assertEqual(tl.tlHudLift([fire], 1, [column], 1, 300), 0, "clear");
});

// The fake screen at w x h, pixel ratio 2 (a touch screen's cap), for the
// HUD sweep: status_bar.ts and canvas.ts size the HUD from vid (status_bar.ts reads
// vidState's), 640x480 for the other HUD tests
const hudVid = vid;
hudVid.width = 640;
hudVid.height = 480;
hudVid.numpages = 1;
function hudScreen(w: number, h: number) {
  hudVid.width = w;
  hudVid.height = h;
  windowTarget.innerWidth = w;
  windowTarget.innerHeight = h;
  Object.assign(windowTarget, { devicePixelRatio: 2 });
}

// A button's box on the fake screen from its style, as { x, y, size }: its
// centre in from the action-side edge and up from the bottom, insets added
function shownButton(
  id: string,
  side: "left" | "right",
  inset: typeof INSETS[number],
) {
  const el = byId(id);
  assertExists(el);
  const px = (v: string) => {
    const match = /\+ (-?[\d.]+)px\)$/.exec(v);
    assertExists(match);
    return Number(match[1]);
  };
  const size = parseFloat(el.style.width);
  // A stick-side button is placed from the other edge
  const x = el.style[side] ?
    inset.side + px(el.style[side]) + size / 2 :
    windowTarget.innerWidth - inset.side - size / 2 -
    px(el.style[side === "right" ? "left" : "right"]);
  return {
    x,
    y: inset.bottom + px(el.style.bottom) + size / 2,
    size,
  };
}

// The last three are what Safari leaves of an iPhone 11 (with one tab, and with
// two) and of an SE
const PHONES = [
  [812, 375],
  [844, 390],
  [932, 430],
  [667, 375],
  [896, 350],
  [896, 304],
  [667, 331],
];
const TABLETS = [[1024, 768], [768, 1024], [1180, 820], [1366, 1024]];
// No notch, then iPhone notch and Dynamic Island insets in landscape
const INSETS = [
  { side: 0, bottom: 0 },
  { side: 47, bottom: 21 },
  { side: 59, bottom: 21 },
];

// A game's own buttons (icaro.json "touch"), as many as GAME_SHOWN of them
const GAME_SHOWN = 4;
const gameList = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    label: "G" + (i + 1),
    impulse: 30 + i,
    stat: null,
  }));

Deno.test("default buttons overlap neither each other nor the HUD, on phones and tablets", () => {
  // The default buttons never overlap each other (the lift moves them as one),
  // a game's among them
  const defaults = [...tl.TL_MOVABLE, ...tl.TL_GAME];
  for (const a of defaults) {
    for (const b of defaults) {
      // (buttons on opposite sides of the screen are placed from their own edge)
      if (a === b || a.stickSide !== b.stickSide) continue;
      const gap = Math.hypot(a.cx - b.cx, a.cy - b.cy) - (a.size + b.size) / 2;
      if (gap < 4) throw new Error(`${a.id} and ${b.id} ${gap} px apart`);
    }
  }
  withFakeDom(() => {
    setup();
    tl.tlSetStore(tl.tlParse(null));
    if (cvar.cvarFindVar("hudstyle") === null) {
      cvar.cvarRegisterVariable(sbar_common.scr_hudstyle);
    }
    const restoreCl = TC_Set(cl, {
      intermission: 0,
      gametype: 0,
      items: 0,
      stats: new Array(32).fill(0),
    });
    cl.stats[0] = 100; // STAT_HEALTH, so no scoreboard
    drawSetExternals({ vid: hudVid });
    const oldStyle = sbar_common.scr_hudstyle.string;
    const oldScale = hud_cvars.scr_sbarscale.value;
    const oldLines = sbarState.sbLines;
    const oldMirror = touch.touch_lefthanded.string;
    let inset = INSETS[0];
    const computedStyle = stubGlobal("getComputedStyle", () => ({
      paddingLeft: inset.side + "px",
      paddingRight: inset.side + "px",
      paddingBottom: inset.bottom + "px",
    }));
    const lifts = [];
    const { gameButtons, cl: portCl } = touchPort;
    assertExists(portCl);
    touchPort.gameButtons = () => gameList(GAME_SHOWN);
    // a map, so the controls read the game's buttons
    touchPort.cl = { ...portCl, worldmodel: new Model() };
    const shown = [...tl.TL_MOVABLE, ...tl.TL_GAME.slice(0, GAME_SHOWN)];
    try {
      touch.touchEnable();
      sbarState.sbLines = 48;
      for (const [vw, vh] of [...PHONES, ...TABLETS]) {
        for (const style of ["0", "1", "2"]) {
          for (const sbarscale of [0, 3]) { // automatic, LibreQuake's
            for (inset of INSETS) {
              for (const mirror of ["0", "1"]) {
                const what = `${vw}x${vh} hudstyle ${style} scr_sbarscale ` +
                  `${sbarscale} inset ${inset.side}/${inset.bottom}` +
                  (mirror === "1" ? " mirrored" : "");
                hudScreen(vw, vh);
                cvar.cvarSet("hudstyle", style);
                hud_cvars.scr_sbarscale.value = sbarscale;
                cvar.cvarSet("touch_lefthanded", mirror);
                touch.touchFrame();
                const side = mirror === "1" ? "left" : "right";
                const hud = [];
                for (const r of sbar.sbarGetFootprint()) {
                  if (r.w > 0 && r.h > 0) {
                    hud.push(
                      tl.tlHudEdges(r, vw, vh, mirror === "1", blankEdges()),
                    );
                  }
                }
                let lowest = Infinity;
                for (const d of shown) {
                  const b = shownButton(d.id, side, inset);
                  lowest = Math.min(lowest, b.y - b.size / 2);
                  for (const e of hud) {
                    // Every rectangle along the bottom (the bar, the
                    // corners, the ammo strip) stays the margin clear. On
                    // phones the weapon column part way up isn't touched
                    // either; a tablet, or a short screen with no notch to
                    // keep the buttons off it, may have no lift that clears
                    // both (tlHudLift then clears the bottom).
                    const along = e.bottom < (e.top - e.bottom) / 2;
                    const short = vh < 375 && inset.side === 0;
                    if (!along && (vh > 500 || short)) continue;
                    const margin = along ? tl.TL_HUD_MARGIN : 0;
                    if (tl.tlHudOverlap(b.x, b.y, b.size, e, margin)) {
                      throw new Error(`${what}: ${d.id} covers the HUD`);
                    }
                  }
                  // Below the top bar's row, where the screen is tall enough
                  if (b.y + b.size / 2 > (vh < 375 ? vh : vh - 56)) {
                    throw new Error(`${what}: ${d.id} lifted off the top`);
                  }
                }
                lifts.push(`${what}: ${lowest - inset.bottom - 16}`);
              }
            }
          }
        }
      }
      // The classic bar on phones keeps the usual spot (667x375, a phone with
      // no notch: FIRE's edge dips 4 px under the bar, so a few px up)
      for (const l of lifts) {
        if (!/^(812x375|844x390|932x430|667x375) hudstyle 0 /.test(l)) continue;
        if (l.startsWith("667") && !l.includes("inset 0/0")) continue;
        const lift = Number(l.slice(l.lastIndexOf(" ") + 1));
        if (lift > (l.startsWith("667") ? 8 : 0)) {
          throw new Error(`${l} px lift`);
        }
      }
    } finally {
      touchPort.gameButtons = gameButtons;
      touchPort.cl = portCl;
      computedStyle[Symbol.dispose]();
      cvar.cvarSet("hudstyle", oldStyle);
      cvar.cvarSet("touch_lefthanded", oldMirror);
      hud_cvars.scr_sbarscale.value = oldScale;
      sbarState.sbLines = oldLines;
      restoreCl();
      hudScreen(640, 480);
      Object.assign(windowTarget, { devicePixelRatio: undefined });
      tl.tlSetStore(tl.tlParse(null));
      touch.touchFrame();
      touch.touchDisable();
    }
  });
});

Deno.test("HUD: Touch_Layout lifts default buttons, not moved ones", () => {
  withFakeDom(() => {
    setup();
    tl.tlSetStore(tl.tlParse(null));
    if (cvar.cvarFindVar("hudstyle") === null) {
      cvar.cvarRegisterVariable(sbar_common.scr_hudstyle);
    }
    const oldLines = sbarState.sbLines;
    const oldStyle = sbar_common.scr_hudstyle.string;
    try {
      cvar.cvarSet("hudstyle", "0"); // the classic bar's 48 lines are measured
      touch.touchEnable();
      // The fake screen is 640x480 at ratio 1: UI scale 2, so the bar fills
      // the bottom edge, 96 px tall
      sbarState.sbLines = 48;
      tl.tlMoveButton("touch-fire", false, 100, 30); // the player put FIRE low
      tl.tlSizeButton("touch-weapon-prev", false, 50);
      tl.tlSave();
      const saved = memoryStorage.get("icaro_touch_layouts");
      touch.touchFrame(); // sees the bar change
      const lift = 96 + tl.TL_HUD_MARGIN - (48 - 32); // JUMP's bottom edge
      assertEqual(
        byId("touch-jump")?.style.bottom,
        `calc(env(safe-area-inset-bottom, 0px) + ${16 + lift}px)`,
        "JUMP lifted over the bar",
      );
      assertEqual(
        byId("touch-weapon-prev")?.style.bottom,
        `calc(env(safe-area-inset-bottom, 0px) + ${176 - 25 + lift}px)`,
        "a resized button at its default centre lifts too",
      );
      assertEqual(
        byId("touch-fire")?.style.bottom,
        "calc(env(safe-area-inset-bottom, 0px) + 0px)",
        "the moved FIRE stays put",
      );
      assertEqual(
        memoryStorage.get("icaro_touch_layouts"),
        saved,
        "nothing saved",
      );

      // The editor picks DOWN up where it is shown, so it doesn't jump
      editor.teOpen();
      const layer = byId("touch-layout-editor");
      const [x, y] = fingers(body).centre("touch-movedown");
      windowTarget.fire("pointerdown", pointer("pointerdown", x, y, layer));
      windowTarget.fire(
        "pointermove",
        pointer("pointermove", x, y - 10, layer),
      );
      windowTarget.fire("pointerup", pointer("pointerup", x, y - 10, layer));
      const b = tl.tlButton("touch-movedown", false, blank());
      assertEqual(b.cy, 100 + lift + 10, "dragged up from its lifted spot");

      // No bar (viewsize 120): back down
      editor.teClose();
      tl.tlResetButtons(false);
      sbarState.sbLines = 0;
      touch.touchFrame();
      assertEqual(
        byId("touch-jump")?.style.bottom,
        "calc(env(safe-area-inset-bottom, 0px) + 16px)",
        "no bar, no lift",
      );
    } finally {
      editor.teClose();
      cvar.cvarSet("hudstyle", oldStyle);
      sbarState.sbLines = oldLines;
      tl.tlSetStore(tl.tlParse(null));
      touch.touchFrame();
      touch.touchDisable();
    }
  });
});
