// Origin: Icaro
//
// How to play, in one place: the MCP server's instructions and guide tool
// (agent_mcp.ts), and the sentences icaro.help() (api.ts) shares with them.
// Web-only: no C counterpart.
//
// A leaf module with no engine state, as the MCP process runs no engine code.
// It is read before a session has content, so it has to be true of every game
// module. Each profile's text names only the tools that profile lists. After a
// change here, ask a small model and a second one to start a fair, repeatable
// run from the instructions alone (docs/wiki/agent.md).

/** Which tools the text may name: play's (dev lists them too) or benchmark's */
export type GuideProfile = "play" | "benchmark";

// SHARED WITH icaro.help()

export const GUIDE_BUTTONS =
  "forward back moveleft moveright left right lookup lookdown jump attack speed up down strafe use";
export const GUIDE_LOOK =
  "yaw: degrees, + turns left. pitch: + looks down. face: absolute yaw.";
export const GUIDE_ENTITY = "#id kind distance yawN [pitchN] [hidden] [hpN]";
export const GUIDE_MAP = [
  "cells of 32 units, turned so you are ^ at the centre facing up (left is left):",
  ". floor at your height  + higher (a ledge or stairs up)  - lower (a drop)",
  "# wall  ~ water  ! slime or lava  blank: nothing to stand on, or not in view",
  "D door  L lift  B button  E exit  T teleporter  M monster  P player",
  "w weapon  k key  i other item  x explosive box  * projectile",
] as const;

// THE GUIDE

const SEED =
  'Repeatable runs: give start a seed. The same content, map, skill, seed and calls then give the same "tic=N hash=H" at the end of each result, so your list of calls and its hashes are the proof of a run.';
const FAIR_PLAY =
  "Fair play: nothing here stops a cheat, so in a run meant to be fair, or to be compared, use no cheats (cmd's god, give, noclip, notarget, fly, setpos and map; impulse 9, 11 and 255), and don't act on an entity marked hidden, which is behind a wall. Don't pass truth: true (it adds hpN and what only the server knows) or map: N (a map around you) to a call that returns an observation: both are off unless a call asks. goto, use, turn_to and attack are allowed, but they aim and find the way for you: say so if you used them. exec runs the same calls in a loop, under the same rules, and its result lists them with their hashes.";
const FAIR_BENCHMARK =
  "Fair play is enforced: raw input, the menus, and only what is in your line of sight. An impulse off the game's list is refused (Quake's is 1-8, 10 and 12: no cheats such as 9 or 255), and so are the console and loading a save. Saving isn't, and dying restarts the level.";
const SCORE =
  "A level is done at its exit, where the status line says INTERMISSION or an event names the next level. Its score is that line's time (t=), kills and secrets, with your deaths; compare runs only of the same content, map and skill.";
const FROZEN = (bench: boolean) =>
  "A game stands still between calls: it advances only in start" +
  (bench ? " and step" : ", step, goto, use, attack and cmd") +
  ", 72 tics to a second of game time, so thinking costs nothing.";

const TOPICS = {
  overview: (bench: boolean) =>
    `Icaro plays Quake and games like it with no screen, in sessions: read text, then act.
1. open returns a session id, which every other tool but guide takes, and the content's start map. base and game choose other content.
2. start {session, map, skill, seed} begins a game. skill: 0 easy to 3 nightmare.
3. ${
      bench ?
        "step until the level is done or you die." :
        "goto, use, turn_to, attack and step until the level is done or you die."
    } An intermission needs a press of attack to go on, and so does a death.
4. close ends the session and its process.
${FROZEN(bench)}
Calls to one session run one at a time, in the order they arrive; sessions run side by side. ${
      bench ? "step" : "step, goto, use and attack"
    } stop after about a minute: the answer starts "paused" and carries a handle (paused.resume): the call waits where it stopped, and the call {session, resume: handle} lets it go on, the same run as one long call. Any other call to that session drops it first, and says so; so does a resume with a handle gone stale. A call's minute starts when it runs, not when it waits its turn. A client that declares MCP Tasks gets a task instead, with progress in its status message; the task holds its session until it ends or is cancelled, and every other call to that session, observe too, waits for it, so read its progress in the task or in MCP Events (icaro.progress, a status line as it runs, nothing more than an observation shows). A long call can be cancelled: ${
      bench ? "step stops at its" : "step, goto, use and attack stop at their"
    } next tic and the session runs on, but the run no longer repeats. A cancelled call that doesn't stop within 2 s (${
      bench ? "start" : "start, cmd"
    }) ends its session.
${SEED}
${bench ? FAIR_BENCHMARK : FAIR_PLAY}
${SCORE}`,

  observation: (bench: boolean) =>
    `A result is an observation, in text. Structured output, where a client shows it, has the same facts as fields.
- A status line: map, t= (seconds), hp, kills, secrets, pos, yaw, pitch, ground or air, water; also armor, weapon, ammo and keys in a game that has them. DEAD or INTERMISSION when it is so.
- ui=..., when a menu or the console has the keys.
- Entity lines, nearest first: "${
      bench ? GUIDE_ENTITY.replace(" [hidden] [hpN]", "") : GUIDE_ENTITY
    }". yawN is the turn that faces it: step {yaw: N}. ${
      bench ?
        "Only what is in your line of sight is listed." :
        "hidden: behind a wall. hp only with truth."
    } ents sets how many are listed (default 10).
- Events: pickups, damage, kills, messages, level changes.
- The last line: "tic=N hash=H next=C": tics since start, a hash of the game's state, and the event cursor.
${
      bench ?
        `- Before it, "record tic=N impulse=I" for each impulse sent, and "record tic=N load="name" refused" for each load tried, since the last call that acts. A refused one ends with "refused".\n` :
        ""
    }observe reads without changing anything. Alone, it lists the events that no other call has returned yet; since: C lists those from cursor C on. The log keeps the last 256.
${
      bench ?
        "" :
        `truth: true adds what only the game's server knows: monster hp, doors, buttons, lifts, exits and teleporters. map: N (21 is a good size) adds an N x N map of ${
          GUIDE_MAP.join("\n")
        }
`
    }`.trimEnd(),

  moving: (bench: boolean) =>
    `step holds buttons for N tics, then releases them. With hold: true they stay down until a step names buttons (buttons: "" releases them). Buttons: ${GUIDE_BUTTONS}.
${GUIDE_LOOK} Turns happen at once, before the tics.
Half a second of running, step {buttons: "forward", tics: 36}, crosses about 130 units. If pos hardly changed, something blocks you.
Walk into doors and buttons to open and press them; shoot the ones that a touch doesn't work. Lifts and teleporters work when you stand on or walk into them. A level ends when you walk into its exit.
${
      bench ?
        "" :
        `goto {id} or goto {pos: [x, y, z]} walks there along the level's walk graph: doors, lifts, teleporters, drops and jumps included. It stops early when hurt or when a monster comes into sight; stop_on_damage: false and stop_on_enemy: false walk on. Blocked, it names what is in the way and how it opens (a key, a button #id, shoot it).
use {id} presses a button or opens a door: it walks into it, or shoots one that is shot. Without id it takes the one you face or can reach. It says fired, already pressed, or what opens it instead.
truth: true lists the level's doors, buttons and exits, for their ids.
`
    }`.trimEnd(),

  fighting: (bench: boolean) =>
    (bench ?
      `Face a monster with step {yaw: N, pitch: M} from its entity line, then hold attack: step {yaw: N, pitch: M, buttons: "attack", tics: 18}. Yaw and pitch are changes from where you look now, so read them again after each step.` :
      `turn_to {id} faces an entity, or {yaw} an absolute yaw, without advancing the game.
attack {id} aims at it every tic and fires while it is in sight; it doesn't move you. The first line says how it ended: killed, gone, out of sight, out of ammo, out of reach (melee), new enemy, died, level changed or timeout.
goto, use and attack stop when a monster comes into sight ("new enemy #id kind ..."): attack it, or call again with stop_on_enemy: false. Each monster stops only one call.`) +
    `
impulse 1-8 in a step selects a weapon in a game that has them (Quake: 1 axe, 2 shotgun, 3 super shotgun, 4 nailgun, 5 super nailgun, 6 grenades, 7 rockets, 8 lightning). One you don't have, or have no ammo for, is not selected.
Move while you fight: moveleft and moveright dodge. Explosive boxes and rockets hurt you too when close.
Dead, press attack to restart the level.`,

  menus: (bench: boolean) =>
    `key {name} presses a key: one character, or enter, escape, up, down, left, right, tab, backspace or space; count repeats it. escape opens the main menu in a game, and closes a menu.
menu {label} selects a row of the open menu by its label or id. The reply is the ui line: the menu's name and its rows, > at the cursor.
${
      bench ?
        `The console isn't part of the benchmark: key refuses its keys, and menu its row in Options. The Load menu's slots are refused too.` :
        `cmd {text} runs console text ("map <name>", "sensitivity 5") and returns what it printed, a page at a time. Its last line then says how to read on: cmd {from: N}, which runs nothing. In a game, cmd takes a tic or two.
quit ends the game, not the session: start begins another.`
    }`,
  // Play and dev only: benchmark has no exec (agent_guide_topics leaves it out)
  exec: (bench: boolean) =>
    bench ?
      "exec is not in the benchmark profile." :
      `exec {session, code} runs JavaScript against the play functions in one call, for a loop that needs no thinking between calls: walk until something shows, shoot until it dies, press on until you are hurt. Its code is the body of an async function. start, step, goto, use, turn_to, attack, observe, cmd, key and menu are its parameters: each takes its tool's arguments as one object, without session, and resolves with the observation's fields (status, entities, events, ...) and its text, tic and hash. A call that fails throws. End with return of what you want to see (a number, a few fields, o.text): it is cut at 8,000 characters.
Example: let o = await observe(); for (let n = 0; n < 20 && o.status.hp > 50; n++) { o = await step({buttons: "forward", tics: 18}); } return [o.status.hp, o.text];
The code has no files, network or environment, and console.log lines come back. Math.random and crypto.getRandomValues are seeded (seed, default 1); Date.now(), new Date() and performance.now() are frozen, so use step's tics for time. Typed arrays and buffers may hold 64 MB in all.
Limits: max_tics, the game's tics in all (default 7200 = 100 s of game time), and max_ms, wall time (default 30000, at most 55000). A run that reaches one stops with the game where it is, and says so: call exec again.
Every call goes through the rules of the tools, so nothing is allowed here that they refuse. The result lists the first 200 calls, each with the tic and hash after it: the same seed, map, skill and calls give the same hashes, so the list repeats the run, unless it says replayable: false (over 200 calls, or an argument cut at 200 characters).`,
} as const;

export type GuideTopic = keyof typeof TOPICS;
export const GUIDE_TOPICS = Object.keys(TOPICS) as GuideTopic[];

/** The topics a profile's guide has: benchmark has no exec */
export function agent_guide_topics(profile: GuideProfile): GuideTopic[] {
  return profile === "benchmark" ?
    GUIDE_TOPICS.filter((t) => t !== "exec") :
    GUIDE_TOPICS;
}

/** A topic of the guide, for a profile's tools */
export function agent_guide(topic: GuideTopic, profile: GuideProfile): string {
  return TOPICS[topic](profile === "benchmark");
}

/**
 * The MCP server's instructions. Clients cut them: Claude Code at 4,096
 * characters, others sooner, so the first 512 stand alone, and the seed and
 * fair-play rules come within the first 2,000 (docs/wiki/agent.md).
 */
export function agent_instructions(profile: GuideProfile): string {
  const bench = profile === "benchmark";
  return `Plays Quake with no screen, in sessions${
    bench ? ", by a benchmark's rules" : ""
  }. Call open first: it returns a session id, which every other tool but guide takes, and the start map. Then start {session, map: <the start map>, skill: 1, seed: 1}, and play with ${
    bench ?
      "step" :
      "goto, use, attack, turn_to and step (exec loops over them)"
  }. Each result is a text observation. close ends a session. guide {topic} explains the rest; topics: ${
    agent_guide_topics(profile).join(", ")
  }.
${SEED}
${bench ? FAIR_BENCHMARK : FAIR_PLAY}
${SCORE}
${FROZEN(bench)}
An observation has a status line, entity lines ("${
    bench ? GUIDE_ENTITY.replace(" [hidden] [hpN]", "") : GUIDE_ENTITY
  }": step with {yaw: N} to face one), events, and last "tic=N hash=H next=C". observe {since: C} reads the events again from cursor C, and changes nothing.
There is no picture: read the text.`;
}
