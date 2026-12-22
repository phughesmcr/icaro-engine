// Origin: Icaro
//
// What agent-mcp's tools answer (agent_mcp.ts): each tool's structured output,
// named by a versioned schema, and the pages of cmd's and log's output. Every
// result is text first, and the structured output has the text's facts and no
// others, because some clients show their model only one of the two. Web-only:
// no C counterpart.
//
// A schema's name ends in its version: a change a client could notice in a
// field's name, type or meaning takes the next number.
//
// This module imports no engine: the server's process runs none.

import * as z from "zod";
import type { AgentEnding, AgentReport } from "../agent/types.ts";
import type { SessionPaused, SessionRecord } from "./session_child.ts";

/** The most characters of cmd's or log's output that one result holds */
export const PAGE_CHARS = 8000;

// SCHEMAS

// What every session tool's result ends with
const STAMP = {
  tic: z.number().int().describe("Tics since start"),
  hash: z.string().optional().describe(
    "The game state's hash; left out with no local server",
  ),
  record: z.array(z.union([
    z.strictObject({
      tic: z.number().int(),
      impulse: z.array(z.number()),
      refused: z.boolean(),
    }),
    z.strictObject({
      tic: z.number().int(),
      load: z.string(),
      refused: z.literal(true),
    }),
  ])).optional().describe(
    "Benchmark only: the impulses sent and loads tried since the last call that acts",
  ),
  written: z.literal(true).optional().describe(
    "Dev only: a dev_write has changed the game since its start",
  ),
};

const MENU_UI = z.strictObject({
  focus: z.enum(["game", "menu", "console", "chat"]),
  menu: z.strictObject({
    name: z.string(),
    cursor: z.number().int().describe("Index into items, or -1"),
    items: z.array(
      z.strictObject({ label: z.string(), value: z.string().nullable() }),
    ),
  }).nullable(),
});

const ENDINGS = [
  "arrived",
  "facing",
  "fired",
  "killed",
  "already_pressed",
  "already_moving",
  "blocked",
  "no_path",
  "not_fired",
  "needs_trigger",
  "remapped_movement",
  "gone",
  "out_of_sight",
  "out_of_ammo",
  "out_of_reach",
  "took_damage",
  "new_enemy",
  "died",
  "level_changed",
  "level_done",
  "load_failed",
  "timeout",
] as const satisfies readonly AgentEnding[];

const OBSERVATION = "icaro.observation/1";

/** The whole observation: the resource OBSERVATION_URI has it as JSON Schema */
export const OBSERVATION_SCHEMA = z.strictObject({
  schema: z.literal(OBSERVATION),
  outcome: z.strictObject({
    call: z.string(),
    target: z.string(),
    ended: z.enum(ENDINGS),
    reason: z.string(),
    tics: z.number().int(),
  }).optional().describe("How goto, use, turn_to, attack or start ended"),
  state: z.enum(["game", "loading", "disconnected", "demo"]),
  status: z.strictObject({
    map: z.string(),
    time: z.number().describe("Seconds"),
    intermission: z.boolean(),
    dead: z.boolean(),
    hp: z.number(),
    armor: z.number().optional().describe(
      "This and the fields to powerups: in a game that has them",
    ),
    armor_type: z.string().nullable().optional(),
    weapon: z.string().optional(),
    ammo: z.number().optional().describe("The held weapon's"),
    shells: z.number().optional(),
    nails: z.number().optional(),
    rockets: z.number().optional(),
    cells: z.number().optional(),
    keys: z.array(z.string()).optional(),
    powerups: z.array(z.string()).optional(),
    kills: z.number(),
    total_kills: z.number(),
    secrets: z.number(),
    total_secrets: z.number(),
    pos: z.array(z.number()).length(3).nullable(),
    yaw: z.number().describe("Absolute, degrees"),
    pitch: z.number().describe("+ looks down"),
    ground: z.boolean(),
    water: z.boolean(),
    noclip: z.boolean(),
  }).nullable().describe("null with no game"),
  ui: MENU_UI,
  map: z.strictObject({
    size: z.number(),
    cell: z.number(),
    yaw: z.number(),
    x: z.number(),
    y: z.number(),
    z: z.number(),
    rows: z.array(z.string()),
  }).nullable().describe("The ASCII map, when asked for"),
  entities: z.array(z.strictObject({
    id: z.number().int(),
    kind: z.string().nullable(),
    dist: z.number(),
    yaw: z.number().describe("The turn that faces it: step's yaw"),
    pitch: z.number().optional().describe("Left out under 5 degrees"),
    hidden: z.boolean().describe("Behind a wall"),
    hp: z.number().optional().describe("With truth"),
  })),
  more: z.number().int().describe("Entities farther off, not listed"),
  missed: z.number().int().describe("Events from the cursor, now gone"),
  events: z.array(z.string()),
  next: z.number().int().describe("The event cursor: observe's since"),
  exact: z.looseObject({}).optional().describe(
    "Dev's step with format json: the text's object",
  ),
  paused: z.strictObject({
    tics: z.number().int().describe("Tics the call ran"),
    limit: z.number().describe("The call's time limit, in seconds"),
    resume: z.strictObject({
      tool: z.string(),
      arguments: z.record(z.string(), z.unknown()),
    }).describe("The call that goes on from here"),
  }).optional().describe(
    "A call that ran out of time (step, goto, use, attack): it is parked where it stopped, and the observation is there",
  ),
  dropped: z.string().optional().describe(
    "The paused call that this call dropped by running first (step, goto, use or attack)",
  ),
  ...STAMP,
});

export const OBSERVATION_URI = "icaro://schema/observation/1";

const output = (schema: string, shape: z.ZodRawShape = {}) =>
  z.strictObject({ schema: z.literal(schema), ...shape });

// The tools that answer an observation name it, and list only what a client
// needs to go on: the whole schema on each would fill the tool list
const observation = z.looseObject({
  schema: z.literal(OBSERVATION),
  next: OBSERVATION_SCHEMA.shape.next,
  tic: STAMP.tic,
  hash: STAMP.hash,
}).describe("The full schema is the resource " + OBSERVATION_URI);

const exec = output("icaro.exec/1", {
  ended: z.enum(["returned", "error", "tics", "time", "memory", "crashed"])
    .describe(
      "returned: the code ran to its end; error: it threw or returned too much; tics, time: it reached max_tics or max_ms; memory, crashed: its process ended",
    ),
  value: z.unknown().optional().describe("What the code returned"),
  error: z.string().optional(),
  logs: z.array(z.string()).describe("console lines"),
  logs_dropped: z.number().int().optional(),
  calls: z.array(z.strictObject({
    op: z.string(),
    args: z.string().describe("JSON, cut at 200 characters"),
    tic: z.number().int().describe("Tics since start, after the call"),
    hash: z.string().describe("The state hash after the call"),
    error: z.string().optional(),
  })).describe("The first 200 calls"),
  calls_total: z.number().int(),
  replayable: z.boolean().describe(
    "false when the list is cut (over 200 calls) or an argument is: the calls don't repeat the run",
  ),
  tics: z.number().int().describe("Tics the calls ran"),
  ms: z.number().int(),
  seed: z.number().int().describe("Math.random's"),
  max_tics: z.number().int(),
  max_ms: z.number().int(),
  ...STAMP,
});

const ui = output("icaro.ui/1", { ui: MENU_UI, ...STAMP });
const value = output("icaro.value/1", {
  value: z.unknown().describe("What the function returned"),
  ...STAMP,
});

/** Each tool's outputSchema */
export const OUTPUTS: Record<string, z.ZodObject> = {
  guide: output("icaro.guide/1", { topic: z.string(), text: z.string() }),
  open: output("icaro.session/1", {
    session: z.string(),
    content: z.string(),
    map: z.string().describe("Its start map"),
    then: z.string().optional().describe("The map after it"),
    log: z.number().int().optional().describe("Dev only: the log's cursor"),
  }),
  close: output("icaro.closed/1", { session: z.string() }),
  start: observation,
  step: observation,
  goto: observation,
  use: observation,
  turn_to: observation,
  attack: observation,
  observe: observation,
  cmd: output("icaro.console/1", {
    output: z.string(),
    from: z.number().int().describe("Where this page starts, in characters"),
    total: z.number().int().describe("The whole output's length"),
    next: z.number().int().nullable().describe(
      "cmd's from for the next page; null on the last",
    ),
    ...STAMP,
  }),
  key: ui,
  menu: ui,
  exec,
  screenshot: output("icaro.screenshot/1", {
    path: z.string().optional().describe(
      "Where file was written, in the checkout; left out when none was asked for",
    ),
    width: z.number(),
    height: z.number(),
    luminance: z.number(),
    ...STAMP,
  }),
  log: output("icaro.log/1", {
    next: z.number().int().describe("log's since for the next page"),
    more: z.number().int().describe("Entries after this page"),
    entries: z.array(z.strictObject({
      seq: z.number().int(),
      kind: z.string(),
      text: z.string(),
    })),
    ...STAMP,
  }),
  dev_read: value,
  dev_write: value,
};

// RESULTS

/**
 * A tool's text, and its structured output without the schema's name, and an
 * image beside the text (a base64 PNG)
 */
export type Answer = {
  text: string;
  data: Record<string, unknown>;
  image?: string;
};

/** An op's answer, as the child sends it (session_child.ts SessionResult) */
export type OpResult = {
  text: string;
  data?: AgentReport;
  tic: number;
  hash: string;
  record?: SessionRecord[];
  written?: boolean;
  paused?: SessionPaused;
  dropped?: string;
  image?: string; // screenshot's PNG, base64
};

/** Structured output, with its schema's name first */
export function result_data(
  tool: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const { schema } = OUTPUTS[tool].shape as { schema: z.ZodLiteral<string> };
  return { schema: schema.value, ...data };
}

// A cut at end, or one before when end would split a character that takes two
// code units (a UTF-16 surrogate pair)
function whole_cut(text: string, end: number): number {
  const last = text.charCodeAt(end - 1);
  return end < text.length && last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}

/**
 * A page of cmd's output from a character on, ending at a line's end. Only the
 * output is capped: the note on the rest and the footer come after it.
 */
export function cmd_page(all: string, from: number): Answer {
  if (from !== 0 && from >= all.length) {
    throw new Error(
      "cmd: from " + from + " is past the output's end (" + all.length +
        " characters)",
    );
  }
  let end = Math.min(all.length, from + PAGE_CHARS);
  if (end < all.length) {
    const line = all.lastIndexOf("\n", end - 1) + 1;
    end = line > from ? line : whole_cut(all, end);
  }
  const page = all.slice(from, end);
  const next = end < all.length ? end : null;
  const note = next === null ?
    "" :
    (page.endsWith("\n") ? "" : "\n") + "(characters " + from + " to " + end +
    " of " + all.length + "; the rest: cmd {from: " + end + "})";
  return {
    text: page + note,
    data: { output: page, from, total: all.length, next },
  };
}

type LogEntry = { seq: number; kind: string; text: string };

// A page of a log op's reply, {next, entries}: whole entries, the first one
// cut if it alone is over the cap
function log_page(text: string): Answer {
  const all = JSON.parse(text) as { next: number; entries: LogEntry[] };
  const entries: LogEntry[] = [];
  let size = 0;
  for (const entry of all.entries) {
    const length = JSON.stringify(entry).length + 1;
    if (size + length > PAGE_CHARS) {
      if (entries.length === 0) {
        entries.push({
          ...entry,
          text: entry.text.slice(0, whole_cut(entry.text, PAGE_CHARS / 2)) +
            " (cut from " + entry.text.length + " characters)",
        });
      }
      break;
    }
    entries.push(entry);
    size += length;
  }
  const more = all.entries.length - entries.length;
  const next = more > 0 ? entries[entries.length - 1].seq + 1 : all.next;
  const data = { next, more, entries };
  return { text: JSON.stringify(data), data };
}

// What to do next, by how a run ended (the error says the rest)
const EXEC_NEXT: Record<string, string> = {
  tics: "the game is where it stopped: call exec again, or raise max_tics",
  time:
    "the game is where it stopped: call exec again, raise max_ms, or do less per call",
  memory: "the game is where it stopped: keep less in variables",
  crashed: "the game is where it stopped: observe, then try again",
};

/**
 * exec's answer from its op's JSON (mcp/exec.ts ExecResult): the first line
 * says how it ended and what it returned, then the console, the calls, and
 * the limits and the seed, which repeat the run with the footer's hash.
 */
export function exec_answer(json: string): Answer {
  const r = JSON.parse(json) as Record<string, unknown> & {
    ended: string;
    value?: unknown;
    error?: string;
    logs: string[];
    logs_dropped?: number;
    calls: {
      op: string;
      args: string;
      tic: number;
      hash: string;
      error?: string;
    }[];
    calls_total: number;
    replayable: boolean;
    tics: number;
    ms: number;
    seed: number;
    max_tics: number;
    max_ms: number;
  };
  const lines: string[] = [];
  if (r.ended === "returned") {
    lines.push(
      r.value === undefined ?
        "exec returned (no value: return what you want to see)" :
        "exec returned " + JSON.stringify(r.value),
    );
  } else {
    lines.push(
      "exec " + r.ended + ": " + (r.error ?? "") +
        (r.ended in EXEC_NEXT ? " (" + EXEC_NEXT[r.ended] + ")" : ""),
    );
  }
  if (r.logs.length > 0) {
    lines.push(
      "console:",
      ...r.logs,
      ...(r.logs_dropped !== undefined ?
        ["(" + r.logs_dropped + " more lines dropped)"] :
        []),
    );
  }
  lines.push(
    "calls " + r.calls_total +
      (r.calls_total > r.calls.length ?
        " (first " + r.calls.length + " listed)" :
        "") +
      ":",
    ...r.calls.map((c, i) =>
      (i + 1) + " " + c.op + " " + c.args +
      (c.error !== undefined ?
        " error: " + c.error :
        " tic=" + c.tic + " hash=" + c.hash)
    ),
    "tics=" + r.tics + "/" + r.max_tics + " ms=" + r.ms + "/" + r.max_ms +
      " seed=" + r.seed,
    ...(r.replayable === false ?
      ["replayable: false (the list is cut, so its calls don't repeat the run)"] :
      []),
  );
  return { text: lines.join("\n"), data: r };
}

/**
 * The hints in the agent API's own text (text.ts, macros.ts) name window.icaro
 * calls: here they name the tools
 */
export function mcp_hints(text: string): string {
  return text.replaceAll('icaro.new_game("lq_e1m1", 1)', "the start tool")
    .replaceAll("icaro.cmd", "the cmd tool");
}

/** A tool's answer from its op's result, before the footer; cmd's is cmd_page */
export function op_answer(
  tool: string,
  args: Record<string, unknown>,
  r: OpResult,
): Answer {
  switch (tool) {
    case "log":
      return log_page(r.text);
    case "dev_read":
    case "dev_write":
      return { text: r.text, data: { value: JSON.parse(r.text) } };
    case "screenshot":
      return {
        text: r.text,
        data: JSON.parse(r.text),
        ...(r.image !== undefined ? { image: r.image } : {}),
      };
    case "exec":
      return exec_answer(r.text);
  }
  const data: Record<string, unknown> = { ...r.data };
  // a paused step's text is the plain observation, whatever format it asked
  if (args.format === "json" && r.paused === undefined) {
    data.exact = JSON.parse(r.text);
  }
  // The hints stand on an observation's state and ui lines, which data has as
  // fields. The rest is the game's text, the same in both.
  const text = r.text.replace(/^(?:state=|ui=console).*$/gm, mcp_hints);
  return { text, data };
}
