/// <reference lib="dom" />
// Origin: Icaro
// Icaro Engine: agent interface
// Web-only addition with  It lets an LLM agent or an RL
// harness play: compact text observations, an event log, held buttons and
// look deltas, and a lockstep clock so the game only advances when the agent
// steps it. The design is in docs/design/agent-interface.md. src/app/main.ts exposes it as
// window.icaro. Nothing here touches window or document at import time.
// The code is in the agent_*.ts modules beside this one, which it re-exports.

import { AGENT_BUTTONS } from "./agent_core.ts";

export {
  AGENT_BUTTONS,
  Agent_CleanText,
  Agent_ConsoleHook,
  AGENT_KEYS,
  type AgentAction,
  type AgentAttackOpts,
  type AgentEntities,
  type AgentEntity,
  type AgentGotoOpts,
  type AgentLevel,
  type AgentMapView,
  type AgentMenu,
  type AgentMode,
  type AgentObservation,
  type AgentObserveOpts,
  type AgentPlayer,
  type AgentRLResult,
  type AgentState,
  type AgentStepOpts,
  type AgentUI,
  type AgentXYZ,
} from "./agent_core.ts";
export { Agent_NavGraph } from "./agent_nav_graph.ts";
export {
  Agent_Attach,
  Agent_Detach,
  Agent_Lockstep,
  Agent_Mode,
  Agent_Serial,
  AGENT_TIC,
  Agent_Tics,
} from "./agent_clock.ts";
export {
  Agent_Entities,
  Agent_Level,
  Agent_Menu,
  Agent_Player,
  Agent_State,
  Agent_StatusText,
  Agent_UI,
  Agent_UIText,
} from "./agent_text.ts";
export { Agent_Map } from "./agent_map.ts";
export {
  ATTACK_DEFAULT_TICS,
  ATTACK_MAX_TICS,
  GOTO_DEFAULT_TICS,
  GOTO_MAX_TICS,
  MAP_DEFAULT_SIZE,
  MAP_MAX_SIZE,
  RL_DEFAULT_ENTS,
  RL_DEFAULT_RAYS,
  RL_DEFAULT_TICS,
  RL_MAX_ENTS,
  RL_MAX_RAYS,
  RL_MAX_TICS,
} from "./agent_limits.ts";
export {
  Agent_EventsSince,
  Agent_Observe,
  Agent_StateHash,
  Agent_Step,
} from "./agent_observe.ts";
export {
  Agent_Attack,
  Agent_Command,
  Agent_Goto,
  Agent_Key,
  Agent_MenuSelect,
  Agent_NewGame,
  Agent_StartsLoad,
  Agent_TurnTo,
  Agent_Use,
} from "./agent_nav.ts";
export {
  Agent_RLObserve,
  Agent_RLSpec,
  Agent_RLStep,
  type AgentRLOpts,
  RL_CLASSES,
  RL_REWARD,
  RL_VERSION,
} from "./agent_rl.ts";
export {
  Agent_ScreenRGBA,
  Agent_Screenshot,
  Agent_ViewBuffers,
  SCREEN_MAX,
  SCREEN_MIN,
} from "./agent_screen.ts";

export const AGENT_HELP = `Icaro Engine (Quake) agent API: window.icaro
Start:  await icaro.new_game('lq_e1m1', 1)   // map, skill 0-3; returns an observation
Clock:  icaro.attach('lockstep')  // game frozen between steps (best for agents)
        icaro.attach('realtime')  // game runs; steps wait in real time
        icaro.mode(), icaro.detach()  // current mode; stop (game runs again)
Act:    await icaro.step({ buttons: 'forward,attack', yaw: 30, pitch: 0, impulse: 2 }, 18)
        buttons held for N tics (72 tics = 1 s), then released. hold: true keeps them
        down until a step names buttons: a step without buttons leaves them held,
        buttons: '' releases them. An impulse the game didn't act on adds an event.
        buttons: ${Object.keys(AGENT_BUTTONS).join(" ")}
        yaw: degrees, + turns left. pitch: + looks down. face: absolute yaw.
        impulse: 1-8 weapon select (1 axe, 2 shotgun, 3 super shotgun, 4 nailgun, ...).
        The use button is not Quake's way to press things (see icaro.use).
Walk:   await icaro.goto(12) or icaro.goto([x, y, z], { max_tics: 2160 })  // lockstep only
        walks to entity #12 or a point on the level's walk graph; the first line says
        how it ended: arrived, blocked by #id (and what opens it), took damage, no path...
        goto and attack stop when a monster comes into sight: "new enemy #id kind ...";
        { stop_on_enemy: false } walks on (each monster stops one macro, once).
Use:    await icaro.use(12) or icaro.use()  // lockstep, local game: press button or open
        door #12 (or the one you face or can reach): walks into it, or shoots one that is
        shot. The first line says: fired, already pressed, didn't fire (and what opens it)...
Fight:  icaro.turn_to(12) or icaro.turn_to({ yaw: 90 })  // face #12 or a yaw, at once
        await icaro.attack(12, { max_tics: 720 })  // lockstep: aim and fire until it ends;
        the first line says how: killed, gone, out of sight, out of ammo, died...
Look:   icaro.observe()   // status line, ui, nearest entities, events since last call
        entity line: #id kind distance yawN [pitchN] [hidden] [hpN]
        yawN is the yaw change that faces it: step({ yaw: N }).
        exit = level exit trigger (walk into it).
Map:    icaro.observe({ map: 21 })  // also the opts of step, goto, turn_to and attack
        21x21 cells of 32 units, turned so you are ^ at the centre facing up (left is left):
        . floor at your height  + higher  - lower  # wall  ~ water  ! slime/lava
        blank: nothing to stand on, or not in view.  D door  L lift  B button
        E exit  T teleporter  M monster  P player  w weapon  k key  i item  x box  * shot
Menus:  icaro.key('down'|'up'|'enter'|'escape'|'y'|...), icaro.menu('Single Player')
        icaro.menu_rows()  // { menu, cursor, rows: [{ id, label, kind, value }] } or null;
        icaro.menu('options.crosshair')  // menu() takes a row id or label text
Console: await icaro.cmd('god')   // returns what it printed (lockstep, in game: runs one or two tics)
Image:  use your browser's own screenshot tool (icaro.screenshot() returns a data URL)
Pixels: icaro.screen_rgba(84, 0, true)  // { width, height, data }: RGBA bytes of the view at
        that width (height 0 keeps the aspect); false leaves out the HUD, menus and console
Buffers: await icaro.view_buffers(84)  // { width, height, depth, labels }, row by row from
        the top left: depth in units along the view (0: nothing), label = entity #id (0: world)
Skip:   step and rl_step take { render: false } (lockstep): their tics draw nothing
Options: icaro.observe({ ents: 20, map: 21, format: 'json', truth: false })
        json: { state, ui: { focus, menu }, mode, tics, level, player, moved, entities,
        more, events, map }. player: x y z (not rounded), yaw pitch (absolute), vx vy vz,
        ground, water, dead, hp, armor, armor_type, weapon, ammo, shells nails rockets
        cells, keys, powerups, held (buttons still down), impulse (queued and not acted
        on; null without a local server). An entity adds facing (its own yaw; null for
        brushes).
        moved: step's distance across the floor (null from observe): 0 when blocked.
RL:     icaro.rl_spec({ ents: 16, rays: 32, map: 0 })  // fixed-size vector layout and action space
        await icaro.rl_step([1, 0, 5, 2, 0, 0, 1, 0], 4)  // -> { obs, reward, terminated, why }
        icaro.rl_observe(opts)  // the vector now (Float32Array, reused: slice() to keep)`;
