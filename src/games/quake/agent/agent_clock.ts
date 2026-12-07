// Origin: Icaro
// Icaro Engine: agent interface, attach, clock and actions

import { ca_connected, cl, cls, SIGNONS } from "../../../core/client/client.ts";
import { game_client_state } from "../../../core/game_client.ts";
import {
  PITCH,
  STAT_HEALTH,
  STAT_MONSTERS,
  STAT_SECRETS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
  YAW,
} from "../../../core/engine_defs.ts";
import { Cmd_ExecuteString, src_command } from "../../../core/cmd.ts";
import { Cvar_FindVar, type cvar_t } from "../../../core/cvar.ts";
import { IN_SetAgentDriven } from "../../../platform/input_port.ts";
import { Host_Frame } from "../../../core/host.ts";
import { Con_SetAgentHook } from "../../../core/console.ts";
import { SCR_SetAgentHook } from "../../../core/client/gl_screen.ts";
import { scr_state } from "../../../core/client/scr_state.ts";
import { sv } from "../../../core/server/server.ts";
import { CL_ClampPitch } from "../../../core/client/cl_input.ts";
import {
  AGENT_BUTTONS,
  Agent_CenterHook,
  Agent_ConsoleHook,
  Agent_MapName,
  Agent_PushEvent,
  type AgentAction,
  type AgentMode,
  set_con_partial,
} from "./agent_core.ts";
import { Agent_EnemyReset, Agent_NavBuild } from "./agent_nav_graph.ts";

export const AGENT_TIC = 1 / 72; // one step tic: one 72 Hz game tick

// STATE

export let agent_mode: AgentMode = "off";
export let agent_tics = 0; // tics stepped in lockstep since attach

// Previous values, for the stat-change events
const prev_stats = new Int32Array(32);
let prev_items = 0;
let prev_map = "";
let prev_intermission = 0;
let prev_valid = false;

// Buttons held for the current step (names from AGENT_BUTTONS)
export const held_buttons = new Set<string>();
export const AGENT_KEYNUM = "4095"; // a key number no real key uses, so KeyUp matches our KeyDown

// cvars that lockstep pins, with the values to restore on detach
const LOCKSTEP_CVARS = [["host_framerate", String(AGENT_TIC)], [
  "host_timescale",
  "0",
], ["host_maxfps", "72"]];
const saved_cvars = new Map<string, string>();

// EVENTS

// Events from stat changes since the last check
export function Agent_StatEvents() {
  const map = Agent_MapName();
  if (map === "" || cls.signon !== SIGNONS) {
    prev_valid = false;
    return;
  }

  const st = cl.stats;
  if (prev_valid === false || map !== prev_map) {
    // A new level, or the same one reloaded after a disconnect
    Agent_PushEvent(
      "level: " + map + (cl.levelname !== "" ? ' "' + cl.levelname + '"' : ""),
    );
    prev_map = map;
    Agent_NavBuild(); // a reload of the same map may differ in skill
    Agent_EnemyReset();
  } else {
    const dh = st[STAT_HEALTH] - prev_stats[STAT_HEALTH];
    if (dh < 0) {
      Agent_PushEvent("hurt: " + dh + " hp (now " + st[STAT_HEALTH] + ")");
    }
    if (st[STAT_HEALTH] <= 0 && prev_stats[STAT_HEALTH] > 0) {
      Agent_PushEvent("died: press attack or jump to respawn");
    }
    if (st[STAT_MONSTERS] > prev_stats[STAT_MONSTERS]) {
      Agent_PushEvent(
        "kill: " + st[STAT_MONSTERS] + "/" + st[STAT_TOTALMONSTERS],
      );
    }
    if (st[STAT_SECRETS] > prev_stats[STAT_SECRETS]) {
      Agent_PushEvent(
        "secret: " + st[STAT_SECRETS] + "/" + st[STAT_TOTALSECRETS],
      );
    }
    const gained = cl.items & ~prev_items;
    const keys = game_client_state.agent.keysGained(gained);
    if (keys !== "") Agent_PushEvent("key: " + keys);
  }

  if (cl.intermission !== 0 && prev_intermission === 0) {
    Agent_PushEvent("intermission: level done; press attack to continue");
  }
  prev_intermission = cl.intermission;

  for (let i = 0; i < 32; i++) prev_stats[i] = st[i];
  prev_items = cl.items;
  prev_valid = true;
}

// ATTACH AND CLOCK

/**
 * mode 'realtime' leaves the game running; 'lockstep' freezes it between
 * Agent_Step calls (src/app/main.ts stops calling Host_Frame) and pins the frame time
 * to one tic, so each step tic is exactly 1/72 s of game time.
 */
export function Agent_Attach(mode: string = "realtime"): AgentMode {
  if (mode !== "realtime" && mode !== "lockstep") {
    throw new Error('mode must be "realtime" or "lockstep"');
  }

  Con_SetAgentHook(Agent_ConsoleHook);
  SCR_SetAgentHook(Agent_CenterHook);

  if (mode === "lockstep" && agent_mode !== "lockstep") {
    // Set the fields directly: Cvar_Set would save the archived
    // host_maxfps to localStorage, losing the player's value if the page
    // closes before detach
    for (const [name, value] of LOCKSTEP_CVARS) {
      const v = Cvar_FindVar(name);
      if (v === null) continue;
      saved_cvars.set(name, v.string);
      Agent_PinCvar(v, value);
    }
  } else if (mode === "realtime" && agent_mode === "lockstep") {
    Agent_RestoreCvars();
  }

  agent_mode = mode;
  IN_SetAgentDriven(true);
  return agent_mode;
}
function Agent_PinCvar(v: cvar_t, value: string) {
  v.string = value;
  v.value = Number.parseFloat(value) || 0;
}
function Agent_RestoreCvars() {
  for (const [name, value] of saved_cvars) {
    const v = Cvar_FindVar(name);
    if (v !== null) Agent_PinCvar(v, value);
  }

  saved_cvars.clear();
}
export function Agent_Detach() {
  Agent_ReleaseButtons();
  if (agent_mode === "lockstep") Agent_RestoreCvars();
  Con_SetAgentHook(null);
  SCR_SetAgentHook(null);
  agent_mode = "off";
  IN_SetAgentDriven(false);
  set_con_partial("");
}
export function Agent_Mode() {
  return agent_mode;
}

// Tics stepped in lockstep since the first attach (map loads included). A
// virtual clock built on it (server/agent_mcp.ts) advances exactly with the
// game.
export function Agent_Tics() {
  return agent_tics;
}

// src/app/main.ts skips its own Host_Frame while this is true
export function Agent_Lockstep() {
  return agent_mode === "lockstep";
}
export function Agent_Ready() {
  return cls.state === ca_connected && cls.signon === SIGNONS &&
    cl.worldmodel !== null;
}

// One lockstep tic. The extra microsecond keeps the frame above
// _Host_FilterTime's host_maxfps gate; host_framerate makes the game time
// exactly one tic regardless.
export function Agent_Tic() {
  Host_Frame(AGENT_TIC + 1e-6);
  agent_tics++;
  Agent_StatEvents();
}

// Let promises and fetches (map loads) settle. A MessageChannel task is not
// throttled in background tabs the way setTimeout is.
let yield_channel: MessageChannel | null = null;
const yield_waiting: (() => void)[] = []; // one resolver per posted message, in order
export function Agent_Yield(): Promise<void> {
  if (typeof MessageChannel === "undefined") {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  if (yield_channel === null) {
    yield_channel = new MessageChannel();
    yield_channel.port1.onmessage = () => {
      const resolve = yield_waiting.shift();
      if (resolve !== undefined) resolve();
    };
  }

  return new Promise((resolve) => {
    yield_waiting.push(resolve);
    yield_channel!.port2.postMessage(0); // created above
  });
}

// The async calls run one at a time, in call order, so two never step the
// game together (which would break "exactly N tics")
let agent_queue: Promise<unknown> = Promise.resolve();
export function Agent_Serial<T>(fn: () => Promise<T> | T): Promise<T> {
  const run = agent_queue.then(fn, fn);
  agent_queue = run.catch(() => {});
  return run;
}

// Longest wait in lockstep, in tics: a load that fails (a Host_Error while
// spawning) gives up after this, not after timeout_ms of frames run as fast
// as they go, which headless is hundreds of thousands of tics
const AGENT_WAIT_TICS = 72 * 120;

// Runs frames (lockstep) or waits (realtime) until done() is true, letting
// fetches settle between frames. Returns done().
export async function Agent_WaitFor(
  done: () => boolean,
  timeout_ms = 15000,
): Promise<boolean> {
  const start = performance.now();
  let tics = 0;
  while (
    done() === false && performance.now() - start < timeout_ms &&
    tics < AGENT_WAIT_TICS
  ) {
    if (agent_mode === "lockstep") {
      Agent_Tic();
      tics++;
    }
    await Agent_Yield();
    if (agent_mode !== "lockstep") {
      await new Promise((r) => setTimeout(r, 1000 / 72));
    }
  }

  return done();
}

// Wait until a connection or map load in progress has finished
export function Agent_Settle(timeout_ms = 15000): Promise<boolean> {
  return Agent_WaitFor(() => Agent_Loading() === false, timeout_ms);
}

// True while a connection or map load is in progress
export function Agent_Loading() {
  if (cls.state === ca_connected && cls.signon !== SIGNONS) return true;
  return cls.state !== ca_connected && sv.active === true;
}

// ACTIONS

export function Agent_SetButtons(names: Set<string>) {
  for (const name of held_buttons) {
    if (names.has(name)) continue;
    Cmd_ExecuteString(
      "-" + AGENT_BUTTONS[name] + " " + AGENT_KEYNUM,
      src_command,
    );
    held_buttons.delete(name);
  }

  for (const name of names) {
    if (held_buttons.has(name)) continue;
    Cmd_ExecuteString(
      "+" + AGENT_BUTTONS[name] + " " + AGENT_KEYNUM,
      src_command,
    );
    held_buttons.add(name);
  }
}
export function Agent_ReleaseButtons() {
  Agent_SetButtons(new Set());
}

// Parses 'forward,attack' or [ 'forward', 'attack' ] into a set of names
export function Agent_ParseButtons(buttons: unknown): Set<string> {
  const names = new Set<string>();
  if (buttons === undefined || buttons === null || buttons === "") return names;
  const list = Array.isArray(buttons) ?
    buttons :
    String(buttons).split(/[\s,+]+/);
  for (const raw of list) {
    const name = String(raw).trim().toLowerCase();
    if (name === "") continue;
    if (Object.hasOwn(AGENT_BUTTONS, name) === false) {
      throw new Error(
        'unknown button "' + name + '" (expected ' +
          Object.keys(AGENT_BUTTONS).join(", ") + ")",
      );
    }
    names.add(name);
  }

  return names;
}
export function Agent_ApplyLook(action: AgentAction) {
  if (typeof action.yaw === "number" && Number.isFinite(action.yaw)) {
    cl.viewangles[YAW] = Agent_AngleMod(cl.viewangles[YAW] + action.yaw);
  }
  if (typeof action.pitch === "number" && Number.isFinite(action.pitch)) {
    cl.viewangles[PITCH] += action.pitch;
    CL_ClampPitch();
  }

  if (typeof action.face === "number" && Number.isFinite(action.face)) {
    cl.viewangles[YAW] = Agent_AngleMod(action.face);
  }
}
export function Agent_AngleMod(a: number) {
  a %= 360;
  return a < 0 ? a + 360 : a;
}

// Runs a step with the screen left alone if `render` is false. Lockstep only:
// in realtime the page's own frames would stop drawing too
export async function Agent_Rendering<T>(
  render: boolean | undefined,
  step: () => Promise<T>,
): Promise<T> {
  if (render !== false) return step();
  if (agent_mode !== "lockstep") {
    throw new Error('render: false needs lockstep mode: attach("lockstep")');
  }
  scr_state.scr_skipdraw = true;
  try {
    return await step();
  } finally {
    scr_state.scr_skipdraw = false;
  }
}
