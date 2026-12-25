import { keyState } from "../../src/console/keys/key_state.ts";
import {
  assertEqual,
  assertExists,
  assertInstanceOf,
} from "../support/assert.ts";
import { stubGlobal } from "../support/stub_global.ts";
import { conState } from "../../src/console/console_state.ts"; // QuakeSpasm-family config compatibility, for configs written for those
// engines (LibreQuake's default.cfg and default_$generic.cfg): the
// QuakeSpasm/Ironwail key names, Quakespasm-Spiked's set and seta, and the
// cvars cl_alwaysrun, scr_conalpha and r_particles.

// Bootstrap the client graph in its established safe import order.
await import("../../src/render/world_surfaces.ts");
stubGlobal("window", { devicePixelRatio: 1 }); // canvas.ts sizes the virtual screen from it

const THREE = await import("three");
const common = await import("../../src/console/print.ts");
const cmd = await import("../../src/console/cmd.ts");
const cvar = await import("../../src/console/cvar.ts");
const cvar_registry = await import(
  "../../src/console/cvar_registry.ts"
);
const sprintf_ns = await import("../../src/console/sprintf.ts");
const keys = await import("../../src/console/keys/keys.ts");
const keyCodes = await import("../../src/platform/key_codes.ts");
const {
  K_ABUTTON,
  K_BBUTTON,
  K_LSHOULDER,
  K_LTHUMB,
  K_LTRIGGER,
  K_PRINTSCREEN,
  K_RSHOULDER,
  K_RTHUMB,
  K_RTRIGGER,
  K_XBUTTON,
  K_YBUTTON,
} = await import("../../src/platform/key_codes.ts");
const { keyKeynumToString, keyStringToKeynum } = await import(
  "../../src/console/keys/tables.ts"
);
const cl_input = await import("../../src/client/input.ts");
const cl_shared = await import("../../src/client/cvars.ts");
const client = await import("../../src/client/session.ts");
const { drawBeginFrame, drawGetAlpha, drawGetVirtualHeight } = await import(
  "../../src/ui/canvas.ts"
);
const { drawConsoleBackground, scr_conalpha } = await import(
  "../../src/ui/pics.ts"
);
const glquake = await import("../../src/render/definitions.ts");
const part = {
  ...(await import("../../src/render/particles/points.ts")),
  ...(await import("../../src/fx/particles.ts")),
};
const { TR_BindClient, TR_DrawParticles } = await import(
  "../support/render_bind.ts"
);
TR_BindClient();

const printed: string[] = [];
common.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

cmd.cbufInit();
cmd.cmdInit(); // registers set and seta (the cvar commands)
keys.keyInit();

function exec(text: string): string {
  printed.length = 0;
  cmd.cbufAddText(text);
  cmd.cbufExecute();
  return printed.join("");
}

const PAD_KEYS: (readonly [name: string, key: number])[] = [
  ["MOUSE4", keyCodes.K_MOUSE4],
  ["MOUSE5", keyCodes.K_MOUSE5],
  ["LTHUMB", K_LTHUMB],
  ["RTHUMB", K_RTHUMB],
  ["LSHOULDER", K_LSHOULDER],
  ["RSHOULDER", K_RSHOULDER],
  ["ABUTTON", K_ABUTTON],
  ["BBUTTON", K_BBUTTON],
  ["XBUTTON", K_XBUTTON],
  ["YBUTTON", K_YBUTTON],
  ["LTRIGGER", K_LTRIGGER],
  ["RTRIGGER", K_RTRIGGER],
  ["PRINTSCREEN", K_PRINTSCREEN],
  // QuakeSpasm and Ironwail's keypad
  ...([
    "SLASH",
    "STAR",
    "MINUS",
    "HOME",
    "UPARROW",
    "PGUP",
    "PLUS",
    "LEFTARROW",
    "5",
    "RIGHTARROW",
    "END",
    "DOWNARROW",
    "PGDN",
    "ENTER",
    "INS",
    "DEL",
  ] as const).map((name) => [`KP_${name}`, keyCodes[`K_KP_${name}`]] as const),
];

Deno.test("QuakeSpasm's mouse, controller and keypad key names, and Ironwail's PRINTSCREEN, bind", () => {
  const saved = PAD_KEYS.map(([, k]) => keyState.keybindings[k]);
  const seen = new Set();
  try {
    for (const [name, k] of PAD_KEYS) {
      assertEqual(
        typeof k === "number" && !seen.has(k),
        true,
        name + " own key",
      );
      seen.add(k);
      assertEqual(keyStringToKeynum(name), k, name + " by name");
      assertEqual(
        keyStringToKeynum(name.toLowerCase()),
        k,
        name + " lower case",
      );
      assertEqual(keyKeynumToString(k), name, name + " name");

      const out = exec('bind "' + name + '" "+jump"\n');
      assertEqual(out, "", name + " is a valid key");
      assertEqual(keyState.keybindings[k], "+jump", name + " bound");
      const written = keys.keyWriteBindings();
      if (!written.includes('bind "' + name + '" "+jump"')) {
        throw new Error(name + " missing from keyWriteBindings");
      }
    }
  } finally {
    PAD_KEYS.forEach(([, k], i) => keys.keySetBinding(k, saved[i] ?? ""));
  }
});

Deno.test("set creates a cvar or sets one, and refuses commands and extra arguments", () => {
  try {
    assertEqual(exec("set qcc_generic darkplaces\n"), "", "create quietly");
    const v = cvar.cvarFindVar("qcc_generic");
    if (v === null) throw new Error("set did not create the cvar");
    assertEqual(v.string, "darkplaces", "created value");
    assertEqual(v.userdefined, true, "user defined");
    assertEqual(v.archive, false, "set does not archive");

    exec("set qcc_generic fte\n");
    assertEqual(v.string, "fte", "set again");
    assertEqual(cvar.cvarFindVar("qcc_generic"), v, "same cvar");

    // A cvar query reads it like any other
    assertEqual(
      exec("qcc_generic\n"),
      '"qcc_generic" is "fte" (default: "darkplaces")\n',
      "query",
    );

    const extra = exec("set qcc_generic a b\n");
    assertEqual(
      extra,
      'Warning: set "qcc_generic" command with extra args\n',
      "extra args",
    );
    assertEqual(v.string, "fte", "extra args change nothing");

    assertEqual(
      exec("set qcc_generic\n"),
      "set <cvar> <value>\n",
      "usage for a missing value",
    );

    assertEqual(
      exec("set echo 1\n"),
      'set: "echo" is a command\n',
      "a command name",
    );
    assertEqual(cvar.cvarFindVar("echo"), null, "no cvar named echo");
  } finally {
    cvar.cvarSet("qcc_generic", "darkplaces");
  }
});

Deno.test("seta archives, and the saved config brings the cvar back", () => {
  const engine = new cvar_registry.Cvar("qcc_engine", "1");
  cvar.cvarRegisterVariable(engine);
  try {
    exec("seta qcc_mine 7\n");
    exec("seta qcc_engine 3\n");
    const mine = cvar.cvarFindVar("qcc_mine");
    assertExists(mine);
    assertEqual(mine.archive, true, "seta archives a new cvar");
    assertEqual(engine.archive, true, "seta archives an engine cvar");
    assertEqual(engine.string, "3", "engine cvar set");

    const saved = cvar.cvarWriteVariables();
    for (const line of ['seta qcc_mine "7"\n', 'seta qcc_engine "3"\n']) {
      if (!saved.includes(line)) {
        throw new Error("missing " + JSON.stringify(line) + " in " + saved);
      }
    }

    // Loading the saved line sets it back
    cvar.cvarSet("qcc_mine", "0");
    exec(saved);
    assertEqual(mine.string, "7", "round trip");
  } finally {
    cvar.cvarSet("qcc_mine", "7");
    cvar.cvarSet("qcc_engine", "1");
  }
});

Deno.test("an engine cvar registered after set takes the value set gave it", () => {
  try {
    exec("seta qcc_late 5\n");
    const late = new cvar_registry.Cvar("qcc_late", "1");
    printed.length = 0;
    cvar.cvarRegisterVariable(late);
    assertEqual(printed.join(""), "", "no 'already defined' message");
    assertEqual(cvar.cvarFindVar("qcc_late"), late, "the engine cvar is live");
    assertEqual(late.string, "5", "value kept");
    assertEqual(late.value, 5, "numeric value");
    assertEqual(late.defaultString, "1", "engine default");
    assertEqual(late.archive, true, "seta's archive kept");

    let count = 0;
    for (const line of cvar.cvarWriteVariables().split("\n")) {
      if (line.includes("qcc_late")) count++;
    }
    assertEqual(count, 1, "written once");
  } finally {
    cvar.cvarSet("qcc_late", "1");
  }
});

Deno.test("cl_alwaysrun runs without +speed and walks with it", () => {
  const cmdv = {
    viewangles: new Float32Array(3),
    forwardmove: 0,
    sidemove: 0,
    upmove: 0,
  };
  const { cls } = client;
  const oldSignon = cls.signon;
  const oldForward = cl_input.inForward.state;
  const oldSpeed = cl_input.inSpeed.state;
  const oldFs = cl_shared.cl_forwardspeed.string;
  if (cvar.cvarFindVar("cl_alwaysrun") === null) {
    cvar.cvarRegisterVariable(cl_input.cl_alwaysrun);
  }
  for (const v of [cl_shared.cl_forwardspeed, cl_input.cl_movespeedkey]) {
    if (cvar.cvarFindVar(v.name) === null) cvar.cvarRegisterVariable(v);
  }

  try {
    assertEqual(cl_input.cl_alwaysrun.string, "1", "Ironwail's default");
    cls.signon = 4; // SIGNONS
    cvar.cvarSet("cl_forwardspeed", "200");
    cl_input.inForward.state = 1;
    const speedkey = cl_input.cl_movespeedkey.value;

    cl_input.inSpeed.state = 0;
    cl_input.clBaseMove(cmdv);
    assertEqual(cmdv.forwardmove, 200 * speedkey, "runs by default");

    cl_input.inSpeed.state = 1;
    cl_input.clBaseMove(cmdv);
    assertEqual(cmdv.forwardmove, 200, "+speed walks");

    cvar.cvarSet("cl_alwaysrun", "0");
    cl_input.inSpeed.state = 0;
    cl_input.clBaseMove(cmdv);
    assertEqual(cmdv.forwardmove, 200, "walks with it off");

    cl_input.inSpeed.state = 1;
    cl_input.clBaseMove(cmdv);
    assertEqual(cmdv.forwardmove, 200 * speedkey, "+speed runs with it off");
  } finally {
    cvar.cvarSet("cl_alwaysrun", "1");
    cvar.cvarSet("cl_forwardspeed", oldFs);
    cl_input.inForward.state = oldForward;
    cl_input.inSpeed.state = oldSpeed;
    cls.signon = oldSignon;
  }
});

Deno.test("scr_conalpha: id's fade by default, Ironwail's alpha when set", async () => {
  const { d2dList } = await import("../../src/ui/draw2d.ts");
  if (cvar.cvarFindVar("scr_conalpha") === null) {
    cvar.cvarRegisterVariable(scr_conalpha);
  }

  // the alpha of the background's quad, or null when it draws none
  const bg = (lines: number) => {
    drawBeginFrame();
    drawConsoleBackground(lines);
    return d2dList.quads === 0 ? null : d2dList.color[3] / 255;
  };
  const h = drawGetVirtualHeight();
  const y = (h * 3) >> 2;

  try {
    assertEqual(scr_conalpha.string, "-1", "default keeps id's fade");
    assertEqual(bg(h), 1, "full console is opaque");
    assertEqual(bg(y / 2), 153 / 255, "half way down fades (0.6, as a byte)");

    cvar.cvarSet("scr_conalpha", "0.5");
    assertEqual(bg(h), 128 / 255, "Ironwail alpha, full console");
    assertEqual(bg(y / 2), 128 / 255, "Ironwail alpha, half console");

    conState.conForcedUp = true;
    assertEqual(bg(h), 1, "forced up is opaque");
    conState.conForcedUp = false;

    cvar.cvarSet("scr_conalpha", "0");
    assertEqual(bg(h), null, "0 draws no background");
    assertEqual(drawGetAlpha(), 1, "alpha left alone");
  } finally {
    conState.conForcedUp = false;
    cvar.cvarSet("scr_conalpha", "-1");
  }
});

Deno.test("r_particles: 0 hides particles, 2 draws squares, 1 id's dot", () => {
  const oldTime = client.cl.time;
  const oldOldtime = client.cl.oldtime;
  const oldTextures = glquake._allGameTextures.slice();
  const scene = new THREE.Scene();
  if (cvar.cvarFindVar("r_particles") === null) {
    cvar.cvarRegisterVariable(part.r_particles);
  }

  try {
    assertEqual(part.r_particles.string, "1", "QuakeSpasm's default");
    part.rInitParticles();
    part.rSetParticleScene(scene);
    client.cl.time = 10;
    client.cl.oldtime = 9.99;
    part.rRocketTrail(
      new Float32Array([0, 0, 0]),
      new Float32Array([2, 0, 0]),
      3,
    );

    TR_DrawParticles();
    assertEqual(scene.children.length, 1, "drawn at 1");
    const [sprite] = scene.children;
    assertInstanceOf(sprite, THREE.Sprite);
    const { material } = sprite;
    const dot = material.map;
    assertExists(dot);
    assertEqual(dot.magFilter, THREE.LinearFilter, "id's dot is linear");

    cvar.cvarSet("r_particles", "2");
    TR_DrawParticles();
    const square = material.map;
    if (square === dot) throw new Error("r_particles 2 kept the dot");
    assertInstanceOf(square, THREE.DataTexture);
    const { data } = square.image;
    assertExists(data);
    assertEqual(square.magFilter, THREE.NearestFilter, "square is nearest");
    // The square fills the dot's 4x4 corner of the 8x8 texture
    const a = (x: number, y: number) => data[(y * 8 + x) * 4 + 3];
    assertEqual(a(0, 0), 255, "corner solid");
    assertEqual(a(3, 3), 255, "square solid");
    assertEqual(a(4, 0), 0, "outside clear");

    cvar.cvarSet("r_particles", "0");
    TR_DrawParticles();
    assertEqual(scene.children.length, 0, "hidden at 0");

    cvar.cvarSet("r_particles", "1");
    TR_DrawParticles();
    assertEqual(scene.children.length, 1, "back at 1");
    assertEqual(material.map, dot, "dot again");
  } finally {
    cvar.cvarSet("r_particles", "1");
    part.rClearParticles();
    TR_DrawParticles();
    client.cl.time = oldTime;
    client.cl.oldtime = oldOldtime;
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldTextures,
    );
  }
});

Deno.test("Ironwail's key names and QuakeSpasm's BACKQUOTE, TILDE and COMMAND bind", () => {
  const pad = ["LTHUMB", "RTHUMB", "LSHOULDER", "RSHOULDER", "ABUTTON"]
    .concat(["BBUTTON", "XBUTTON", "YBUTTON", "LTRIGGER", "RTRIGGER"]);
  const extra = ["MISC1", "PADDLE1", "PADDLE2", "PADDLE3", "PADDLE4"]
    .concat(["TOUCHPAD"]);
  const names = ["COMMAND", "CAPSLOCK", "NUMLOCK", "SCROLLLOCK", ...extra]
    .concat([...pad, ...extra].map((name) => name + "_ALT"));
  const seen = new Set();
  for (const name of names) {
    const num = keyStringToKeynum(name);
    assertEqual(num > 0 && num < 256 && !seen.has(num), true, name);
    seen.add(num);
    assertEqual(keyKeynumToString(num), name, name + " writes back");
  }
  assertEqual(
    keyStringToKeynum("KP_NUMLOCK"),
    keyCodes.K_NUMLOCK,
    "Ironwail's KP_NUMLOCK is NUMLOCK",
  );
  assertEqual(keyStringToKeynum("backquote"), 96, "BACKQUOTE");
  assertEqual(keyStringToKeynum("TILDE"), 126, "TILDE");
});
