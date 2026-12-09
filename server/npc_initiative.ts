// Origin: Icaro
/**
 * What the companion decides to do on his own: options made from what he can
 * see and reach, one of them picked as his intention, and a player's order
 * over all of it. No engine here: server/npc_survey.ts looks and acts for him,
 * and server/npc_tactics.ts calls step() with the facts.
 */
import type { ProactiveRequest } from "./npc_brain.ts";
import { companionName } from "./npc_companion.ts";
import {
  IT_GRENADE_LAUNCHER,
  IT_KEY1,
  IT_KEY2,
  IT_NAILGUN,
  IT_ROCKET_LAUNCHER,
  IT_SHOTGUN,
  IT_SUPER_NAILGUN,
  IT_SUPER_SHOTGUN,
} from "../src/games/quake/quakedef.ts";
import type { MonsterFacts, PlayerFacts, TacticsFacts } from "./npc_tactics.ts";
import { type LineKind, Phrases, type SpeechArbiter } from "./npc_speech.ts";

type Vec = [number, number, number];

export type ItemKind =
  | "health"
  | "shells"
  | "nails"
  | "rockets"
  | "cells"
  | "silver key"
  | "gold key"
  | "supershotgun";

/** Something he knows of and, unless locked, can walk to and back from */
export interface Thing {
  /** The same for as long as the map lasts */
  key: string;
  kind: "door" | "locked" | "button" | "item" | "exit" | "unexplored";
  /** Its edict, 0 for a place */
  index: number;
  /** Where he stands to reach it */
  at: Vec;
  origin: Vec;
  item?: ItemKind;
}

export interface Him {
  alive: boolean;
  health: number;
  mode: "follow" | "hold" | "goto";
  /** 2 once he has a super shotgun */
  weapon: number;
  carrying: ItemKind | null;
}

export interface Scene {
  facts: TacticsFacts;
  him: Him;
  things: Thing[];
}

/** companion.qc's COMP_F_* */
export const F_HUSH = 1;
export const F_EXACT = 8;
export const F_PACE = 2;
export const F_TAKE = 4;

/** One order to him */
export interface Errand {
  kind: "go" | "follow" | "attack" | "give";
  at?: Vec;
  /** An edict: what to take or press, or the monster */
  target?: number;
  /** The player followed or handed to */
  player?: string;
  flags?: number;
  /** What he watches once there */
  face?: Vec;
  /** The most seconds it may take */
  secs: number;
}

export interface Body {
  /** Null when he is not on the map */
  look(facts: TacticsFacts, now: number): { him: Him; things: Thing[] } | null;
  /** FALSE when it cannot be done */
  run(errand: Errand): boolean;
  /** Back to following */
  release(): void;
  /** How the last errand ended, cleared by reading: 1 done, 2 not, 0 neither */
  done(): number;
  /** A place near him that no monster after him can see, or null */
  cover(facts: TacticsFacts): Vec | null;
  /** A place off to the side of `p`'s line to `m`, or null */
  flank(m: MonsterFacts, p: PlayerFacts): Vec | null;
  reset(): void;
}

export type ActionKind =
  | "follow"
  | "give"
  | "health"
  | "key"
  | "ammo"
  | "door"
  | "arm"
  | "press"
  | "lead"
  | "scout"
  | "cover"
  | "retreat"
  | "guard"
  | "flank"
  | "focus";

export interface Option {
  /** The same for the same act on the same thing */
  id: string;
  kind: ActionKind;
  score: number;
  /** "checking the door on your left" */
  doing: string;
  /** "we haven't been through it" */
  reason: string;
  /** Said when he sets out */
  line: LineKind;
  fill: Record<string, string>;
  errand: Errand | null;
  /** The second leg, once the first is done */
  then?: Errand;
  /** Done once, it is not offered again on this map */
  once?: boolean;
  /** Seconds he looks about once there, before he comes back */
  linger?: number;
}

export type OrderKind = "follow" | "hold" | "goto" | "attack";

export interface Proposal {
  id: string;
  say: string | null;
}

export interface InitiativeOptions {
  now: () => number;
  /** Say a line to the squad */
  say: (text: string) => void;
  /**
   * Ask the model which of these to do, calm moments only. Null when it is not
   * asked; a rejected or null answer takes the rule's pick.
   */
  propose?: (
    offers: Option[],
    scene: Scene,
    /** Set when he is to choose and say nothing */
    quiet: string | null,
  ) => Promise<Proposal | null> | null;
}

/** Between two looks for something to do */
const THINK_MS = 3000;
/** With the players after an errand, before the next */
const REST_MS = 4000;
/** The brain asks no more often than this */
const STAY_MS = 10000;
const REFLEXES: ReadonlySet<string> = new Set([
  "cover",
  "retreat",
  "guard",
  "flank",
  "focus",
]);
const ORDERED = {
  hold: "holding here",
  goto: "going where you sent me",
  attack: "going after that one",
} as const;
const FOLLOW_ORDER_MS = 60000;
const ATTACK_ORDER_MS = 30000;
const GOTO_ORDER_MS = 60000;
/** Stood this long where a player sent him, he is his own again */
const ARRIVED_MS = 15000;
/** A proposal later than this is dropped for the rule's pick */
export const PROPOSAL_MS = 3000;
/** An option the rule scores this high is not put to the model */
const URGENT = 75;
/** A new option must beat the one he is on by this much */
const SWITCH = 25;
/** No further from every player than this on his own */
const REACH = 900;
/** An errand is given up when the players are this far off */
const LOST = 1300;
/** And this far when what he is about can wait */
const LEASH = 800;
/** Scouting, once the players move on */
const SCOUT_LEASH = 400;
/** A player who moved this recently is on the way somewhere */
const MOVING_MS = 2000;
const FIGHT_RANGE = 800;
const FAILED_MS = 60000;
const DECLINE_MS = 15000;
const MAX_OFFERS = 6;

const RANGED =
  /^monster_(ogre|ogre_marksman|army|enforcer|wizard|hell_knight|shalrath)$/;

const RELEASE =
  /\b(do your (own )?thing|your call|up to you|carry on|as you were|you'?re free|go ahead|off you go|move out)\b/i;
const DECLINE =
  /^\W*((hey|ok|okay|grix)\W+)*(no|nope|nah|don'?t|leave it|forget it|not now)\b/i;
const ASKS_DOING =
  /\bwhat((\s+are|'?re|\s+r)\s+(you|u)\s+(doing|up to)|'?s\s+(your|the)\s+plan)\b|\bwhere\s+are\s+you\s+(going|off to|headed)\b/i;
const WAITS = /\b(wait|stay|hold)\b/i;

function distance(a: Vec, b: Vec): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function side(p: PlayerFacts, to: Vec): string {
  const a = Math.atan2(to[1] - p.origin[1], to[0] - p.origin[0]) * 180 /
    Math.PI;
  const angle = ((a - p.yaw) % 360 + 540) % 360 - 180;
  if (Math.abs(angle) < 45) return "ahead";
  if (Math.abs(angle) > 135) return "behind you";
  return angle > 0 ? "on your left" : "on your right";
}

interface Intention {
  option: Option;
  until: number;
  /** 1 the first leg, 2 the second, 3 looking about */
  leg: number;
}

interface Order {
  kind: OrderKind;
  until: number;
  wait: boolean;
  arrived: boolean;
}

export class Initiative {
  private current: Intention | null = null;
  private order: Order | null = null;
  private readonly done = new Set<string>();
  private readonly declined = new Set<string>();
  private readonly failed = new Map<string, number>();
  private readonly cooling = new Map<string, number>();
  private readonly said = new Map<ActionKind, number>();
  private nextThink = -Infinity;
  /** What each player was short of at the last look */
  private news = "";
  private restUntil = -Infinity;
  private announced: { id: string; at: number } | null = null;
  /** Where the leader was, and since when it has stayed about there */
  private trail: { token: string; at: Vec; since: number } | null = null;
  private pending:
    | { at: number; reply: Proposal | null | undefined; pick: Option }
    | null = null;
  private scene: Scene | null = null;
  private asked = false;
  private epoch = 0;
  private readonly phrases: Phrases;

  constructor(
    private readonly body: Body,
    private readonly arbiter: SpeechArbiter,
    private readonly opts: InitiativeOptions,
  ) {
    this.phrases = new Phrases(arbiter.opts.random);
  }

  /** What he is about: there is always something, if only being with them */
  get intention(): Option {
    return this.current?.option ?? {
      id: "follow",
      kind: "follow",
      score: 20,
      doing: this.order === null || this.order.kind === "follow" ?
        "staying with you" :
        ORDERED[this.order.kind],
      reason: this.order === null ? "nothing needs doing" : "you asked",
      line: "stay",
      fill: {},
      errand: null,
    };
  }

  get ordered(): OrderKind | null {
    return this.order?.kind ?? null;
  }

  /** Whether he is seeing to this player's health right now */
  tending(token: string): boolean {
    const o = this.current?.option;
    return o !== undefined && heals(o) &&
      (o.errand?.player ?? o.then?.player) === token;
  }

  /** A new map: nothing known, nothing owed */
  reset(): void {
    this.current = null;
    this.order = null;
    this.done.clear();
    this.declined.clear();
    this.failed.clear();
    this.cooling.clear();
    this.said.clear();
    this.nextThink = -Infinity;
    this.news = "";
    this.restUntil = -Infinity;
    this.announced = null;
    this.trail = null;
    this.pending = null;
    this.scene = null;
    this.epoch++;
    this.body.reset();
  }

  /** Give up whatever he chose himself */
  stop(): void {
    this.pending = null;
    if (this.current === null) return;
    this.current = null;
    this.body.release();
  }

  /** A player's order has been written to him: it comes before his own */
  command(kind: OrderKind): void {
    const now = this.opts.now();
    this.current = null;
    this.pending = null;
    const wait = kind === "hold" || (kind === "goto" && this.asked);
    this.order = {
      kind,
      wait,
      arrived: false,
      until: wait ? Infinity : now +
        (kind === "follow" ?
          FOLLOW_ORDER_MS :
          kind === "attack" ?
          ATTACK_ORDER_MS :
          GOTO_ORDER_MS),
    };
  }

  /** A player's line. TRUE when it asked what he is doing, and he said. */
  chat(text: string, named: boolean): boolean {
    const now = this.opts.now();
    this.asked = WAITS.test(text);
    if (RELEASE.test(text) && this.order !== null) {
      this.order = null;
      this.body.release();
    }
    const last = this.announced;
    if (
      last !== null && now - last.at < DECLINE_MS && DECLINE.test(text)
    ) {
      this.declined.add(last.id);
      this.announced = null;
      if (this.current?.option.id === last.id) this.stop();
    }
    const solo = this.scene !== null && this.scene.facts.players.length === 1;
    if (!ASKS_DOING.test(text) || !(named || solo)) return false;
    if (this.arbiter.replyGate(now) !== "ok") return false;
    this.arbiter.replied(now);
    this.opts.say(this.answer());
    return true;
  }

  /** "What are you doing?" */
  answer(): string {
    const o = this.current?.option;
    if (o !== undefined) {
      return `${o.doing[0].toUpperCase()}${o.doing.slice(1)}: ${o.reason}.`;
    }
    switch (this.order?.kind) {
      case "hold":
        return "Holding here, like you said.";
      case "goto":
        return "Going where you sent me.";
      case "attack":
        return "Going after the one you pointed at.";
      default:
        return "Sticking with you. Nothing better to do yet.";
    }
  }

  /** Once per scan of the facts */
  step(facts: TacticsFacts, now: number): void {
    const looked = this.body.look(facts, now);
    if (looked === null) return;
    const scene: Scene = { facts, him: looked.him, things: looked.things };
    this.scene = scene;
    if (!scene.him.alive) {
      this.current = null;
      this.order = null;
      this.pending = null;
      return;
    }
    this.follow(scene, now);
    const result = this.body.done();
    if (result !== 0 && this.current !== null) this.finished(result, now);
    this.expire(scene, now);
    // sent somewhere, or told to hold: that stands
    if (this.order !== null && this.order.kind !== "follow") return;
    if (this.current !== null && this.stale(this.current, scene, now)) {
      this.stop();
    }

    if (
      facts.monsters.some((m) => m.awake && this.near(m, scene, FIGHT_RANGE))
    ) {
      this.fight(scene, now);
      return;
    }
    // monsters in view: no setting out on anything
    const calm = !facts.monsters.some((m) =>
      m.seen && this.near(m, scene, FIGHT_RANGE)
    );
    // told to follow: he stays with them
    if (this.order !== null || !calm) return;
    // something has changed for a player: think now, not on the next beat
    const news = facts.players.map((q) =>
      `${q.health < 35 ? 2 : q.health < 65 ? 1 : 0}${lowAmmo(q) ?? ""}`
    ).join();
    if (news !== this.news) {
      this.news = news;
      this.nextThink = now;
    }
    if (this.pending !== null) {
      this.proposed(scene, now);
      return;
    }
    if (now < this.nextThink) return;
    this.nextThink = now + THINK_MS;
    const offers = this.offers(scene, now);
    const best = offers[0];
    if (best === undefined || best.kind === "follow") return;
    // left behind: getting back comes first (stale() would drop it anyway)
    if (
      best.score < URGENT && best.kind !== "lead" && best.kind !== "give" &&
      this.behind(scene, this.leash(best, now))
    ) {
      return;
    }
    if (this.current !== null) {
      if (best.score > this.current.option.score + SWITCH) {
        this.begin(best, now);
      }
      return;
    }
    if (now < this.restUntil && best.score < URGENT) return;
    if (best.score < URGENT && offers.length > 1) {
      const quiet = !this.arbiter.allows("status", now) ?
        "you were asked to keep quiet" :
        this.arbiter.replyGate(now) !== "ok" ?
        "you spoke a moment ago" :
        null;
      const asked = this.opts.propose?.(offers, scene, quiet) ?? null;
      if (asked !== null) {
        const pending = {
          at: now,
          reply: undefined as Proposal | null | undefined,
          pick: best,
        };
        this.pending = pending;
        const epoch = this.epoch;
        asked.then(
          (reply) => {
            if (epoch === this.epoch) pending.reply = reply;
          },
          () => pending.reply = null,
        );
        return;
      }
    }
    this.begin(best, now);
  }

  private proposed(scene: Scene, now: number): void {
    const p = this.pending!;
    if (p.reply === undefined && now - p.at < PROPOSAL_MS) return;
    this.pending = null;
    // checked again against what is so now
    const offers = this.offers(scene, now);
    const reply = p.reply ?? null;
    const chosen = reply === null ?
      undefined :
      offers.find((o) => o.id === reply.id);
    if (chosen !== undefined) {
      if (chosen.kind !== "follow") this.begin(chosen, now, reply!.say);
      // it chose to stay: no rule's pick before it may be asked again
      else this.restUntil = now + STAY_MS;
      return;
    }
    const fallback = offers.find((o) => o.id === p.pick.id);
    if (fallback !== undefined) this.begin(fallback, now);
  }

  private fight(scene: Scene, now: number): void {
    this.pending = null;
    const c = this.current;
    const option = this.reflex(scene, now);
    if (option !== null && (c === null || option.score > c.option.score)) {
      this.cooling.set(option.kind, now + cooldown(option.kind));
      this.begin(option, now);
      return;
    }
    // an errand of a quiet moment waits for the next one
    if (c !== null && c.option.score < URGENT) this.stop();
  }

  private begin(
    option: Option,
    now: number,
    words: string | null = null,
  ): void {
    if (option.errand === null) {
      this.stop();
      return;
    }
    if (!this.body.run(option.errand)) {
      this.failed.set(option.id, now + FAILED_MS);
      return;
    }
    this.current = {
      option,
      leg: 1,
      until: now + option.errand.secs * 1000,
    };
    this.announce(option, now, words);
  }

  private announce(option: Option, now: number, words: string | null): void {
    const player = option.errand?.player ?? option.then?.player;
    const aid = heals(option);
    // said instead of the warning it answers: he is seeing to it
    if (aid && player !== undefined) this.arbiter.drop(`health:${player}`);
    if (option.kind === "cover" || option.kind === "retreat") {
      this.arbiter.drop("selfHurt");
    }
    if (now - (this.said.get(option.kind) ?? -Infinity) < 20000) return;
    const epoch = this.epoch;
    // what he does in a fight, or for the hurt, is worth the danger slot
    const urgent = aid || REFLEXES.has(option.kind);
    this.arbiter.offer({
      key: "intent",
      cls: urgent ? "danger" : "status",
      priority: urgent ? 82 : 48,
      text: () => words ?? this.phrases.say(option.line, option.fill),
      ttlMs: urgent ? 7000 : 3000,
      onSaid: () => {
        if (epoch !== this.epoch) return;
        const at = this.opts.now();
        this.said.set(option.kind, at);
        this.announced = { id: option.id, at };
      },
    }, now);
    // a "no" counts from the moment he chose, said or not
    this.announced = { id: option.id, at: now };
  }

  private finished(result: number, now: number): void {
    const c = this.current!;
    const o = c.option;
    if (c.leg === 3) {
      this.end(now);
      return;
    }
    if (result !== 1) {
      this.failed.set(o.id, now + FAILED_MS);
      this.end(now);
      return;
    }
    if (c.leg === 1 && o.then !== undefined && this.body.run(o.then)) {
      c.leg = 2;
      c.until = now + o.then.secs * 1000;
      return;
    }
    if (o.once === true) this.done.add(o.id);
    if (o.linger !== undefined) {
      c.leg = 3;
      c.until = now + o.linger * 1000;
      return;
    }
    // handing over frees him by itself; a place reached holds him till told
    if (c.leg === 1 && o.kind !== "give") this.body.release();
    this.current = null;
    this.restUntil = now + REST_MS;
  }

  /** Back to the players, saying what he found where there is something */
  private end(now: number): void {
    const c = this.current!;
    const o = c.option;
    this.current = null;
    this.restUntil = now + REST_MS;
    this.body.release();
    if (c.leg !== 3 || (o.kind !== "door" && o.kind !== "scout")) return;
    const found = this.scene !== null &&
      this.scene.facts.monsters.some((m) => m.seen);
    if (found) return; // the detectors name what it is
    this.arbiter.offer({
      key: "found",
      cls: "status",
      priority: 30,
      text: () =>
        this.phrases.say(o.kind === "door" ? "doorClear" : "scoutClear"),
      ttlMs: 4000,
    }, now);
  }

  private expire(scene: Scene, now: number): void {
    const o = this.order;
    if (o === null) return;
    if (
      o.kind === "goto" && !o.arrived && !o.wait && scene.him.mode === "hold"
    ) {
      o.arrived = true;
      o.until = now + ARRIVED_MS;
    }
    if (now < o.until) return;
    this.order = null;
    // stood where he was sent: he comes back
    if (o.kind === "goto") this.body.release();
  }

  private stale(c: Intention, scene: Scene, now: number): boolean {
    if (now > c.until) {
      if (c.leg === 3) {
        this.end(now);
        return false;
      }
      return true;
    }
    const o = c.option;
    const leash = o.score < URGENT ? this.leash(o, now) : LOST;
    if (o.kind !== "lead" && o.kind !== "give" && this.behind(scene, leash)) {
      return true;
    }
    const who = o.errand?.player ?? o.then?.player;
    if (who === undefined) return false;
    const p = scene.facts.players.find((p) => p.token === who);
    return p === undefined || !p.alive ||
      (o.kind === "health" && p.health >= 90) ||
      (o.kind === "guard" && p.health >= 60);
  }

  /** How far from the players a thing of no urgency may take him */
  private leash(o: Option, now: number): number {
    // on the move: only what is on their way, but a player's needs are
    const forPlayer = (o.errand?.player ?? o.then?.player) !== undefined;
    return !forPlayer && now - (this.trail?.since ?? -Infinity) < MOVING_MS ?
      SCOUT_LEASH :
      LEASH;
  }

  /** No player within `range` of him */
  private behind(scene: Scene, range: number): boolean {
    const at = scene.facts.npc!.origin;
    return !scene.facts.players.some((p) =>
      p.alive && distance(p.origin, at) <= range
    );
  }

  private near(
    what: { origin: Vec },
    scene: Scene,
    range: number,
  ): boolean {
    return scene.facts.players.some((p) =>
      p.alive && distance(p.origin, what.origin) <= range
    ) || (scene.facts.npc !== null && range < LEASH &&
      distance(scene.facts.npc.origin, what.origin) <= range);
  }

  /** The player nearest him */
  private leader(scene: Scene): PlayerFacts | null {
    let best: PlayerFacts | null = null;
    let d = Infinity;
    const at = scene.facts.npc?.origin;
    if (at === undefined) return null;
    for (const p of scene.facts.players) {
      if (!p.alive) continue;
      const e = distance(p.origin, at);
      if (e < d) best = p, d = e;
    }
    return best;
  }

  private follow(scene: Scene, now: number): void {
    const p = this.leader(scene);
    if (p === null) return;
    const t = this.trail;
    if (
      t === null || t.token !== p.token || distance(t.at, p.origin) > 96
    ) {
      this.trail = { token: p.token, at: [...p.origin], since: now };
    }
  }

  /** What there is to do in a quiet moment, best first */
  offers(scene: Scene, now: number): Option[] {
    const leader = this.leader(scene);
    if (leader === null) return [];
    const him = scene.facts.npc!;
    const players = scene.facts.players.filter((p) => p.alive);
    const idle = now - (this.trail?.since ?? now);
    const who = (p: PlayerFacts) => players.length === 1 ? "you" : p.name;
    const are = (p: PlayerFacts) =>
      players.length === 1 ? "you're" : `${p.name} is`;
    const out: Option[] = [];
    const within = (t: Thing, p: PlayerFacts = leader) =>
      distance(t.at, p.origin) <= REACH;
    const nearest = (fits: (t: Thing) => boolean): Thing | null => {
      let best: Thing | null = null;
      let d = Infinity;
      for (const t of scene.things) {
        if (!fits(t)) continue;
        const e = distance(t.at, him.origin);
        if (e < d) best = t, d = e;
      }
      return best;
    };
    const fetch = (
      kind: "health" | "key" | "ammo",
      t: Thing,
      p: PlayerFacts,
      score: number,
      what: string,
      reason: string,
    ): Option => ({
      id: `${kind}:${t.key}:${p.token}`,
      kind,
      score,
      doing: `getting ${what} for ${who(p)}`,
      reason,
      line: kind === "health" ?
        "goHealth" :
        kind === "key" ?
        "goKey" :
        "goAmmo",
      fill: { who: who(p), what },
      errand: {
        kind: "go",
        at: t.at,
        target: t.index,
        flags: F_TAKE,
        secs: 20,
      },
      then: { kind: "give", player: p.token, secs: 20 },
    });

    const carried = scene.him.carrying;
    if (carried !== null) {
      const p = carried === "health" ?
        players.reduce((a, b) => b.health < a.health ? b : a) :
        leader;
      out.push({
        id: `give:${carried}`,
        kind: "give",
        score: 90,
        doing: `bringing ${who(p)} the ${carried}`,
        reason: "I've got it on me",
        line: "give",
        fill: { who: who(p), what: carried },
        errand: { kind: "give", player: p.token, secs: 25 },
      });
    } else {
      for (const p of players) {
        if (p.health >= 65) continue;
        const t = nearest((t) => t.item === "health" && within(t, p));
        if (t !== null) {
          out.push(fetch(
            "health",
            t,
            p,
            55 + (65 - Math.max(0, p.health)),
            "health",
            `${are(p)} hurt`,
          ));
        }
      }
      for (const key of ["silver key", "gold key"] as const) {
        const bit = key === "silver key" ? IT_KEY1 : IT_KEY2;
        if (players.some((p) => (p.items & bit) !== 0)) continue;
        const t = nearest((t) => t.item === key && within(t));
        if (t !== null) {
          const locked = scene.things.some((t) => t.kind === "locked");
          out.push(fetch(
            "key",
            t,
            leader,
            62,
            `the ${key}`,
            locked ? "there's a locked door" : "we'll want it",
          ));
        }
      }
      for (const p of players) {
        const short = lowAmmo(p);
        if (short === null) continue;
        const t = nearest((t) => t.item === short && within(t, p));
        if (t !== null) {
          out.push(
            fetch("ammo", t, p, 52, short, `${are(p)} running out`),
          );
        }
      }
    }

    const door = nearest((t) =>
      t.kind === "door" && within(t) && !this.done.has(`door:${t.key}`)
    );
    if (door !== null) {
      const where = side(leader, door.origin);
      out.push({
        id: `door:${door.key}`,
        kind: "door",
        score: 45 - distance(door.at, him.origin) / 100,
        doing: `checking the door ${where}`,
        reason: "we haven't been through it",
        line: "goDoor",
        fill: { dir: where },
        errand: {
          kind: "go",
          at: door.at,
          face: door.origin,
          flags: F_HUSH,
          secs: 20,
        },
        once: true,
        linger: 2,
      });
    }
    const gun = nearest((t) => t.item === "supershotgun" && within(t));
    if (gun !== null && scene.him.weapon !== 2) {
      out.push({
        id: `arm:${gun.key}`,
        kind: "arm",
        score: 42,
        doing: "picking up the double barrel",
        reason: "it hits harder than mine",
        line: "goArm",
        fill: {},
        errand: {
          kind: "go",
          at: gun.at,
          target: gun.index,
          flags: F_TAKE,
          secs: 20,
        },
        once: true,
      });
    }
    const button = nearest((t) => t.kind === "button" && within(t));
    if (button !== null) {
      out.push({
        id: `press:${button.key}`,
        kind: "press",
        score: 36,
        doing: "hitting that switch",
        reason: "it might open something",
        line: "goPress",
        fill: {},
        errand: {
          kind: "go",
          at: button.at,
          target: button.index,
          secs: 20,
        },
        once: true,
      });
    }
    const exit = nearest((t) => t.kind === "exit");
    if (exit !== null && distance(leader.origin, exit.at) > 200) {
      const cleared = scene.facts.total > 0 &&
        scene.facts.kills >= scene.facts.total * 0.7;
      out.push({
        id: `lead:${exit.key}`,
        kind: "lead",
        score: cleared || idle > 8000 ? 50 : 24,
        doing: "taking us to the exit",
        reason: cleared ? "we're about done here" : "I know the way",
        line: "goLead",
        fill: {},
        errand: { kind: "go", at: exit.at, flags: F_PACE, secs: 60 },
      });
    }
    const unseen = nearest((t) => t.kind === "unexplored" && within(t));
    if (unseen !== null && idle > 5000) {
      const where = side(leader, unseen.origin);
      out.push({
        id: `scout:${unseen.key}`,
        kind: "scout",
        score: 32,
        doing: `scouting ${where}`,
        reason: "we haven't looked there",
        line: "goScout",
        fill: { dir: where },
        errand: { kind: "go", at: unseen.at, flags: F_HUSH, secs: 15 },
        once: true,
        linger: 1,
      });
    }
    out.push({
      id: "follow",
      kind: "follow",
      score: 20,
      doing: `staying with ${who(leader)}`,
      reason: "nothing needs doing",
      line: "stay",
      fill: {},
      errand: null,
    });
    return out.filter((o) =>
      !this.done.has(o.id) && !this.declined.has(o.id) &&
      (this.failed.get(o.id) ?? -Infinity) <= now
    ).sort((a, b) => b.score - a.score).slice(0, MAX_OFFERS);
  }

  /** What to do at once in a fight, or null to fight where he is */
  private reflex(scene: Scene, now: number): Option | null {
    const leader = this.leader(scene);
    if (leader === null) return null;
    const him = scene.facts.npc!;
    const players = scene.facts.players.filter((p) => p.alive);
    const ready = (kind: ActionKind) =>
      (this.cooling.get(kind) ?? -Infinity) <= now;
    const who = (p: PlayerFacts) => players.length === 1 ? "you" : p.name;
    const after = scene.facts.monsters.filter((m) => m.awake);

    // a player near death and health close by
    for (const p of players) {
      if (p.health >= 35 || scene.him.health < 60) continue;
      const o = this.offers(scene, now).find((o) =>
        o.kind === "health" && o.then?.player === p.token
      );
      const t = o?.errand?.at;
      if (o !== undefined && t !== undefined && distance(t, p.origin) < 500) {
        return { ...o, score: 105 };
      }
    }
    if (scene.him.health < 60 && ready("cover") && after.some((m) => m.seen)) {
      const at = this.body.cover(scene.facts);
      if (at !== null) {
        return {
          id: "cover",
          kind: "cover",
          score: 100,
          doing: "taking cover",
          reason: "I'm hit",
          line: "cover",
          fill: {},
          errand: { kind: "go", at, flags: F_HUSH | F_EXACT, secs: 8 },
          linger: 3,
        };
      }
      if (scene.him.health < 40 && distance(him.origin, leader.origin) > 160) {
        return {
          id: "retreat",
          kind: "retreat",
          score: 98,
          doing: "falling back",
          reason: "I'm in bad shape",
          line: "retreat",
          fill: {},
          errand: { kind: "go", at: leader.origin, flags: F_HUSH, secs: 6 },
        };
      }
    }
    const hurt = players.find((p) =>
      p.health < 35 && after.some((m) => distance(m.origin, p.origin) < 600)
    );
    if (hurt !== undefined && ready("guard")) {
      return {
        id: `guard:${hurt.token}`,
        kind: "guard",
        score: 95,
        doing: `staying on ${who(hurt)}`,
        reason: players.length === 1 ?
          "you're nearly down" :
          `${hurt.name} is nearly down`,
        line: "guard",
        fill: { who: who(hurt) },
        errand: { kind: "follow", player: hurt.token, secs: 10 },
      };
    }
    if (scene.him.health >= 90 && ready("flank")) {
      for (const m of after) {
        if (!RANGED.test(m.cls) || distance(m.origin, leader.origin) > 900) {
          continue;
        }
        const at = this.body.flank(m, leader);
        if (at === null) continue;
        return {
          id: `flank:${m.id}`,
          kind: "flank",
          score: 80,
          doing: "going round the side",
          reason: "it's busy with you",
          line: "flank",
          fill: {},
          errand: { kind: "go", at, flags: F_HUSH, secs: 8 },
          then: { kind: "attack", target: m.id, secs: 10 },
        };
      }
    }
    if (ready("focus")) {
      const mine = 1 << scene.facts.players.indexOf(leader);
      const m = after.find((m) => {
        if (!m.seen || (m.seenBy & mine) === 0) return false;
        const a = Math.atan2(
          m.origin[1] - leader.origin[1],
          m.origin[0] - leader.origin[0],
        ) * 180 / Math.PI;
        return Math.abs(((a - leader.yaw) % 360 + 540) % 360 - 180) < 12 &&
          distance(m.origin, him.origin) < 600;
      });
      if (m !== undefined) {
        return {
          id: `focus:${m.id}`,
          kind: "focus",
          score: 70,
          doing: "shooting what you're shooting",
          reason: "two guns drop it faster",
          line: "focus",
          fill: {},
          errand: { kind: "attack", target: m.id, secs: 8 },
        };
      }
    }
    return null;
  }
}

function heals(o: Option): boolean {
  return o.kind === "health" || o.id === "give:health";
}

function cooldown(kind: ActionKind): number {
  return kind === "flank" ? 20000 : kind === "focus" ? 8000 : 12000;
}

/** The ammo the held weapon is nearly out of */
function lowAmmo(p: PlayerFacts): "shells" | "nails" | "rockets" | null {
  const w = p.weapon;
  if ((w & (IT_SHOTGUN | IT_SUPER_SHOTGUN)) !== 0 && p.shells < 20) {
    return "shells";
  }
  if ((w & (IT_NAILGUN | IT_SUPER_NAILGUN)) !== 0 && p.nails < 40) {
    return "nails";
  }
  if (
    (w & (IT_GRENADE_LAUNCHER | IT_ROCKET_LAUNCHER)) !== 0 && p.rockets < 20
  ) {
    return "rockets";
  }
  return null;
}

/** What is so now, in the words the model is given */
export function describe(
  offers: readonly Option[],
  scene: Scene,
  quiet: string | null = null,
  doing = "staying with your squad",
): ProactiveRequest {
  const { facts, him } = scene;
  const squad = facts.players.filter((p) => p.alive).map((p) => {
    const health = p.health < 35 ?
      "badly hurt" :
      p.health < 65 ?
      "hurt" :
      "fine";
    const ammo = lowAmmo(p);
    return `${p.name} (${health}${ammo === null ? "" : `, low on ${ammo}`})`;
  });
  const seen = new Map<string, number>();
  for (const m of facts.monsters) {
    if (!m.seen) continue;
    const name = companionName(m.cls);
    seen.set(name, (seen.get(name) ?? 0) + 1);
  }
  return {
    state: [
      `SELF: health ${him.health}${
        him.carrying === null ? "" : `, carrying ${him.carrying}`
      }`,
      `SQUAD: ${squad.join("; ")}`,
      `THREATS: ${
        seen.size === 0 ?
          "none in sight" :
          [...seen].map(([name, n]) => `${n} ${name}`).join(", ")
      }`,
      `OBJECTIVE: ${facts.kills} of ${facts.total} monsters killed`,
      `DOING: ${doing}`,
    ],
    quiet,
    offers: offers.map((o) => ({
      id: o.id,
      kind: o.kind,
      text: `${o.doing} (${o.reason})`,
    })),
  };
}
