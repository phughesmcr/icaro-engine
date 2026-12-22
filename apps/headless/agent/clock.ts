// Origin: Icaro
// Icaro Engine: agent interface, attach, clock and actions

import { cl, cls } from "../../../src/client/session.ts";
import { ca_connected, SIGNONS } from "../../../src/host/client_port.ts";
import { gameClientState } from "../../../src/host/game_client.ts";
import {
  PITCH,
  STAT_HEALTH,
  STAT_MONSTERS,
  STAT_SECRETS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
  YAW,
} from "../../../src/sim/limits.ts";
import { cmdExecuteString } from "../../../src/console/cmd.ts";
import { srcCommand } from "../../../src/console/cmd_state.ts";
import { cvarFindVar } from "../../../src/console/cvar.ts";
import { type Cvar } from "../../../src/console/cvar_registry.ts";
import { inSetAgentDriven } from "../../../src/platform/ports/input_port.ts";
import { hostFrame, hostFrameStep } from "../../../src/host/frame.ts";
import {
  localServer,
  localServerLink,
} from "../../../src/host/local_server.ts";
import { netIsLocalClientSocket } from "../../../src/net/transports.ts";
import { conSetAgentHook } from "../../../src/console/console.ts";
import { clSetAgentPrintHook } from "../../../src/client/net/parse/svc.ts";
import { scrSetAgentHook } from "../../../src/ui/screen/center_print.ts";
import { scrState } from "../../../src/ui/screen_state.ts";
import { clClampPitch } from "../../../src/client/input.ts";
import {
  agentServerActive,
  agentServerWorker,
  agentTruthRefresh,
} from "./server_link.ts";
import {
  AGENT_BUTTONS,
  type AgentAction,
  agentCenterHook,
  agentConsoleHook,
  agentMapName,
  type AgentMode,
  agentPushEvent,
  agentRateAsked,
  agentServerPrintHook,
  agentStore,
  setConPartial,
} from "./types.ts";
import { agentEnemyReset, agentNavBuild } from "./level_graph.ts";

export const AGENT_TIC = 1 / 72; // one step tic: one 72 Hz game tick

// STATE

// Previous values, for the stat-change events
const prevStats = new Int32Array(32);
let prevItems = 0;
let prevMap = "";
let prevIntermission = 0;
let prevValid = false;

// Buttons held for the current step (names from AGENT_BUTTONS)
export const heldButtons = new Set<string>();
export const AGENT_KEYNUM = "4095"; // a key number no real key uses, so keyUp matches our keyDown

// cvars that lockstep pins, with the values to restore on detach
const LOCKSTEP_CVARS = [["host_framerate", String(AGENT_TIC)], [
  "host_timescale",
  "0",
], ["host_maxfps", "72"]];
const savedCvars = new Map<string, string>();

// EVENTS

// Events from stat changes since the last check
export function agentStatEvents(): void {
  const map = agentMapName();
  if (map === "" || cls.signon !== SIGNONS) {
    prevValid = false;
    return;
  }

  const st = cl.stats;
  if (prevValid === false || map !== prevMap) {
    // A new level, or the same one reloaded after a disconnect
    agentPushEvent(
      "level: " + map + (cl.levelname !== "" ? ' "' + cl.levelname + '"' : ""),
    );
    prevMap = map;
    agentNavBuild(); // a reload of the same map may differ in skill
    agentEnemyReset();
  } else {
    const dh = st[STAT_HEALTH] - prevStats[STAT_HEALTH];
    if (dh < 0) {
      agentPushEvent("hurt: " + dh + " hp (now " + st[STAT_HEALTH] + ")");
    }
    if (st[STAT_HEALTH] <= 0 && prevStats[STAT_HEALTH] > 0) {
      agentPushEvent("died: press attack or jump to respawn");
    }
    if (st[STAT_MONSTERS] > prevStats[STAT_MONSTERS]) {
      agentPushEvent(
        "kill: " + st[STAT_MONSTERS] + "/" + st[STAT_TOTALMONSTERS],
      );
    }
    if (st[STAT_SECRETS] > prevStats[STAT_SECRETS]) {
      agentPushEvent(
        "secret: " + st[STAT_SECRETS] + "/" + st[STAT_TOTALSECRETS],
      );
    }
    const gained = cl.items & ~prevItems;
    const keys = gameClientState.agent.keysGained(gained);
    if (keys !== "") agentPushEvent("key: " + keys);
  }

  if (cl.intermission !== 0 && prevIntermission === 0) {
    agentPushEvent("intermission: level done; press attack to continue");
  }
  prevIntermission = cl.intermission;

  for (let i = 0; i < 32; i++) prevStats[i] = st[i];
  prevItems = cl.items;
  prevValid = true;
}

// ATTACH AND CLOCK

/**
 * mode 'realtime' leaves the game running; 'lockstep' freezes it between
 * agentStep calls (apps/web/src/engine_start.ts stops calling hostFrame) and pins the frame time
 * to one tic, so each step tic is exactly 1/72 s of game time.
 */
export function agentAttach(mode: string = "realtime"): AgentMode {
  if (mode !== "realtime" && mode !== "lockstep") {
    throw new Error('mode must be "realtime" or "lockstep"');
  }

  if (mode === "lockstep") agentCheckRemote();
  conSetAgentHook(agentConsoleHook);
  clSetAgentPrintHook(agentServerPrintHook);
  scrSetAgentHook(agentCenterHook);

  if (mode === "lockstep" && agentStore.mode !== "lockstep") {
    // Set the fields directly: cvarSet would save the archived
    // host_maxfps to localStorage, losing the player's value if the page
    // closes before detach
    for (const [name, value] of LOCKSTEP_CVARS) {
      const v = cvarFindVar(name);
      if (v === null) continue;
      savedCvars.set(name, v.string);
      agentPinCvar(v, value);
    }
  } else if (mode === "realtime" && agentStore.mode === "lockstep") {
    agentRestoreCvars();
  }

  agentStore.mode = mode;
  inSetAgentDriven(true);
  return agentStore.mode;
}
function agentPinCvar(v: Cvar, value: string) {
  v.string = value;
  v.value = Number.parseFloat(value) || 0;
}
function agentRestoreCvars() {
  for (const [name, value] of savedCvars) {
    const v = cvarFindVar(name);
    if (v !== null) agentPinCvar(v, value);
  }

  savedCvars.clear();
}
export function agentDetach(): void {
  agentReleaseButtons();
  if (agentStore.mode === "lockstep") agentRestoreCvars();
  conSetAgentHook(null);
  clSetAgentPrintHook(null);
  agentRateAsked.length = 0;
  scrSetAgentHook(null);
  agentStore.mode = "off";
  inSetAgentDriven(false);
  setConPartial("");
}
export function agentMode(): AgentMode {
  return agentStore.mode;
}

// Tics stepped in lockstep since the first attach (map loads included). A
// virtual clock built on it (apps/headless/mcp/session_child.ts) advances exactly
// with the game.
export function agentTics(): number {
  return agentStore.tics;
}

// apps/web/src/engine_start.ts skips its own hostFrame while this is true
export function agentLockstep(): boolean {
  return agentStore.mode === "lockstep";
}
export function agentReady(): boolean {
  return cls.state === ca_connected && cls.signon === SIGNONS &&
    cl.worldmodel !== null;
}

// A page links its server's Worker to the agent only under ?agent
// (apps/web/src/engine_start.ts). Without the link a tic can't wait for the
// Worker's reply: the game stands still, and after SW_HUNG_S of tics the page
// stops the Worker as hung. A remote server has no Worker to wait for.
export const AGENT_UNLINKED_WORKER =
  "lockstep needs the page opened with ?agent=lockstep or ?agent=realtime: " +
  "without it a step can't wait for the server's Worker. " +
  'attach("realtime") runs the game again.';
function agentCheckUnlinkedWorker(): void {
  if (localServerLink() !== null && localServer().active) {
    throw new Error(AGENT_UNLINKED_WORKER);
  }
}

export const AGENT_REMOTE_SERVER =
  "lockstep needs a local game: a server joined over the network keeps its " +
  'own clock, so tics run past before it answers. Use attach("realtime").';
// Joined over the network: with a linked Worker or without
export function agentCheckRemote(): void {
  if (
    cls.state === ca_connected && cls.demoplayback === false &&
    cls.netcon !== null && netIsLocalClientSocket(cls.netcon) === false
  ) throw new Error(AGENT_REMOTE_SERVER);
}

// goto, use and attack. A server joined over the network refuses first:
// attach("lockstep") would only say the same
export function agentRequireLockstep(call: string): void {
  agentCheckRemote();
  if (agentStore.mode !== "lockstep") {
    throw new Error(call + ' needs lockstep mode: attach("lockstep") first');
  }
}

// One lockstep tic. The extra microsecond keeps the frame above
// _Host_FilterTime's host_maxfps gate; host_framerate makes the game time
// exactly one tic regardless.
export async function agentTic(): Promise<void> {
  agentCheckRemote(); // a connect made in lockstep
  agentCheckCancel();
  if (parkAsk !== null) {
    // waits here, between two tics, with the call's own state kept
    const arrived = parkAsk;
    parkAsk = null;
    const since = performance.now();
    await new Promise<void>((release) => {
      parkRelease = release;
      arrived();
    });
    parkedMs += performance.now() - since;
    agentCheckCancel(); // a call that agentCancel dropped while it waited
  }
  const server = agentServerWorker();
  if (server === null) {
    agentCheckUnlinkedWorker();
    hostFrame(AGENT_TIC + 1e-6);
  } else {
    await hostFrameStep(AGENT_TIC + 1e-6, server.step);
    await agentTruthRefresh();
  }
  agentStore.tics++;
  agentStatEvents();
}

// PARKING

let parkAsk: (() => void) | null = null;
// Wall time spent parked, which no wait counts against its timeout: a call
// parked in one ends as it would have had it not been
let parkedMs = 0;
let parkRelease: (() => void) | null = null;

/**
 * Asks the call running to wait at its next tic, between two tics, and resolves
 * when it does: it keeps its place and its state, and goes on at agentUnpark.
 * A call that ends first never resolves it (agentParkWithdraw).
 */
export function agentPark(): Promise<void> {
  return new Promise((arrived) => {
    parkAsk = arrived;
  });
}

/** Withdraws agentPark's ask, as before a call that may not be asked again */
export function agentParkWithdraw(): void {
  parkAsk = null;
}

/** Lets the call that agentPark parked go on (or, after agentCancel, stop) */
export function agentUnpark(): void {
  const release = parkRelease;
  parkRelease = null;
  if (release !== null) release();
}

/** Thrown at the next tic of a call that agentCancel stopped */
export const AGENT_CANCELLED = "cancelled";

/**
 * Asks the call running to stop at its next tic (step, goto, attack; a
 * realtime step at its next wait), with AGENT_CANCELLED. The game stays where
 * that tic left it. agentCancel(false) withdraws the ask, as before a call.
 */
export function agentCancel(on = true): void {
  agentStore.cancel = on;
}

export function agentCheckCancel(): void {
  if (agentStore.cancel === false) return;
  agentStore.cancel = false;
  throw new Error(AGENT_CANCELLED);
}

// Let promises and fetches (map loads) settle. A MessageChannel task is not
// throttled in background tabs the way setTimeout is.
let yieldChannel: MessageChannel | null = null;
const yieldWaiting: (() => void)[] = []; // one resolver per posted message, in order
export function agentYield(): Promise<void> {
  if (typeof MessageChannel === "undefined") {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  if (yieldChannel === null) {
    yieldChannel = new MessageChannel();
    yieldChannel.port1.onmessage = () => {
      const resolve = yieldWaiting.shift();
      if (resolve !== undefined) resolve();
    };
  }

  return new Promise((resolve) => {
    yieldWaiting.push(resolve);
    yieldChannel!.port2.postMessage(0); // created above
  });
}

// The async calls run one at a time, in call order, so two never step the
// game together (which would break "exactly N tics")
let agentQueue: Promise<unknown> = Promise.resolve();
export function agentSerial<T>(fn: () => Promise<T> | T): Promise<T> {
  // with a Worker, fn reads the server's edicts as they are now
  const fresh = async (): Promise<T> => {
    await agentTruthRefresh();
    try {
      return await fn();
    } finally {
      await agentTruthRefresh();
    }
  };
  const run = agentQueue.then(fresh, fresh);
  agentQueue = run.catch(() => {});
  return run;
}

// Longest wait in lockstep, in tics: a load that fails (a hostError while
// spawning) gives up after this, not after timeoutMs of frames run as fast
// as they go, which headless is hundreds of thousands of tics
const AGENT_WAIT_TICS = 72 * 120;

// Runs frames (lockstep) or waits (realtime) until done() is true, letting
// fetches settle between frames. Returns done().
export async function agentWaitFor(
  done: () => boolean,
  timeoutMs = 15000,
): Promise<boolean> {
  const start = performance.now();
  const parked0 = parkedMs;
  let tics = 0;
  while (
    done() === false &&
    performance.now() - start - (parkedMs - parked0) < timeoutMs &&
    tics < AGENT_WAIT_TICS
  ) {
    if (agentStore.mode === "lockstep") {
      await agentTic();
      tics++;
    }
    await agentYield();
    if (agentStore.mode !== "lockstep") {
      await new Promise((r) => setTimeout(r, 1000 / 72));
    }
  }

  return done();
}

// Wait until a connection or map load in progress has finished
export async function agentSettle(timeoutMs = 15000): Promise<boolean> {
  const loading = agentLoading();
  const ok = await agentWaitFor(() => agentLoading() === false, timeoutMs);
  // With a Worker the client signs on two tics behind the server's messages
  // and the next tic pulls it up, gaining one: run it as part of the load, so
  // that every tic after advances cl.time alike
  if (
    ok && loading && agentServerWorker() !== null &&
    agentStore.mode === "lockstep"
  ) await agentTic();
  return ok;
}

// True while a connection or map load is in progress
export function agentLoading(): boolean {
  if (cls.state === ca_connected && cls.signon !== SIGNONS) return true;
  return cls.state !== ca_connected && agentServerActive();
}

// ACTIONS

export function agentSetButtons(names: Set<string>): void {
  for (const name of heldButtons) {
    if (names.has(name)) continue;
    cmdExecuteString(
      "-" + AGENT_BUTTONS[name] + " " + AGENT_KEYNUM,
      srcCommand,
    );
    heldButtons.delete(name);
  }

  for (const name of names) {
    if (heldButtons.has(name)) continue;
    cmdExecuteString(
      "+" + AGENT_BUTTONS[name] + " " + AGENT_KEYNUM,
      srcCommand,
    );
    heldButtons.add(name);
  }
}
export function agentReleaseButtons(): void {
  agentSetButtons(new Set());
}

// Parses 'forward,attack' or [ 'forward', 'attack' ] into a set of names
export function agentParseButtons(buttons: unknown): Set<string> {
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
export function agentApplyLook(action: AgentAction): void {
  if (typeof action.yaw === "number" && Number.isFinite(action.yaw)) {
    cl.viewangles[YAW] = agentAngleMod(cl.viewangles[YAW] + action.yaw);
  }
  if (typeof action.pitch === "number" && Number.isFinite(action.pitch)) {
    cl.viewangles[PITCH] += action.pitch;
    clClampPitch();
  }

  if (typeof action.face === "number" && Number.isFinite(action.face)) {
    cl.viewangles[YAW] = agentAngleMod(action.face);
  }
}
export function agentAngleMod(a: number): number {
  a %= 360;
  return a < 0 ? a + 360 : a;
}

// An angle difference in degrees wrapped to [-180, 180)
export function agentAngleDiff(a: number): number {
  return ((a % 360) + 540) % 360 - 180;
}

// Runs a step with the screen left alone if `render` is false. Lockstep only:
// in realtime the page's own frames would stop drawing too
export async function agentRendering<T>(
  render: boolean | undefined,
  step: () => Promise<T>,
): Promise<T> {
  if (render !== false) return step();
  if (agentStore.mode !== "lockstep") {
    throw new Error('render: false needs lockstep mode: attach("lockstep")');
  }
  scrState.scrSkipdraw = true;
  try {
    return await step();
  } finally {
    scrState.scrSkipdraw = false;
  }
}
