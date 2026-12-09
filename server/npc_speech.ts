// Origin: Icaro
/**
 * What the companion says, whoever words it: the tactics module's templates,
 * the model's lines and QuakeC's barks all pass one arbiter, so he has one
 * budget and cannot talk over himself. No engine imports: the clock and the
 * dice are the caller's.
 */

/** "danger" is a warning a player needs now; "status" is everything else */
export type SpeechClass = "danger" | "status";

export interface SpeechOptions {
  /** Least time between any two lines; a danger call does not wait it */
  minGapMs: number;
  /** Lines of any source in a minute */
  perMinute: number;
  /**
   * Least time between two unasked lines. A danger call waits only for the
   * last danger call.
   */
  proactiveGapMs: number;
  /** Unasked lines in a minute, one of which is kept for a danger call */
  proactivePerMinute: number;
  /** How long "quiet" holds */
  muteMs: number;
  /** Share a cooldown varies by, up and down */
  jitter: number;
  random: () => number;
}

export function defaultSpeechOptions(): SpeechOptions {
  return {
    minGapMs: 2500,
    perMinute: 8,
    proactiveGapMs: 6000,
    proactivePerMinute: 4,
    muteMs: 5 * 60000,
    jitter: 0.2,
    random: Math.random,
  };
}

export interface Offer {
  /** One line waits per key: a newer offer takes its place */
  key: string;
  cls: SpeechClass;
  /** The highest of those waiting is said */
  priority: number;
  /** A function is called only when it is said, so a wording is not used up */
  text: string | (() => string);
  /** Not said by this long after the offer, it is dropped */
  ttlMs: number;
  /** Waits out no gap: "Behind you!", and what he says as he acts */
  cutsIn?: boolean;
  /** What he is setting about: it takes nothing from the warnings' budget */
  announces?: boolean;
  onSaid?: () => void;
}

/** An offer as it was said */
export interface Said {
  key: string;
  cls: SpeechClass;
  text: string;
}

interface Waiting {
  offer: Offer;
  until: number;
}

export class SpeechArbiter {
  readonly opts: SpeechOptions;
  /** npc_chatter: 0 danger calls only, 1 status and suggestions too */
  chatter = 1;
  private times: number[] = [];
  private proactive: number[] = [];
  /** Those of them that were status lines */
  private status: number[] = [];
  private lastAt = -Infinity;
  private nextStatusAt = -Infinity;
  private nextDangerAt = -Infinity;
  private mutedUntil = -Infinity;
  private readonly waiting = new Map<string, Waiting>();
  private readonly cooling = new Map<string, number>();

  constructor(opts: Partial<SpeechOptions> = {}) {
    this.opts = { ...defaultSpeechOptions(), ...opts };
  }

  muted(now: number): boolean {
    return now < this.mutedUntil;
  }

  mute(now: number): void {
    this.mutedUntil = now + this.opts.muteMs;
    for (const [key, w] of this.waiting) {
      if (w.offer.cls !== "danger") this.waiting.delete(key);
    }
  }

  unmute(): void {
    this.mutedUntil = -Infinity;
  }

  /** Whether a line of this class may be said at all now */
  allows(cls: SpeechClass, now: number): boolean {
    return cls === "danger" || (this.chatter > 0 && !this.muted(now));
  }

  /** Start a cooldown of about `ms` */
  cool(key: string, ms: number, now: number): void {
    this.cooling.set(key, now + this.jittered(ms));
  }

  coolingDown(key: string, now: number): boolean {
    return (this.cooling.get(key) ?? -Infinity) > now;
  }

  /**
   * Whether an answer to a player may be said now. Answers are outside the
   * budget for unasked lines and are not muted: they were asked for.
   */
  replyGate(now: number): "ok" | "wait" | "capped" {
    this.prune(now);
    if (this.times.length >= this.opts.perMinute) return "capped";
    return now - this.lastAt < this.opts.minGapMs ? "wait" : "ok";
  }

  /** When the per-minute cap next frees a line */
  capFreeAt(): number {
    return this.times.length > 0 ? this.times[0] + 60000 : -Infinity;
  }

  replied(now: number): void {
    this.lastAt = now;
    this.times.push(now);
  }

  offer(offer: Offer, now: number): boolean {
    if (!this.allows(offer.cls, now)) return false;
    this.waiting.set(offer.key, { offer, until: now + offer.ttlMs });
    return true;
  }

  /** Forget one waiting line */
  drop(key: string): void {
    this.waiting.delete(key);
  }

  /** Forget every waiting line, as at a map change */
  clear(): void {
    this.waiting.clear();
    this.cooling.clear();
  }

  /** The one waiting line to say now, or null */
  step(now: number): Said | null {
    this.prune(now);
    let best: Offer | null = null;
    // nothing else is said while a warning waits to be
    const warning = [...this.waiting.values()].some((w) =>
      w.offer.cls === "danger" && now <= w.until
    );
    for (const [key, w] of this.waiting) {
      if (now > w.until || !this.allows(w.offer.cls, now)) {
        this.waiting.delete(key);
      } else if (
        (best === null || w.offer.priority > best.priority) &&
        (w.offer.cls === "danger" || !warning) && this.open(w.offer, now)
      ) {
        best = w.offer;
      }
    }
    if (best === null) return null;
    this.waiting.delete(best.key);
    this.replied(now);
    // still held to the status share, which is short of the whole
    if (best.announces !== true) this.proactive.push(now);
    if (best.cls === "status") this.status.push(now);
    this.nextStatusAt = now + this.jittered(this.opts.proactiveGapMs);
    if (best.cls === "danger") this.nextDangerAt = this.nextStatusAt;
    best.onSaid?.();
    const text = typeof best.text === "string" ? best.text : best.text();
    return { key: best.key, cls: best.cls, text };
  }

  /** Whether the gaps and budgets let an unasked line of `cls` out now */
  private open(offer: Offer, now: number): boolean {
    const danger = offer.cls === "danger";
    const free = offer.cutsIn === true;
    const from = danger ? this.nextDangerAt : this.nextStatusAt;
    return (free || now >= from) &&
      this.proactive.length < this.opts.proactivePerMinute &&
      (danger || this.status.length < this.opts.proactivePerMinute - 1) &&
      this.times.length < this.opts.perMinute &&
      (danger || free || now - this.lastAt >= this.opts.minGapMs);
  }

  private jittered(ms: number): number {
    return ms * (1 + (this.opts.random() * 2 - 1) * this.opts.jitter);
  }

  private prune(now: number): void {
    while (this.times.length > 0 && now - this.times[0] >= 60000) {
      this.times.shift();
    }
    while (this.proactive.length > 0 && now - this.proactive[0] >= 60000) {
      this.proactive.shift();
    }
    while (this.status.length > 0 && now - this.status[0] >= 60000) {
      this.status.shift();
    }
  }
}

/**
 * Grix's lines, three or more ways each. {who} is "Kim, " with more than one
 * player and empty with one; {m} is a monster; {dir} is where it is from that
 * player; the rest are named by their key.
 */
export const LINES = {
  monster: ["{m} {dir}!", "Got a {m} {dir}.", "{m}, {dir}. Eyes up."],
  bigMonster: [
    "{m} {dir}! Careful.",
    "{m}, {dir}. Don't let it close.",
    "Big one, {dir}. {m}!",
  ],
  behind: [
    "{who}behind you!",
    "{who}watch your back!",
    "{who}{m} on your six!",
  ],
  hurt: [
    "{who}you're hurt. Find health.",
    "{who}you're low. Back off.",
    "{who}you're bleeding. Patch up.",
  ],
  critical: [
    "{who}you're nearly done! Fall back!",
    "{who}one more hit drops you. Get back!",
    "{who}back off, now! You're dying.",
  ],
  ammo: [
    "{who}you're low on {ammo}.",
    "{who}running short of {ammo}.",
    "{who}watch your {ammo}. Nearly out.",
  ],
  clear: ["Clear.", "That's all of them.", "We're clear."],
  secret: ["Secret!", "Ha. A hidden one.", "Nice. That's a secret."],
  key: [
    "{key} in hand.",
    "Got the {key}. Good.",
    "That's the {key}. Find its door.",
  ],
  exit: ["There's the exit.", "Exit's right there.", "I see the way out."],
  exitLeft: [
    "Exit's here. {n} still alive.",
    "There's the exit. {n} still breathing.",
    "I see the way out. {n} still about.",
  ],
  kill: ["Got one!", "That's one less.", "Next!"],
  selfHurt: ["I'm hurt!", "Took a bad one.", "They got me good."],
  back: ["I'm back.", "On my feet again.", "Miss me?"],
  // what he is setting out to do (server/npc_initiative.ts)
  goHealth: [
    "Grabbing health for {who}.",
    "Hang on, fetching {who} a health pack.",
    "There's health near. I'll get it for {who}.",
  ],
  goKey: [
    "I'll fetch {what}.",
    "Going for {what}. Hold on.",
    "Spotted {what}. Mine to carry.",
  ],
  goAmmo: [
    "I'll get {who} some {what}.",
    "Fetching {what} for {who}.",
    "Spare {what} over there. For {who}.",
  ],
  give: [
    "Here, {who}: {what}.",
    "Coming to {who} with the {what}.",
    "Got {who} the {what}.",
  ],
  goDoor: [
    "Checking that door {dir}.",
    "Let me see behind the door {dir}.",
    "Door {dir}. Taking a look.",
  ],
  goArm: [
    "I'm having that double barrel.",
    "Taking the double barrel.",
    "Two barrels beats one. Grabbing it.",
  ],
  goPress: [
    "Hitting that switch.",
    "Let's see what this switch does.",
    "Switch over here. Pressing it.",
  ],
  goLead: [
    "This way to the exit.",
    "Follow me, I'll take point to the exit.",
    "Exit's this way. Stay on me.",
  ],
  goScout: [
    "Scouting {dir}. Hold up.",
    "I'll look {dir}. Back shortly.",
    "Going to peek {dir}.",
  ],
  stay: ["With you.", "On your six.", "Right here."],
  cover: ["Taking cover!", "Getting behind something!", "Ducking out!"],
  retreat: ["Falling back!", "Back to you, I'm hit.", "Pulling out!"],
  guard: [
    "Staying on {who}.",
    "I've got {who}. Stay close.",
    "Covering {who}.",
  ],
  flank: ["Going round the side.", "Flanking it.", "I'll take its side."],
  focus: ["On your target.", "Same one. Firing.", "With you on that one."],
  doorClear: [
    "Nothing behind that door.",
    "Door's clear.",
    "Quiet back there.",
  ],
  scoutClear: ["Clear that way.", "Nothing there.", "All clear over there."],
} as const satisfies Record<string, readonly string[]>;

export type LineKind = keyof typeof LINES;

/** The words for a kind of line, never the same form twice running */
export class Phrases {
  private readonly last = new Map<LineKind, number>();

  constructor(private readonly random: () => number) {}

  say(kind: LineKind, fill: Readonly<Record<string, string>> = {}): string {
    const forms = LINES[kind];
    const before = this.last.get(kind);
    let i = Math.floor(this.random() * forms.length) % forms.length;
    if (i === before) i = (i + 1) % forms.length;
    this.last.set(kind, i);
    const line = forms[i].replace(/\{(\w+)\}/g, (_, k) => fill[k] ?? "");
    return line.charAt(0).toUpperCase() + line.slice(1);
  }
}

/** "Quiet", "shut up": from any player, to him by name or not */
const QUIET_WORDS =
  /\b(shut ?up|shush|hush|zip it|stop talking|no talking|(be|keep|stay) quiet|silence)\b/gi;

/** "Quiet" on its own: "it is quiet down here" asks nothing */
const QUIET_ALONE =
  /^\W*((hey|ok|okay|please|grix)\W+)*quiet(\W+(please|grix|now))*\W*$/i;

/** "Talk to me" lifts it */
const TALK = /\b(talk to (me|us)|you can talk|speak up|talk again)\b/i;

export function quietAsked(text: string): boolean {
  return (QUIET_ALONE.test(text) || text.search(QUIET_WORDS) >= 0) &&
    !/\b(don'?t|do not|why)\b/i.test(text);
}

/** The line without them: "stop talking" and "stay quiet" do not halt him */
export function withoutQuiet(text: string): string {
  return text.replace(QUIET_WORDS, " ");
}

export function talkAsked(text: string): boolean {
  return TALK.test(text) && !/\b(don'?t|do not|stop)\b/i.test(text);
}
