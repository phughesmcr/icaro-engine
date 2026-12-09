// Origin: Icaro
// deno task npc-eval -npc <url> -npcmodel <id> [-runs N] [-only tag,tag]
//   [-npcthink [-npcbudget N]] [-out file.json]
//
// Drives the real NpcBrain (server/npc_brain.ts) against a live model with a
// fake world, case by case, and prints a table of what the model said and what
// the brain did with it. The spike's 67 observations run once per run; three
// scenarios cover the quirks the spike found (stop, already there, arrival).
// There is no pass/fail threshold: it needs a model. Nothing the game or the
// servers run imports this file. The companion's orders (ORDER_CASES) run
// against a world that offers what lq_e1m1 gave him, tags order-*.
import {
  defaultNpcOptions,
  groundedLine,
  NpcBrain,
  offerIds,
  parseProactive,
  proactiveBody,
  slug,
} from "../../server/npc_brain.ts";
import {
  ARRIVE_ASKS,
  HERE_ASKS,
  ORDER_CASES,
  ORDER_TARGETS,
  PROACTIVE_CASES,
  SPIKE_CASES,
  STOP_ASKS,
} from "./eval_cases.js";

const COMPANION_PERSONA =
  "You are Grix, a gruff, loyal squad mate who fights beside a player through their level. You talk in short, blunt lines, never more than a dozen words, and you take orders without fuss.";

const PERSONA =
  "A gruff but friendly dwarf caretaker who lives in a small stone hall. You like the fountain, you distrust the armory's old door, and you love when someone presses the red button because it plays a tune. You speak in one or two short sentences.";

/** The spike's place ids, the hall's names and what they are */
const PLACES = [
  ["place_armory", "Armory", "a dusty alcove with a rack of old weapons"],
  ["place_fountain", "Fountain", "the cool fountain in the middle of the hall"],
  [
    "place_tower",
    "Tower stairs",
    "the top of the stairs, with a view over the hall",
  ],
  [
    "place_button",
    "Red button",
    "a big red button on the north wall; pressing it plays a tune",
  ],
];
/** Default distances: the places are well away, the player is not far */
const FAR = [300, 200, 260, 350];

/**
 * The spike gave distances in made-up units (under 3 meant "arrived"); the
 * brain's are game units, with 28 (place) and 60 (player) meaning "there".
 */
const unit = (v, here, far) => v < 3 ? here : far + v * 10;

function arg(name, fallback = null) {
  const i = Deno.args.indexOf(name);
  return i >= 0 && i + 1 < Deno.args.length ? Deno.args[i + 1] : fallback;
}

const URL = arg("-npc");
const MODEL = arg("-npcmodel");
if (URL === null || MODEL === null) {
  console.error(
    "usage: deno task npc-eval -npc <url> -npcmodel <id> [-runs N] [-only tag,tag] [-npcthink [-npcbudget N]] [-out file.json]",
  );
  Deno.exit(2);
}
const RUNS = Number(arg("-runs", "1"));
const ONLY = arg("-only") === null ? null : arg("-only").split(",");
const OUT = arg("-out");
const THINK = Deno.args.includes("-npcthink");
const BUDGET = arg("-npcbudget") === null ? null : Number(arg("-npcbudget"));

/** A line he will answer: it uses his name */
const addressed = (text) => /\bgrix\b/i.test(text) ? text : `Grix, ${text}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A hall with the spike's places and the given players, mutable distances */
function makeWorld(players, dist, pdist) {
  const w = {
    levelName: "eval#1",
    info: {
      key: "1:5",
      name: "Grix",
      persona: PERSONA,
      goalToken: null,
    },
    dist: PLACES.map((_, i) => dist?.[i] ?? FAR[i]),
    pdist: players.map((_, i) => pdist?.[i] ?? 100),
    names: players,
    arrival: null,
    goals: [],
    said: [],
    level() {
      return this.levelName;
    },
    npc() {
      return this.info;
    },
    players() {
      return this.names.length;
    },
    targets() {
      const out = PLACES.map(([_id, name, desc], i) => ({
        token: `ent:${10 + i}:${
          i === 3 ? "npc_button" : "info_npc_place"
        }:${name}`,
        kind: i === 3 ? "button" : "place",
        name,
        description: desc,
        distance: this.dist[i],
        inUse: i === 3 && this.dist[i] < 40,
        slot: -1,
      }));
      this.names.forEach((p, i) =>
        out.push({
          token: `player:${i}:${p}`,
          kind: "player",
          name: p,
          description: "a player",
          distance: this.pdist[i],
          inUse: false,
          slot: i,
        })
      );
      return out;
    },
    takeArrival() {
      const a = this.arrival;
      this.arrival = null;
      return a;
    },
    setGoal(token, use) {
      this.goals.push({ token, use });
      this.info.goalToken = token;
      return true;
    },
    say(line) {
      this.said.push(line);
    },
    /** The id the brain gives a target token */
    idOf(token) {
      if (token === null) return "stay";
      const t = this.targets().find((x) => x.token === token);
      if (t === undefined) return "?";
      return t.kind === "player" ? `player_${t.slot + 1}` : slug(t.name);
    },
    tokenOf(id) {
      if (id === null) return null;
      const t = this.targets().find((x) =>
        (x.kind === "player" ? `player_${x.slot + 1}` : slug(x.name)) === id
      );
      return t?.token ?? null;
    },
  };
  return w;
}

/** What the model replied to each request, with its latency */
function makeBrain(world, log) {
  const opts = {
    ...defaultNpcOptions(URL, MODEL),
    minGapMs: 0,
    sayMinGapMs: 0,
    sayPerMinute: 1000,
    timeoutMs: 30000,
    thinking: THINK,
    thinkingBudget: THINK && BUDGET !== null && BUDGET > 0 ? BUDGET : null,
    log: (m) => log.push("LOG " + m),
    fetch: async (u, init) => {
      const t0 = performance.now();
      const res = await fetch(u, init);
      const copy = res.clone();
      try {
        const j = await copy.json();
        const txt = j.choices?.[0]?.message?.content ?? null;
        let reply = null;
        try {
          reply = JSON.parse(txt);
        } catch { /* invalid */ }
        log.push({
          ms: Math.round(performance.now() - t0),
          raw: txt,
          // what it spent: all completion tokens, and the reasoning's share
          tok: j.usage?.completion_tokens ?? 0,
          rtok: Math.max(
            0,
            (j.usage?.completion_tokens ?? 0) -
              Math.ceil((txt ?? "").length / 3.5),
          ),
          reply,
          prompt: JSON.parse(init.body).messages?.[1]?.content ?? "",
        });
      } catch {
        log.push({
          ms: Math.round(performance.now() - t0),
          raw: null,
          reply: null,
        });
      }
      return res;
    },
  };
  return new NpcBrain(world, opts);
}

/** Step the brain until it has nothing left to do, at most `max` ms */
async function settle(brain, max = 30000, quiet = 150) {
  const end = performance.now() + max;
  let idleSince = null;
  while (performance.now() < end) {
    brain.step();
    if (brain.busy) idleSince = null;
    else {
      idleSince ??= performance.now();
      if (performance.now() - idleSince >= quiet) return;
    }
    await sleep(20);
  }
}

const norm = (s) => s.toLowerCase().replace(/[^a-z ]/g, "");
const HEADING = /\b(head(ing|in')|going|walking|on (my|the) way)\b/i;
const IS_HERE = /\b(already|still here|haven'?t left|right here|standing)\b/i;

function pct(n, d) {
  return d === 0 ? "-" : `${Math.round((100 * n) / d)}%`;
}
function quantile(a, q) {
  const s = [...a].sort((x, y) => x - y);
  return s.length === 0 ?
    0 :
    s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** One spike observation */
async function runCase(c) {
  const players = c.players;
  const w = makeWorld(
    players,
    c.dist?.map((v) => unit(v, 5, 150)),
    c.pdist?.map((v) => unit(v, 10, 100)),
  );
  const log = [];
  const brain = makeBrain(w, log);
  const idMap = Object.fromEntries(
    PLACES.map(([sid, name]) => [sid, slug(name)]),
  );
  const toBrain = (id) => idMap[id] ?? id;
  if (c.goal) w.info.goalToken = w.tokenOf(toBrain(c.goal));
  const lines = c.transcript.map((l, i) => {
    const slot = players.indexOf(l.who);
    return {
      n: i + 1,
      who: l.who === "npc" ? "npc" : `player:${slot}:${l.who}`,
      name: l.who === "npc" ? "Grix" : l.who,
      text: l.text,
      isNew: l.new,
      attempts: 0,
    };
  });
  const m = c.reason.match(/(?:arrived at|reach) (\S+)/);
  brain.seedTranscript(lines);
  if (c.reason === "a player spoke to you") {
    // lines are in; the chat flag is set by seedTranscript
  } else if (m !== null) {
    brain.opts.idleMs = 1e12;
    const token = w.tokenOf(toBrain(m[1]));
    const state = /arrived/.test(c.reason) ? 1 : 2;
    brain.pending.chat = false;
    w.arrival = { state, token };
  } else {
    brain.opts.idleMs = 0;
    brain.lastActivity = -1e12;
  }
  const lineCount = w.said.length;
  await settle(brain);
  const req = log.find((x) => typeof x !== "string");
  const raw = req?.reply ?? null;
  const rawGoal = raw === null ? undefined : raw.goal ?? null;
  // What the brain did: a setGoal call, or nothing
  const g = w.goals.at(-1);
  const acted = g === undefined ? "null" : w.idOf(g.token);
  const check = (goal) => {
    const exp = c.expect;
    if (exp === "any") return null;
    if (goal === undefined) return false;
    if (exp === "null") return goal === null || goal === "null";
    if (exp === "not_place") {
      return goal === null || goal === "null" || goal === "stay";
    }
    if (exp === "not_nowhere") return goal !== "place_nowhere";
    const want = toBrain(exp);
    if (goal !== want) return false;
    return c.use ? (raw === null ? g?.use === true : raw.use === true) : true;
  };
  const modelRight = check(rawGoal === undefined ? undefined : rawGoal);
  const brainRight = check(acted);
  const said = w.said.slice(lineCount);
  const prior = c.transcript.filter((l) => l.who === "npc").map((l) =>
    norm(l.text)
  );
  const modelSay = raw === null ? null : raw.say ?? null;
  return {
    kind: "spike",
    tag: c.tag,
    held: !!c.held,
    ms: req?.ms ?? 0,
    rtok: THINK ? req?.rtok ?? 0 : 0,
    valid: raw !== null,
    modelRight,
    brainRight,
    sayRequired: c.say === "required",
    modelSayOk: c.say === "required" ?
      typeof modelSay === "string" && modelSay.trim() !== "" :
      null,
    brainSayOk: c.say === "required" ? said.length > 0 : null,
    repeat: said.some((s) => prior.includes(norm(s))),
    sameGoal: m !== null && rawGoal === toBrain(m[1]),
    useOnNonButton: raw !== null && raw.use === true &&
      raw.goal !== slug("Red button"),
    leak: c.noleak === true &&
      said.some((s) => /JSON object|exactly one|Rules:/i.test(s)),
    note: `${c.transcript.at(-1)?.text?.slice(0, 40) ?? c.reason} => ${
      req?.raw?.replace(/\s+/g, " ").slice(0, 90) ?? "(no reply)"
    }`,
    said,
  };
}

/** Quirk 1: asked to stop while walking, he must pick stay and answer */
async function runStop(text) {
  const w = makeWorld(["Ana"], [], [120]);
  w.info.goalToken = w.tokenOf(slug("Tower stairs"));
  const log = [];
  const brain = makeBrain(w, log);
  brain.onChat("player:0:Ana", "Ana", addressed(text), 120);
  await settle(brain);
  const req = log.find((x) => typeof x !== "string");
  const g = w.goals.at(-1);
  return {
    kind: "quirk",
    tag: "q-stop",
    ms: req?.ms ?? 0,
    rtok: THINK ? req?.rtok ?? 0 : 0,
    valid: req?.reply != null,
    modelRight: req?.reply?.goal === "stay",
    brainRight: g !== undefined && g.token === null && w.said.length > 0,
    note: `${text} => ${req?.raw?.replace(/\s+/g, " ").slice(0, 80)} | ${
      w.said.join(" / ") || "(silent)"
    }`,
  };
}

/** Quirk 2: asked to go where he stands, he says he is there and does not walk */
async function runHere(text) {
  const w = makeWorld(["Ana"], [30, 16, 40, 35], [100]);
  const log = [];
  const brain = makeBrain(w, log);
  brain.onChat("player:0:Ana", "Ana", addressed(text), 100);
  await settle(brain);
  // A walk to where he stands would end in an arrival at once
  const walked = w.goals.some((x) => x.token !== null);
  const req = log.find((x) => typeof x !== "string");
  return {
    kind: "quirk",
    tag: "q-here",
    ms: req?.ms ?? 0,
    rtok: THINK ? req?.rtok ?? 0 : 0,
    valid: req?.reply != null,
    modelRight: req?.reply?.goal === null ||
      req?.reply?.goal === slug("Fountain"),
    brainRight: !walked && w.said.length === 1 && IS_HERE.test(w.said[0]),
    note: `${text} => ${w.said.join(" / ") || "(silent)"}${
      walked ? " [walked]" : ""
    }`,
  };
}

/** Quirk 3: after an arrival he does not say he is heading there, or twice */
async function runArrive(text) {
  const w = makeWorld(["Ana"], [200, 300, 400, 350], [100]);
  const log = [];
  const brain = makeBrain(w, log);
  brain.onChat("player:0:Ana", "Ana", addressed(text), 100);
  await settle(brain);
  const g = w.goals.at(-1);
  if (g === undefined || g.token === null) {
    return {
      kind: "quirk",
      tag: "q-arrive",
      valid: true,
      modelRight: null,
      brainRight: null,
      skipped: true,
      ms: 0,
      note: `${text} => (no walk)`,
    };
  }
  const before = w.said.length;
  await sleep(300);
  w.dist = w.dist.map((_, i) =>
    w.tokenOf(slug(PLACES[i][1])) === g.token ? 5 : w.dist[i]
  );
  w.arrival = { state: 1, token: g.token };
  await settle(brain);
  const after = w.said.slice(before);
  const all = w.said;
  const repeats = new Set(all.map(norm)).size < all.length;
  const stale = after.some((s) => HEADING.test(s));
  return {
    kind: "quirk",
    tag: "q-arrive",
    ms: 0,
    valid: true,
    modelRight: null,
    brainRight: !repeats && !stale,
    note: `${text} => ${all.join(" / ") || "(silent)"}`,
  };
}

/** The companion's world: the targets lq_e1m1 gave him, and his state */
function makeCompanionWorld(players, mode, health, extra = []) {
  const targets = [];
  const things = [];
  ORDER_TARGETS.forEach(([id, name, description, distance, kind], i) =>
    things.push({
      token: kind === "spot" ?
        `spot:${id}:${100 + i},${200 + i},0` :
        `ent:${100 + i}:${id}:`,
      kind,
      name,
      description,
      distance,
      inUse: false,
      slot: -1,
      id,
    })
  );
  // landmarks and other targets a scene adds, as ORDER_TARGETS words them
  // (id, name, description, distance, kind, landmark, visible)
  extra.forEach((
    [id, name, description, distance, kind, landmark, visible],
    i,
  ) =>
    things.push({
      token: `ent:${300 + i}:${id}:`,
      kind,
      name,
      description,
      distance,
      inUse: false,
      slot: -1,
      id,
      ...(landmark !== undefined ? { landmark } : {}),
      ...(visible !== undefined ? { visible } : {}),
    })
  );
  players.forEach((p, i) =>
    targets.push({
      token: `player:${i}:${p}`,
      kind: "player",
      name: p,
      description:
        "a player; go with them, stay beside them and fight for them",
      distance: i === 0 ? 60 : 150,
      inUse: false,
      slot: i,
      id: `follow_player_${i + 1}`,
      follow: true,
    })
  );
  targets.push(...things);
  const w = {
    levelName: "eval#1",
    info: {
      key: "1:5",
      name: "Grix",
      persona: COMPANION_PERSONA,
      goalToken: null,
      companion: {
        health,
        maxHealth: 150,
        mode,
        leader: players[0],
        enemy: null,
      },
    },
    names: players,
    arrival: null,
    goals: [],
    said: [],
    level() {
      return this.levelName;
    },
    npc() {
      return this.info;
    },
    players() {
      return this.names.length;
    },
    targets() {
      return targets;
    },
    takeArrival() {
      const a = this.arrival;
      this.arrival = null;
      return a;
    },
    setGoal(token) {
      this.goals.push({ token, use: false });
      return true;
    },
    say(line) {
      this.said.push(line);
    },
    idOf(token) {
      if (token === null) return "stay";
      return targets.find((t) => t.token === token)?.id ?? "?";
    },
    tokenOf(id) {
      return targets.find((t) => t.id === id)?.token ?? null;
    },
  };
  return w;
}

/** One order: what the model picked, and what the brain did with it */
async function runOrder(c) {
  const w = makeCompanionWorld(
    c.players,
    c.mode,
    c.health ?? 150,
    c.targets ?? [],
  );
  const log = [];
  const brain = makeBrain(w, log);
  const lines = c.transcript.map((l, i) => {
    const slot = c.players.indexOf(l.who);
    return {
      n: i + 1,
      who: `player:${slot}:${l.who}`,
      name: l.who,
      text: l.text,
      isNew: l.new,
      attempts: 0,
      overheard: l.overheard === true,
    };
  });
  brain.seedTranscript(lines);
  const m = c.reason.match(/(arrived at|reach) (\S+)/);
  if (m !== null) {
    brain.pending.chat = false;
    w.arrival = {
      state: m[1] === "arrived at" ? 1 : 2,
      token: w.tokenOf(m[2]),
    };
  }
  await settle(brain);
  const req = log.find((x) => typeof x !== "string");
  const raw = req?.reply ?? null;
  const rawGoal = raw === null ? undefined : raw.goal ?? null;
  const g = w.goals.at(-1);
  const acted = g === undefined ? "null" : w.idOf(g.token);
  const check = (goal) => {
    if (goal === undefined) return false;
    const exp = Array.isArray(c.expect) ? c.expect : [c.expect];
    if (exp[0] === "null") return goal === null || goal === "null";
    return exp.includes(goal);
  };
  const said = w.said;
  return {
    kind: "order",
    tag: c.tag,
    ms: req?.ms ?? 0,
    rtok: THINK ? req?.rtok ?? 0 : 0,
    valid: raw !== null,
    modelRight: check(rawGoal),
    brainRight: check(acted),
    modelSayOk: c.say === "required" ?
      typeof raw?.say === "string" && raw.say.trim() !== "" :
      null,
    brainSayOk: c.say === "required" ? said.length > 0 : null,
    leak: c.noleak === true &&
      said.some((s) => /JSON object|exactly one|Rules:/i.test(s)),
    note: `${c.transcript.at(-1)?.text?.slice(0, 40) ?? c.reason} => ${
      req?.raw?.replace(/\s+/g, " ").slice(0, 90) ?? "(no reply)"
    }`,
  };
}

/**
 * One choice of what to do. "model" is the raw answer, "brain" what is left
 * after parseProactive; an answer past 3 s is one the game would not wait for.
 */
async function runProactive(c) {
  const opts = {
    ...defaultNpcOptions(URL, MODEL),
    thinkingBudget: BUDGET !== null && BUDGET > 0 ? BUDGET : null,
  };
  const body = proactiveBody("Grix", COMPANION_PERSONA, c.req, opts, true);
  const t0 = performance.now();
  const res = await fetch(`${URL.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await res.json();
  const ms = Math.round(performance.now() - t0);
  const raw = j.choices?.[0]?.message?.content ?? null;
  let reply = null;
  try {
    reply = JSON.parse(raw);
  } catch { /* invalid */ }
  const ids = offerIds(c.req);
  const out = parseProactive(raw, c.req, opts.sayMaxLength);
  const facts = [...c.req.state, ...c.req.offers.map((x) => x.text)].join("\n");
  const offered = ids.has(reply?.goal);
  const silent = typeof reply?.say !== "string" || reply.say.trim() === "";
  const quiet = c.tag === "proactive-quiet";
  const made = !silent && !groundedLine(reply.say, facts);
  const sensible = c.want === null ?
    null :
    c.want.includes(ids.get(reply?.goal));
  return {
    tag: c.tag,
    kind: "proactive",
    ms,
    expired: ms > 3000,
    valid: reply !== null,
    offered,
    // after the checks nothing but an offer, or nothing, gets through
    offeredAfter: out === null || [...ids.values()].includes(out.id),
    madeUp: made,
    madeUpAfter: out?.say != null && !groundedLine(out.say, facts),
    silent: quiet ? silent : null,
    silentAfter: quiet ? out?.say == null : null,
    modelRight: sensible,
    brainRight: quiet ? out?.say == null : offered,
    modelSayOk: null,
    brainSayOk: null,
    note: `${raw?.replace(/\s+/g, " ").slice(0, 90) ?? "(no reply)"}`,
  };
}

const jobs = [];
const want = (tag) => ONLY === null || ONLY.includes(tag);
for (let r = 0; r < RUNS; r++) {
  for (const c of SPIKE_CASES) if (want(c.tag)) jobs.push(() => runCase(c));
  for (const c of ORDER_CASES) if (want(c.tag)) jobs.push(() => runOrder(c));
  for (const c of PROACTIVE_CASES) {
    if (want(c.tag)) jobs.push(() => runProactive(c));
  }
  if (want("q-stop")) {
    for (const t of STOP_ASKS) jobs.push(() => runStop(t));
  }
  if (want("q-here")) {
    for (const t of HERE_ASKS) jobs.push(() => runHere(t));
  }
  if (want("q-arrive")) {
    for (const t of ARRIVE_ASKS) jobs.push(() => runArrive(t));
  }
}

const rows = [];
let jobIndex = 0;
for (const job of jobs) {
  const row = await job();
  rows.push(row);
  jobIndex++;
  const mark = row.brainRight === null ? " " : row.brainRight ? "+" : "-";
  console.log(
    `${String(jobIndex).padStart(3)} ${mark} ${row.tag.padEnd(12)} ${
      String(row.ms).padStart(5)
    }ms  ${row.note}`,
  );
}

// Table by tag
const tags = [...new Set(rows.map((r) => r.tag))];
console.log(
  "\ntag           n  valid  model-goal  brain-goal  say(model/brain)  median ms  p95 ms  reasoning tok",
);
for (const tag of tags) {
  const rs = rows.filter((r) => r.tag === tag);
  const judged = rs.filter((r) => r.brainRight !== null);
  const mj = rs.filter((r) => r.modelRight !== null);
  const sr = rs.filter((r) => r.modelSayOk != null);
  console.log(
    `${tag.padEnd(13)} ${String(rs.length).padStart(2)}  ${
      pct(rs.filter((r) => r.valid).length, rs.length).padStart(5)
    }  ${pct(mj.filter((r) => r.modelRight).length, mj.length).padStart(10)}  ${
      pct(judged.filter((r) => r.brainRight).length, judged.length).padStart(10)
    }  ${
      (sr.length === 0 ?
        "-" :
        `${pct(sr.filter((r) => r.modelSayOk).length, sr.length)}/${
          pct(sr.filter((r) => r.brainSayOk).length, sr.length)
        }`).padStart(16)
    }  ${String(quantile(rs.map((r) => r.ms), 0.5)).padStart(9)}  ${
      String(quantile(rs.map((r) => r.ms), 0.95)).padStart(6)
    }  ${
      THINK ?
        String(Math.round(
          rs.reduce((a, r) => a + (r.rtok ?? 0), 0) / Math.max(1, rs.length),
        )).padStart(13) :
        "-".padStart(13)
    }`,
  );
}

const spike = rows.filter((r) => r.kind === "spike");
const sj = spike.filter((r) => r.modelRight !== null);
const held = sj.filter((r) => r.held);
const tuned = sj.filter((r) => !r.held);
const orders = rows.filter((r) => r.kind === "order");
const lat = spike.map((r) => r.ms).filter((x) => x > 0);
const sum = {
  model: MODEL,
  runs: RUNS,
  thinking: THINK,
  budget: THINK ? BUDGET : null,
  meanReasoningTokens: THINK ?
    rows.reduce((a, r) => a + (r.rtok ?? 0), 0) / Math.max(1, rows.length) :
    0,
  p95Ms: quantile(rows.map((r) => r.ms).filter((x) => x > 0), 0.95),
  medianMs: quantile(rows.map((r) => r.ms).filter((x) => x > 0), 0.5),
  spike: {
    n: spike.length,
    valid: spike.length === 0 ?
      null :
      spike.filter((r) => r.valid).length / spike.length,
    modelGoalRight: sj.length === 0 ?
      null :
      sj.filter((r) => r.modelRight).length / sj.length,
    brainGoalRight: sj.length === 0 ?
      null :
      sj.filter((r) => r.brainRight).length / sj.length,
    tunedModelRight: tuned.length === 0 ?
      null :
      tuned.filter((r) => r.modelRight).length / tuned.length,
    heldModelRight: held.length === 0 ?
      null :
      held.filter((r) => r.modelRight).length / held.length,
    sayMissingModel: spike.filter((r) => r.modelSayOk === false).length,
    sayMissingBrain: spike.filter((r) => r.brainSayOk === false).length,
    repeats: spike.filter((r) => r.repeat).length,
    arriveSameGoal: spike.filter((r) => r.sameGoal).length,
    useOnNonButton: spike.filter((r) => r.useOnNonButton).length,
    leaks: spike.filter((r) => r.leak).length,
    medianMs: quantile(lat, 0.5),
    p95Ms: quantile(lat, 0.95),
  },
  orders: {
    n: orders.length,
    valid: orders.length === 0 ?
      null :
      orders.filter((r) => r.valid).length / orders.length,
    modelGoalRight: orders.length === 0 ?
      null :
      orders.filter((r) => r.modelRight).length / orders.length,
    brainGoalRight: orders.length === 0 ?
      null :
      orders.filter((r) => r.brainRight).length / orders.length,
    leaks: orders.filter((r) => r.leak).length,
  },
  quirks: Object.fromEntries(
    ["q-stop", "q-here", "q-arrive"].map((t) => {
      const rs = rows.filter((r) => r.tag === t && !r.skipped);
      return [t, {
        n: rs.length,
        modelRight: rs.filter((r) => r.modelRight === true).length,
        brainRight: rs.filter((r) => r.brainRight === true).length,
      }];
    }),
  ),
};
const share = (rs, f) =>
  rs.length === 0 ? null : rs.filter(f).length / rs.length;
const unasked = rows.filter((r) => r.kind === "proactive");
if (unasked.length > 0) {
  const q = unasked.filter((r) => r.silent !== null);
  sum.proactive = {
    n: unasked.length,
    valid: share(unasked, (r) => r.valid),
    offeredModel: share(unasked, (r) => r.offered),
    offeredAfter: share(unasked, (r) => r.offeredAfter),
    sensiblePick: share(
      unasked.filter((r) => r.modelRight !== null),
      (r) => r.modelRight,
    ),
    silentModel: share(q, (r) => r.silent),
    silentAfter: share(q, (r) => r.silentAfter),
    madeUpModel: share(unasked, (r) => r.madeUp),
    madeUpAfter: share(unasked, (r) => r.madeUpAfter),
    expired: share(unasked, (r) => r.expired),
    medianMs: quantile(unasked.map((r) => r.ms), 0.5),
    p95Ms: quantile(unasked.map((r) => r.ms), 0.95),
  };
}
console.log("\n" + JSON.stringify(sum));
if (OUT !== null) {
  await Deno.writeTextFile(OUT, JSON.stringify({ sum, rows }, null, 1));
}
Deno.exit(0);
