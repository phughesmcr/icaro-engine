// Origin: Icaro
/**
 * The companion's tactical layer: a look at the squad and the monsters four
 * times a second, a table of detectors, and the lines they raise. No model;
 * nothing here waits for one. server/npc_speech.ts decides what is said.
 */
import {
  Cvar_FindVar,
  Cvar_RegisterVariable,
  cvar_t,
} from "../src/core/cvar.ts";
import { Host_SetChatListener } from "../src/core/host_cmd.ts";
import { AngleVectors } from "../src/core/mathlib.ts";
import { GetEdictFieldValue } from "../src/core/progs/pr_edict.ts";
import { type edict_t, PR_GetString } from "../src/core/progs/progs.ts";
import { PR_GlobalStruct } from "../src/core/progs/progs_state.ts";
import { FL_MONSTER, sv, svs } from "../src/core/server/server.ts";
import { MOVE_NOMONSTERS, SV_Move } from "../src/core/server/world.ts";
import {
  IT_GRENADE_LAUNCHER,
  IT_KEY1,
  IT_KEY2,
  IT_LIGHTNING,
  IT_NAILGUN,
  IT_ROCKET_LAUNCHER,
  IT_SHOTGUN,
  IT_SUPER_NAILGUN,
  IT_SUPER_SHOTGUN,
} from "../src/games/quake/quakedef.ts";
import {
  defaultNpcOptions,
  EngineNpcWorld,
  NpcBrain,
  type NpcBrainOptions,
  sanitizeText,
} from "./npc_brain.ts";
import { COMPANION_CLASS, companionName } from "./npc_companion.ts";
import { describe, Initiative, type OrderKind } from "./npc_initiative.ts";
import { EngineBody } from "./npc_survey.ts";
import {
  Phrases,
  quietAsked,
  SpeechArbiter,
  type SpeechClass,
  talkAsked,
} from "./npc_speech.ts";

type Vec = [number, number, number];

export interface PlayerFacts {
  token: string;
  name: string;
  alive: boolean;
  health: number;
  armor: number;
  shells: number;
  nails: number;
  rockets: number;
  cells: number;
  /** The bit of the weapon held */
  weapon: number;
  /** Its item bits: weapons, keys and the rest */
  items: number;
  origin: Vec;
  /** Where it faces, in degrees; positive turns left */
  yaw: number;
}

export interface MonsterFacts {
  id: number;
  cls: string;
  origin: Vec;
  /** It has taken a player or him as its enemy */
  awake: boolean;
  /** Bit n: players[n] has a clear line to it */
  seenBy: number;
  /** He has a clear line to it */
  seen: boolean;
}

export interface TacticsFacts {
  players: PlayerFacts[];
  /** Him; null when he is not on the map */
  npc: { origin: Vec; alive: boolean } | null;
  /** Living monsters near enough to matter */
  monsters: MonsterFacts[];
  secrets: number;
  kills: number;
  total: number;
  /** A player or he can see the way out */
  exitSeen: boolean;
}

export interface TacticsWorld {
  /** Changes when the map does */
  level(): string;
  facts(): TacticsFacts | null;
  /**
   * Take over his barks for a little while; QuakeC prints them itself once
   * this stops being called.
   */
  claim(): void;
  /** QuakeC's waiting line (COMP_BARK_*), cleared by reading it; 0 none */
  takeBark(): number;
  /** His name */
  name(): string;
}

/** companion.qc's comp_bark_id */
export const BARK_KILL = 1;
export const BARK_BACK = 2;
export const BARK_HURT = 3;

/** Monsters worth a "careful" */
const BIG =
  /^monster_(ogre|ogre_marksman|shambler|knight_hell|hell_knight|shalrath|demon1|boss)$/;

// barks are read and lines said at STEP_MS; the squad is looked at at SCAN_MS
const STEP_MS = 100;
const SCAN_MS = 250;
/** How long one claim on his barks holds, in game seconds */
const CLAIM_S = 2;
const HURT = 35;
const CRITICAL = 15;
const RECOVERED = 60;
const BEHIND_RANGE = 700;
const BEHIND_ANGLE = 100;
/** A player turning by this much in a scan already knows */
const TURNING = 30;
const CLEAR_RANGE = 800;
const CLEAR_MS = 3000;
const CLEAR_KILLS = 2;

/** A fifth of each cap: shells 100, nails 200, rockets 100, cells 100 */
const AMMO = [
  {
    ammo: "shells",
    low: 20,
    weapons: IT_SHOTGUN | IT_SUPER_SHOTGUN,
  },
  { ammo: "nails", low: 40, weapons: IT_NAILGUN | IT_SUPER_NAILGUN },
  {
    ammo: "rockets",
    low: 20,
    weapons: IT_GRENADE_LAUNCHER | IT_ROCKET_LAUNCHER,
  },
  { ammo: "cells", low: 20, weapons: IT_LIGHTNING },
] as const;

const KEYS = [[IT_KEY1, "silver key"], [IT_KEY2, "gold key"]] as const;

/** Degrees from where `p` faces to `to`, -180..180, positive to the left */
export function bearing(p: PlayerFacts, to: Vec): number {
  const a = Math.atan2(to[1] - p.origin[1], to[0] - p.origin[0]) * 180 /
    Math.PI;
  return ((a - p.yaw) % 360 + 540) % 360 - 180;
}

export function direction(angle: number): string {
  if (Math.abs(angle) < 45) return "ahead";
  if (Math.abs(angle) > 135) return "behind you";
  return angle > 0 ? "on your left" : "on your right";
}

function distance(a: Vec, b: Vec): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

interface Squadmate {
  /** The worst health warning said since it was last well */
  warned: number;
  /** Ammo kinds warned of since the last pickup, as AMMO indices */
  ammo: Set<number>;
  /** Monsters called behind it and still there */
  behind: Set<number>;
  yaw: number;
}

export interface TacticsOptions {
  now: () => number;
  /** Say a line, with his name already on it */
  say: (name: string, text: string) => void;
}

/** What he decides for himself (server/npc_initiative.ts), run from here */
export interface Intentions {
  step(facts: TacticsFacts, now: number): void;
  reset(): void;
  /** TRUE when the line asked what he is doing, and he said */
  chat(text: string, named: boolean): boolean;
  tending(token: string): boolean;
}

export class NpcTactics {
  private level = "";
  private lastStep = -Infinity;
  private lastScan = -Infinity;
  private readonly squad = new Map<string, Squadmate>();
  private readonly seen = new Set<string>();
  private keys = 0;
  private exitSaid = false;
  private secrets: number | null = null;
  private kills = 0;
  private fightKills = 0;
  private quietSince: number | null = null;
  private killBarks = 0;
  private readonly phrases: Phrases;
  /** Null: he only follows, fights and talks */
  intentions: Intentions | null = null;

  constructor(
    private readonly world: TacticsWorld,
    readonly arbiter: SpeechArbiter,
    private readonly opts: TacticsOptions,
  ) {
    this.phrases = new Phrases(arbiter.opts.random);
  }

  /**
   * A player's say line, to him or not. TRUE when it is answered here, so the
   * model need not.
   */
  chat(text: string): boolean {
    if (talkAsked(text)) this.arbiter.unmute();
    else if (quietAsked(text)) this.arbiter.mute(this.opts.now());
    const name = this.world.name().toLowerCase();
    return this.intentions?.chat(text, text.toLowerCase().includes(name)) ??
      false;
  }

  /** Call once per server frame */
  step(): void {
    const now = this.opts.now();
    if (now - this.lastStep < STEP_MS) return;
    this.lastStep = now;
    const level = this.world.level();
    if (level !== this.level) this.reset(level);
    this.world.claim();
    const bark = this.world.takeBark();
    if (bark !== 0) {
      this.bark(bark, now);
      // so what happened with it competes with it now, not at the next scan
      this.lastScan = -Infinity;
    }
    if (now - this.lastScan >= SCAN_MS) {
      this.lastScan = now;
      const facts = this.world.facts();
      if (facts !== null && facts.players.some((p) => p.alive)) {
        this.scan(facts, now);
        this.intentions?.step(facts, now);
      }
    }
    const line = this.arbiter.step(now);
    if (line !== null) this.opts.say(this.world.name(), line.text);
  }

  private reset(level: string): void {
    this.level = level;
    this.lastScan = -Infinity;
    this.squad.clear();
    this.seen.clear();
    this.keys = 0;
    this.exitSaid = false;
    this.secrets = null;
    this.fightKills = 0;
    this.quietSince = null;
    this.killBarks = 0;
    this.arbiter.clear();
    this.intentions?.reset();
  }

  private offer(
    key: string,
    cls: SpeechClass,
    priority: number,
    text: () => string,
    ttlMs: number,
    onSaid?: () => void,
  ): void {
    this.arbiter.offer(
      { key, cls, priority, text, ttlMs, onSaid },
      this.opts.now(),
    );
  }

  private bark(bark: number, now: number): void {
    if (bark === BARK_KILL) {
      // one kill in three, and not twice running
      if (
        this.killBarks++ % 3 !== 0 || this.arbiter.coolingDown("kill", now)
      ) return;
      this.offer(
        "kill",
        "status",
        20,
        () => this.phrases.say("kill"),
        3000,
        () => this.arbiter.cool("kill", 8000, this.opts.now()),
      );
    } else if (bark === BARK_HURT) {
      this.offer(
        "selfHurt",
        "status",
        60,
        () => this.phrases.say("selfHurt"),
        20000,
      );
    } else if (bark === BARK_BACK) {
      this.offer("back", "status", 30, () => this.phrases.say("back"), 30000);
    }
  }

  private mate(p: PlayerFacts): Squadmate {
    let m = this.squad.get(p.token);
    if (m === undefined) {
      m = { warned: 0, ammo: new Set(), behind: new Set(), yaw: p.yaw };
      this.squad.set(p.token, m);
    }
    return m;
  }

  private scan(f: TacticsFacts, now: number): void {
    const who = (p: PlayerFacts) => f.players.length > 1 ? `${p.name}, ` : "";
    this.monsters(f, who, now);
    for (const p of f.players) {
      const m = this.mate(p);
      if (p.alive) {
        this.health(p, m, who(p), now);
        this.ammo(p, m, who(p), now);
      }
      m.yaw = p.yaw;
    }
    this.clear(f, now);
    this.secret(f);
    this.key(f);
    this.exit(f);
  }

  private monsters(
    f: TacticsFacts,
    who: (p: PlayerFacts) => string,
    now: number,
  ): void {
    for (const monster of f.monsters) {
      if (monster.seenBy === 0 && !monster.seen) continue;
      if (!this.seen.has(monster.cls)) {
        // from the nearest player who sees it, else the nearest player
        let best: PlayerFacts | null = null;
        let d = Infinity;
        let sees = false;
        f.players.forEach((p, i) => {
          if (!p.alive) return;
          const s = (monster.seenBy & (1 << i)) !== 0;
          const di = distance(p.origin, monster.origin);
          if (best === null || (s && !sees) || (s === sees && di < d)) {
            best = p;
            d = di;
            sees = s;
          }
        });
        if (best !== null) {
          // taken now: the facts are reused by the next scan
          const big = BIG.test(monster.cls);
          const cls = monster.cls;
          const dir = direction(bearing(best, monster.origin));
          this.offer(
            `monster:${cls}`,
            "danger",
            big ? 92 : 85,
            () =>
              this.phrases.say(big ? "bigMonster" : "monster", {
                m: companionName(cls),
                dir,
              }),
            1000,
            () => this.seen.add(cls),
          );
        }
      }
    }
    f.players.forEach((p, i) => {
      if (!p.alive) return;
      const m = this.mate(p);
      const turn = Math.abs(((p.yaw - m.yaw) % 360 + 540) % 360 - 180);
      for (const monster of f.monsters) {
        const back = monster.awake && (monster.seenBy & (1 << i)) !== 0 &&
          distance(p.origin, monster.origin) <= BEHIND_RANGE &&
          Math.abs(bearing(p, monster.origin)) > BEHIND_ANGLE;
        if (!back) {
          m.behind.delete(monster.id);
          continue;
        }
        const cooling = `behind:${p.token}`;
        if (
          turn > TURNING || m.behind.has(monster.id) ||
          this.arbiter.coolingDown(cooling, now)
        ) continue;
        const id = monster.id;
        const fill = { who: who(p), m: companionName(monster.cls) };
        this.offer(
          cooling,
          "danger",
          100,
          () => this.phrases.say("behind", fill),
          1000,
          () => {
            m.behind.add(id);
            this.arbiter.cool(cooling, 6000, this.opts.now());
          },
        );
        break;
      }
    });
  }

  private health(
    p: PlayerFacts,
    m: Squadmate,
    who: string,
    now: number,
  ): void {
    if (p.health > RECOVERED) m.warned = 0;
    const level = p.health <= CRITICAL ? 2 : p.health < HURT ? 1 : 0;
    const key = `health:${p.token}`;
    if (level <= m.warned) return;
    // a warning just given holds the next one back, unless it got worse
    if (level === 1 && this.arbiter.coolingDown(key, now)) return;
    // he is on his way with something for it: only "nearly dead" is news
    if (level === 1 && this.intentions?.tending(p.token) === true) return;
    this.offer(
      key,
      "danger",
      level === 2 ? 95 : 80,
      () => this.phrases.say(level === 2 ? "critical" : "hurt", { who }),
      2000,
      () => {
        m.warned = level;
        this.arbiter.cool(key, 10000, this.opts.now());
      },
    );
  }

  private ammo(
    p: PlayerFacts,
    m: Squadmate,
    who: string,
    now: number,
  ): void {
    AMMO.forEach(({ ammo, low, weapons }, i) => {
      if (p[ammo] >= low) {
        m.ammo.delete(i);
        return;
      }
      const key = `ammo:${p.token}:${i}`;
      if (
        (p.weapon & weapons) === 0 || m.ammo.has(i) ||
        this.arbiter.coolingDown(key, now)
      ) return;
      this.offer(
        key,
        "status",
        55,
        () => this.phrases.say("ammo", { who, ammo }),
        4000,
        () => {
          m.ammo.add(i);
          this.arbiter.cool(key, 90000, this.opts.now());
        },
      );
    });
  }

  /** "Clear" once a fight: kills, then nothing awake near anyone */
  private clear(f: TacticsFacts, now: number): void {
    if (this.secrets !== null) {
      this.fightKills += Math.max(0, f.kills - this.kills);
    }
    this.kills = f.kills;
    const busy = f.monsters.some((m) =>
      m.awake && (
        (f.npc !== null && distance(f.npc.origin, m.origin) <= CLEAR_RANGE) ||
        f.players.some((p) =>
          p.alive && distance(p.origin, m.origin) <= CLEAR_RANGE
        )
      )
    );
    if (busy) {
      this.arbiter.drop("clear");
      this.quietSince = null;
      return;
    }
    this.quietSince ??= now;
    if (now - this.quietSince < CLEAR_MS || this.fightKills === 0) return;
    if (this.fightKills >= CLEAR_KILLS) {
      this.offer("clear", "status", 40, () => this.phrases.say("clear"), 20000);
    }
    this.fightKills = 0;
  }

  private secret(f: TacticsFacts): void {
    if (this.secrets !== null && f.secrets > this.secrets) {
      this.offer(
        "secret",
        "status",
        45,
        () => this.phrases.say("secret"),
        30000,
      );
    }
    this.secrets = f.secrets;
  }

  private key(f: TacticsFacts): void {
    for (const [bit, key] of KEYS) {
      if ((this.keys & bit) !== 0) continue;
      if (!f.players.some((p) => (p.items & bit) !== 0)) continue;
      this.keys |= bit;
      this.offer(
        `key:${bit}`,
        "status",
        50,
        () => this.phrases.say("key", { key }),
        45000,
      );
    }
  }

  private exit(f: TacticsFacts): void {
    if (this.exitSaid || !f.exitSeen) return;
    const left = f.total - f.kills;
    this.offer(
      "exit",
      "status",
      35,
      () =>
        this.phrases.say(left > 0 ? "exitLeft" : "exit", { n: String(left) }),
      2000,
      () => this.exitSaid = true,
    );
  }
}

/** How far from a player or him a monster is looked at, and the exit */
const SIGHT = 1200;
const EXIT_SIGHT = 800;

const exitAt: Vec = [0, 0, 0];
const whoAt: Vec = [0, 0, 0];
const eye = new Float32Array(3);
const at = new Float32Array(3);
const zero = new Float32Array(3);
const fwd = new Float32Array(3);
const right = new Float32Array(3);
const up = new Float32Array(3);

function str(ofs: number): string {
  return ofs ? PR_GetString(ofs) : "";
}

function centre(e: edict_t, out: Vec): Vec {
  for (let k = 0; k < 3; k++) out[k] = (e.v.absmin[k] + e.v.absmax[k]) / 2;
  return out;
}

/** Whether `from` has a line to `to` through the world and its brushes */
function lineOfSight(from: edict_t, to: Vec): boolean {
  for (let k = 0; k < 3; k++) {
    eye[k] = from.v.origin[k] + from.v.view_ofs[k];
    at[k] = to[k];
  }
  // the companion has no view_ofs
  if (from.v.view_ofs[2] === 0) eye[2] += 22;
  const t = SV_Move(eye, zero, zero, at, MOVE_NOMONSTERS, from);
  return t.fraction >= 0.98;
}

/** The facts as the running server has them. The objects are reused. */
export class EngineTacticsWorld implements TacticsWorld {
  private readonly source = new EngineNpcWorld();
  private readonly out: TacticsFacts = {
    players: [],
    npc: null,
    monsters: [],
    secrets: 0,
    kills: 0,
    total: 0,
    exitSeen: false,
  };
  private readonly playerPool: PlayerFacts[] = [];
  private readonly playerEdicts: edict_t[] = [];
  private readonly monsterPool: MonsterFacts[] = [];
  private readonly him = { origin: [0, 0, 0] as Vec, alive: false };
  private readonly exits: edict_t[] = [];
  private npcEdict: edict_t | null = null;
  private lastLevel = "";

  level(): string {
    const level = this.source.level();
    if (level !== this.lastLevel) {
      this.lastLevel = level;
      this.npcEdict = null;
    }
    return level;
  }

  private companion(): edict_t | null {
    const e = this.npcEdict;
    if (e !== null && !e.free && str(e.v.classname) === COMPANION_CLASS) {
      return e;
    }
    this.npcEdict = null;
    if (sv.active !== true || sv.edicts === null) return null;
    for (let i = svs.maxclients + 1; i < sv.num_edicts; i++) {
      const c = sv.edicts[i];
      if (!c.free && str(c.v.classname) === COMPANION_CLASS) {
        this.npcEdict = c;
        break;
      }
    }
    return this.npcEdict;
  }

  edict(): edict_t | null {
    return this.companion();
  }

  name(): string {
    const e = this.companion();
    const name = e === null ? "" : sanitizeText(str(e.v.netname), 24);
    return name === "" ? "Grix" : name;
  }

  claim(): void {
    const e = this.companion();
    if (e === null) return;
    const f = GetEdictFieldValue(e, "comp_voiced");
    // game seconds, so a claim lapses by itself with whoever made it
    if (f !== null) e._fieldAccessor.setFloat(f.ofs, sv.time + CLAIM_S);
  }

  takeBark(): number {
    const e = this.npcEdict;
    if (e === null || e.free) return 0;
    const f = GetEdictFieldValue(e, "comp_bark_id");
    if (f === null) return 0;
    const bark = e._fieldAccessor.getFloat(f.ofs);
    if (bark !== 0) e._fieldAccessor.setFloat(f.ofs, 0);
    return bark;
  }

  facts(): TacticsFacts | null {
    const npc = this.companion();
    if (npc === null) return null;
    const out = this.out;
    this.players(out);
    for (let k = 0; k < 3; k++) this.him.origin[k] = npc.v.origin[k];
    this.him.alive = npc.v.health > 0;
    out.npc = this.him;

    out.monsters.length = 0;
    this.exits.length = 0;
    for (let i = svs.maxclients + 1; i < sv.num_edicts; i++) {
      const e = sv.edicts![i];
      if (e.free) continue;
      const cls = str(e.v.classname);
      if (cls === "trigger_changelevel") {
        this.exits.push(e);
      } else if (
        (e.v.flags & FL_MONSTER) !== 0 && cls.startsWith("monster_") &&
        e.v.health > 0 && e.v.solid !== 0
      ) this.monster(out, npc, e, i, cls);
    }

    const g = PR_GlobalStruct();
    out.secrets = g.found_secrets;
    out.kills = g.killed_monsters;
    out.total = g.total_monsters;
    out.exitSeen = this.exits.some((e) => this.exitInSight(e, npc));
    return out;
  }

  private players(out: TacticsFacts): void {
    out.players.length = 0;
    this.playerEdicts.length = 0;
    for (let i = 0; i < svs.maxclients; i++) {
      const c = svs.clients![i];
      if (c == null || !c.active || !c.spawned || c.edict === null) continue;
      const e = c.edict;
      const n = out.players.length;
      const p = this.playerPool[n] ??= {
        token: "",
        name: "",
        alive: false,
        health: 0,
        armor: 0,
        shells: 0,
        nails: 0,
        rockets: 0,
        cells: 0,
        weapon: 0,
        items: 0,
        origin: [0, 0, 0],
        yaw: 0,
      };
      p.token = `player:${i}`;
      p.name = sanitizeText(c.name, 24) || "player";
      p.health = e.v.health;
      p.alive = e.v.health > 0;
      p.armor = e.v.armorvalue;
      p.shells = e.v.ammo_shells;
      p.nails = e.v.ammo_nails;
      p.rockets = e.v.ammo_rockets;
      p.cells = e.v.ammo_cells;
      p.weapon = e.v.weapon;
      p.items = e.v.items;
      for (let k = 0; k < 3; k++) p.origin[k] = e.v.origin[k];
      AngleVectors(e.v.v_angle, fwd, right, up);
      p.yaw = Math.atan2(fwd[1], fwd[0]) * 180 / Math.PI;
      out.players.push(p);
      this.playerEdicts.push(e);
    }
  }

  private monster(
    out: TacticsFacts,
    npc: edict_t,
    e: edict_t,
    index: number,
    cls: string,
  ): void {
    const m = this.monsterPool[out.monsters.length] ??= {
      id: 0,
      cls: "",
      origin: [0, 0, 0],
      awake: false,
      seenBy: 0,
      seen: false,
    };
    centre(e, m.origin);
    const enemy = e.v.enemy;
    m.id = index;
    m.cls = cls;
    m.awake = enemy > 0 &&
      (enemy <= svs.maxclients || sv.edicts![enemy] === npc);
    m.seenBy = 0;
    out.players.forEach((p, i) => {
      if (
        p.alive && distance(p.origin, m.origin) <= SIGHT &&
        lineOfSight(this.playerEdicts[i], m.origin)
      ) m.seenBy |= 1 << i;
    });
    m.seen = distance(this.him.origin, m.origin) <= SIGHT &&
      lineOfSight(npc, m.origin);
    if (m.seenBy !== 0 || m.seen || m.awake) out.monsters.push(m);
  }

  private exitInSight(e: edict_t, npc: edict_t): boolean {
    centre(e, exitAt);
    const sees = (who: edict_t) =>
      distance(centre(who, whoAt), exitAt) <= EXIT_SIGHT &&
      lineOfSight(who, exitAt);
    return this.playerEdicts.some((p) => p.v.health > 0 && sees(p)) ||
      sees(npc);
  }
}

export interface Npc {
  step(): void;
  /** Null without a model */
  brain: NpcBrain | null;
  tactics: NpcTactics;
  intentions: Initiative;
  arbiter: SpeechArbiter;
  /** An order written here comes before his own, as a player's does */
  world: EngineNpcWorld;
}

/**
 * Start the NPC on the running server: the tactics, and with a model url the
 * brain, sharing one arbiter. game_server.ts calls step() after SV_Physics.
 * `overrides` is for tests and checks (a scripted fetch, a clock, the dice).
 */
export function startNpc(
  baseUrl: string | null,
  model: string,
  overrides: Partial<NpcBrainOptions> = {},
  random: () => number = Math.random,
): Npc {
  const opts = { ...defaultNpcOptions(baseUrl ?? "", model), ...overrides };
  const arbiter = new SpeechArbiter({
    minGapMs: opts.sayMinGapMs,
    perMinute: opts.sayPerMinute,
    random,
  });
  const cvar = registered("npc_chatter", "1");
  // 0: he only follows, fights, talks and does as he is told
  const initiative = registered("npc_initiative", "1");
  const world = new EngineNpcWorld();
  const brain = baseUrl === null ? null : new NpcBrain(world, opts, arbiter);
  const tacticsWorld = new EngineTacticsWorld();
  const say = (name: string, text: string) => {
    world.say(`${name}: ${text}`);
    brain?.heardSelf(name, text);
  };
  const tactics = new NpcTactics(tacticsWorld, arbiter, {
    now: opts.now,
    say,
  });
  const body = new EngineBody(() => tacticsWorld.edict());
  const intentions: Initiative = new Initiative(body, arbiter, {
    now: opts.now,
    say: (text) => say(tacticsWorld.name(), text),
    propose: brain === null ?
      undefined :
      (offers, scene, quiet) =>
        brain.propose(
          describe(offers, scene, quiet, intentions.intention.doing),
        ),
  });
  if (brain !== null) {
    brain.doing = () => {
      const now = intentions.intention;
      return now.kind === "follow" ? null : now.doing;
    };
  }
  tactics.intentions = intentions;
  // an order the brain writes for a player comes before his own
  const setGoal = world.setGoal.bind(world);
  world.setGoal = (token, use) => {
    const ok = setGoal(token, use);
    const npc = tacticsWorld.edict();
    const f = npc === null ? null : GetEdictFieldValue(npc, "comp_order");
    if (ok && f !== null) {
      const kind = ORDERS[npc!._fieldAccessor.getFloat(f.ofs)];
      if (kind !== undefined) intentions.command(kind);
    }
    return ok;
  };
  Host_SetChatListener((client, text) => {
    if (client.edict === null) return;
    // "quiet" first, so an answer to it is the last he says
    if (tactics.chat(sanitizeText(text, 160))) return;
    brain?.onChat(
      world.tokenFor(client.edict),
      client.name,
      text,
      world.distanceTo(client.edict),
    );
  });
  return {
    step: () => {
      arbiter.chatter = cvar.value;
      if (initiative.value === 0 && tactics.intentions !== null) {
        intentions.stop();
        tactics.intentions = null;
      } else if (initiative.value !== 0) tactics.intentions = intentions;
      tactics.step();
      brain?.step();
    },
    brain,
    tactics,
    intentions,
    arbiter,
    world,
  };
}

/** companion.qc's COMP_O_*, as the orders a player's line writes */
const ORDERS: readonly (OrderKind | undefined)[] = [
  undefined,
  "follow",
  "hold",
  "goto",
  "attack",
];

function registered(name: string, value: string): cvar_t {
  let cvar = Cvar_FindVar(name);
  if (cvar === null) {
    Cvar_RegisterVariable(new cvar_t(name, value));
    cvar = Cvar_FindVar(name)!;
  }
  return cvar;
}
