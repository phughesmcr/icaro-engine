// apps/headless/agent_mcp.ts: the MCP server, through the official SDK's
// stdio entry (tests/support/agent_mcp_client.ts), with a session child
// process per session (so --allow-run=deno). Checks both protocol eras, the
// tool schemas, that each session's calls run one at a time, that a seeded
// game replayed from an action log ends in the same state (Agent_StateHash),
// in one session and in two at once, and that a dead child is reported. The
// last tests read engine state, on this process's engine (local_open).

import {
  assert,
  assertExists,
  assertJson,
} from "../../../tests/support/assert.ts";
import { fileURLToPath } from "node:url";
import { sysFloatTime, sysRandom } from "../../../src/platform/sys.ts";
import {
  local_engine,
  local_open,
  mcp_client,
  mcp_connect,
  mcp_session,
  MODERN_META,
  MODERN_VERSION,
  type RpcMessage,
  type ToolArguments,
  type ToolResult,
} from "../../../tests/support/agent_mcp_client.ts";
import {
  agent_mcp_grant_check,
  AGENT_MCP_GRANTS,
  agent_mcp_open_child,
  AGENT_MCP_PROFILE_ARGS,
  agent_mcp_scrub,
  AGENT_MCP_TASKS,
  type AgentMcpOpener,
  type AgentMcpSession,
} from "../agent_mcp.ts";
import type { ExecResult } from "../mcp/exec.ts";
import { dev_backend, play_backend, play_spawn } from "../mcp/sessions.ts";
import {
  OBSERVATION_SCHEMA,
  OBSERVATION_URI,
  PAGE_CHARS,
} from "../mcp/results.ts";
import { agentMapText } from "../agent/ascii_map.ts";
import { agentEdictCount } from "../agent/server_link.ts";
import type { AgentEnding, AgentUIFacts } from "../agent/types.ts";
import { GD_DATA_DIR, GD_MAPS } from "../../../src/platform/deno/game_data.ts";

const ROOT = new URL("../../../", import.meta.url);

/** The parts of an initialize result the tests read */
interface InitResult {
  protocolVersion: string;
  capabilities: { tools?: unknown; extensions?: Record<string, unknown> };
  serverInfo: { name: string };
  instructions?: string;
}

/** The parts of a server/discover result the tests read */
interface DiscoverResult {
  supportedVersions: string[];
  instructions: string;
}

/** The parts of an argument's JSON schema the tests read */
interface ArgumentSchema {
  type?: string;
  description?: string;
  minItems?: number;
  maxItems?: number;
  maximum?: number;
}

/** The parts of a listed tool the tests read */
interface Tool {
  name: string;
  description?: string;
  inputSchema: {
    type: string;
    properties: Record<string, ArgumentSchema>;
    required?: string[];
    additionalProperties?: boolean;
  };
  outputSchema: { properties: { schema: { const: string } } };
  annotations: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

interface ToolList {
  tools: Tool[];
}

interface ResourceList {
  resources: { uri: string }[];
}

interface ResourceRead {
  contents: { text: string; mimeType?: string }[];
}

interface SkillList {
  skills: { uri: string; resources: { uri: string }[] }[];
}

/** The parts of deno.json the tests read */
interface DenoConfig {
  tasks: Record<string, { command: string }>;
}

/** Where a session is after a call: part of every engine call's output */
interface Stamp {
  tic: number;
  hash: string;
}

/** key's and menu's structured output */
interface UiOutput {
  ui: AgentUIFacts;
}

/** guide's structured output */
interface GuideOutput {
  text: string;
}

/** cmd's structured output */
interface ConsoleOutput {
  output: string;
  next: number | null;
  total: number;
  tic: number;
}

/** exec's structured output, whose code returned a V */
type ExecOutput<V = unknown> = Omit<ExecResult, "value"> & Stamp & { value: V };

/** Makes a tool call and resolves with its text */
type Call = (name: string, args?: ToolArguments) => Promise<string>;

/** A response's result; the test fails when it has none */
function result_of<R>(r: RpcMessage<R>): R {
  assertExists(r.result, "no result: " + JSON.stringify(r));
  return r.result;
}

/** A tool result's structured output; the test fails when it has none */
function output_of<S>(r: ToolResult<S>): S & { schema?: string } {
  assertExists(
    r.structuredContent,
    "no structured output: " + JSON.stringify(r),
  );
  return r.structuredContent;
}

/** The listed tool of this name; the test fails when it isn't listed */
function tool_of(list: ToolList, name: string): Tool {
  const tool = list.tools.find((t) => t.name === name);
  assertExists(tool, "no tool " + name);
  return tool;
}

const TOOL_NAMES = [
  "guide",
  "open",
  "close",
  "start",
  "step",
  "goto",
  "use",
  "turn_to",
  "attack",
  "observe",
  "cmd",
  "key",
  "menu",
  "exec",
];

// The benchmark profile's: no macros, no cmd
const BENCH_TOOL_NAMES = [
  "guide",
  "open",
  "close",
  "start",
  "step",
  "observe",
  "key",
  "menu",
];

// The engine tests share a session (and its child process), and the last
// ones this process's engine: api.ts keeps a MessageChannel open for its
// yields, and the host runs once per process. They skip the sanitizers.
const ENGINE_TEST = { sanitizeResources: false, sanitizeOps: false };

// One connection and session for the engine tests, opened on first use
let session: Awaited<ReturnType<typeof mcp_session>> | null = null;
async function call(name: string, args: ToolArguments = {}): Promise<string> {
  if (session === null) {
    session = await mcp_session();
  }
  return await session.call(name, args);
}

async function raw(name: string, args: ToolArguments): Promise<ToolResult> {
  if (session === null) {
    session = await mcp_session();
  }
  return await session.raw(name, args);
}

function footer(text: string) {
  const m = /\ntic=([0-9]+) hash=([0-9a-f]{8})( next=[0-9]+)?$/.exec(text);
  assertExists(m, "no tic/hash footer in: " + text);
  return { tic: Number(m[1]), hash: m[2] };
}

// The text's ui line, from the structured output's ui
function ui_line({ focus, menu }: AgentUIFacts): string {
  if (focus === "console") {
    return "ui=console (escape closes; or use the cmd tool)";
  }
  if (focus !== "menu") return "ui=" + focus;
  assertExists(menu, "the menu has the keys, and there is none");
  const items = menu.items.map(({ label, value }, i) =>
    (i === menu.cursor ? ">" : "") + label +
    (value !== null ? ": " + value : "")
  );
  return "ui=menu:" + menu.name + " items=[" + items.join("|") +
    "] (keys: up/down/enter/escape)";
}

// How a macro's text words the endings that aren't their name with spaces
const ENDED_AS: Partial<Record<AgentEnding, RegExp>> = {
  facing: /^yaw -?\d+ pitch -?\d+$/,
  not_fired: /^didn't fire/,
  needs_trigger: /^doesn't open by touch/,
};

const signed = (n: number) => (n >= 0 ? "+" : "") + n;

// An observation's text, written again from the structured output that came
// with it: neither has a fact the other doesn't. Returns both.
function same_facts(
  name: string,
  { content, structuredContent, isError }: ToolResult,
) {
  const { text } = content[0];
  assert(isError !== true, name + ": " + text);
  const o = OBSERVATION_SCHEMA.parse(structuredContent);
  const st = o.status;
  assertExists(st, name + " has no status: " + text);
  assertExists(st.powerups, name + " has no powerups: " + text);
  assertExists(st.keys, name + " has no keys: " + text);
  assertExists(st.pos, name + " has no pos: " + text);
  const lines: string[] = [];
  if (o.outcome !== undefined) {
    const { call, target, ended, reason, tics } = o.outcome;
    const first = text.split("\n", 1)[0];
    assert(call === name && first.startsWith(call + " " + target), first);
    assert(first.includes(": " + reason), first);
    assert(name === "turn_to" || first.endsWith(" (" + tics + " tics)"), first);
    assert(
      (ENDED_AS[ended] ?? new RegExp("^" + ended.replaceAll("_", " ")))
        .test(reason),
      "ended " + ended + ": " + reason,
    );
    lines.push(first);
  }
  const up = st.powerups.length > 0 ? " powerups=" + st.powerups.join("+") : "";
  lines.push(
    st.map + " t=" + st.time.toFixed(1) +
      (st.intermission ? " INTERMISSION" : st.dead ? " DEAD" : "") +
      " hp=" + st.hp + " armor=" + st.armor +
      (st.armor_type !== null ? "(" + st.armor_type + ")" : "") +
      " weapon=" + st.weapon + " ammo=" + st.ammo + " [sh" + st.shells +
      " nl" + st.nails + " rk" + st.rockets + " ce" + st.cells + "] keys=" +
      (st.keys.join("+") || "-") + up + " kills=" + st.kills + "/" +
      st.total_kills + " secrets=" + st.secrets + "/" + st.total_secrets +
      " pos=" + st.pos.join() + " yaw=" + st.yaw + " pitch=" + st.pitch +
      (st.ground ? " ground" : " air") + (st.water ? " water" : "") +
      (st.noclip ? " noclip" : ""),
  );
  if (o.ui.focus !== "game") lines.push(ui_line(o.ui));
  if (o.map !== null) lines.push(agentMapText(o.map));
  for (const e of o.entities) {
    lines.push(
      "#" + e.id + " " + e.kind + " " + e.dist + "u yaw" + signed(e.yaw) +
        (e.pitch !== undefined ? " pitch" + signed(e.pitch) : "") +
        (e.hidden ? " hidden" : "") + (e.hp !== undefined ? " hp" + e.hp : ""),
    );
  }
  if (o.more > 0) lines.push("(+" + o.more + " farther)");
  if (o.missed > 0) lines.push("(" + o.missed + " earlier events are gone)");
  lines.push(...o.events);
  for (const r of o.record ?? []) {
    lines.push(
      "record tic=" + r.tic +
        ("load" in r ? ' load="' + r.load + '"' : " impulse=" + r.impulse) +
        (r.refused ? " refused" : ""),
    );
  }
  lines.push("tic=" + o.tic + " hash=" + o.hash + " next=" + o.next);
  assertJson(
    text.split("\n"),
    lines.join("\n").split("\n"),
    name + "'s text and structured output",
  );
  return { text, o };
}

Deno.test("agent_mcp: initialize negotiates the protocol version", async () => {
  const c = mcp_connect();
  try {
    const r = await c.request<InitResult>("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    const result = result_of(r);
    assert(
      result.protocolVersion === "2025-06-18",
      "a supported version is echoed: " + JSON.stringify(r),
    );
    assert(result.capabilities.tools !== undefined, "tools capability");
    assert(result.serverInfo.name === "icaro-engine", "server info");
    assert(
      typeof result.instructions === "string" &&
        result.instructions.includes("goto"),
      "instructions",
    );

    const old = await c.request<InitResult>("initialize", {
      protocolVersion: "2000-01-01",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    assert(
      /^2025-/.test(result_of(old).protocolVersion),
      "an unknown version gets a supported one: " + JSON.stringify(old),
    );
  } finally {
    await c.close();
  }
});

Deno.test("agent_mcp: serves 2026-07-28 clients from the same tools", async () => {
  const c = mcp_connect();
  try {
    const newer = await c.request("server/discover", {
      _meta: {
        ...MODERN_META,
        "io.modelcontextprotocol/protocolVersion": "2099-01-01",
      },
    });
    assert(
      newer.error !== undefined && newer.error.code === -32022,
      "unsupported version error: " + JSON.stringify(newer),
    );
    const data = newer.error?.data;
    assert(
      typeof data === "object" && data !== null && "supported" in data &&
        Array.isArray(data.supported) &&
        data.supported.includes(MODERN_VERSION),
      "the error lists the supported versions",
    );

    const d = await c.request<DiscoverResult>("server/discover", {
      _meta: MODERN_META,
    });
    assert(
      d.result !== undefined &&
        d.result.supportedVersions.includes(MODERN_VERSION),
      "discover: " + JSON.stringify(d),
    );
    assert(result_of(d).instructions.includes("goto"), "instructions");
    const list = await c.request<ToolList>("tools/list", {
      _meta: MODERN_META,
    });
    const names = result_of(list).tools.map((t) => t.name);
    assert(
      JSON.stringify(names) === JSON.stringify(TOOL_NAMES),
      "tools: " + names,
    );
    // Checked against the schema before any session is
    const bad = await c.request<ToolResult>("tools/call", {
      name: "step",
      arguments: { session: "s1", tics: -1 },
      _meta: MODERN_META,
    });
    assert(
      bad.result?.isError === true,
      "bad argument: " + JSON.stringify(bad),
    );
  } finally {
    await c.close();
  }
});

// A 2026-07-28 client has no handshake: each request carries its own _meta
Deno.test({
  name: "agent_mcp: a 2026-07-28 tool call runs the engine",
  ...ENGINE_TEST,
  fn: async () => {
    const c = mcp_connect();
    try {
      const opened = await c.request<ToolResult>("tools/call", {
        name: "open",
        arguments: {},
        _meta: MODERN_META,
      });
      assert(
        opened.result?.content[0].text.startsWith("session s1: "),
        "open: " + JSON.stringify(opened),
      );
      const r = await c.request<ToolResult>("tools/call", {
        name: "start",
        arguments: { session: "s1", map: GD_MAPS.level, skill: 1 },
        _meta: MODERN_META,
      });
      assert(
        r.result !== undefined && r.result.isError !== true,
        "start: " + JSON.stringify(r),
      );
      const text = result_of(r).content[0].text;
      assert(text.includes("\nlevel: " + GD_MAPS.level + " "), text);
      footer(text);
    } finally {
      await c.close();
    }
  },
});

Deno.test("agent_mcp: lists tools, ignores notifications, rejects unknown methods", async () => {
  const c = mcp_connect();
  try {
    const list = await c.request<ToolList>("tools/list", {}, "a");
    assert(list.id === "a", "string ids are echoed");
    const names = result_of(list).tools.map((t) => t.name);
    assert(
      JSON.stringify(names) === JSON.stringify(TOOL_NAMES),
      "tools: " + names,
    );
    for (const t of result_of(list).tools) {
      assert(
        t.inputSchema.type === "object" && typeof t.description === "string",
        t.name + " schema",
      );
      assert(
        t.inputSchema.additionalProperties === false,
        t.name + " takes unknown arguments",
      );
      assert(
        t.name === "open" || t.name === "guide" ||
          t.inputSchema.required?.includes("session"),
        t.name + " doesn't require a session",
      );
      assert(
        /^icaro\.\w+\/1$/.test(t.outputSchema.properties.schema.const),
        t.name + "'s output: " + JSON.stringify(t.outputSchema).slice(0, 200),
      );
    }

    const go = tool_of(result_of(list), "goto").inputSchema.properties;
    assert(
      go.pos.type === "array" && go.pos.minItems === 3 && go.pos.maxItems === 3,
      "goto pos: " + JSON.stringify(go.pos),
    );
    assert(
      tool_of(result_of(list), "observe").annotations
        .readOnlyHint === true,
      "observe is read-only",
    );
    assert(
      tool_of(result_of(list), "cmd").annotations
        .destructiveHint === true,
      "cmd's quit and map end the game",
    );

    c.notify("notifications/initialized");
    const ping = await c.request("ping", {});
    assert(JSON.stringify(ping.result) === "{}", "ping");
    const { resources } = result_of(
      await c.request<ResourceList>("resources/list", {}),
    );
    assert(resources.length === 1 && resources[0].uri === OBSERVATION_URI);
    const read = await c.request<ResourceRead>("resources/read", {
      uri: OBSERVATION_URI,
    });
    const schema: Tool["outputSchema"] = JSON.parse(
      result_of(read).contents[0].text,
    );
    assert(
      schema.properties.schema.const ===
        "icaro.observation/1",
      "the observation's schema",
    );
    const bad = await c.request("prompts/list", {});
    assert(bad.error?.code === -32601, "method not found");
    const unknown = await c.request<ToolResult>("tools/call", { name: "fly" });
    assert(
      unknown.error !== undefined || unknown.result?.isError === true,
      "unknown tool: " + JSON.stringify(unknown),
    );
    const extra = await c.request<ToolResult>("tools/call", {
      name: "cmd",
      arguments: { session: "s1", text: "echo", loud: true },
    });
    assert(extra.result?.isError === true, "an unknown argument is an error");
    assert(
      c.unmatched.length === 0,
      "replies without a request: " + JSON.stringify(c.unmatched),
    );
  } finally {
    await c.close();
  }
});

Deno.test("agent_mcp: the benchmark profile lists only its tools, with no truth or map tier", async () => {
  const c = mcp_connect({ profile: "benchmark" });
  try {
    const list = await c.request<ToolList>("tools/list", {});
    const names = result_of(list).tools.map((t) => t.name);
    assert(
      JSON.stringify(names) === JSON.stringify(BENCH_TOOL_NAMES),
      "tools: " + names,
    );
    for (const t of result_of(list).tools) {
      const props = Object.keys(t.inputSchema.properties);
      assert(
        !props.includes("truth") && !props.includes("map") ||
          t.name === "start" && !props.includes("truth"),
        t.name + " takes " + props,
      );
      assert(t.inputSchema.additionalProperties === false, t.name + " schema");
    }
    const played = await c.request<ToolResult>("tools/call", {
      name: "goto",
      arguments: { session: "s1", pos: [0, 0, 0] },
    });
    assert(
      played.error !== undefined || played.result?.isError === true,
      "goto ran: " + JSON.stringify(played),
    );

    // play lists its own, and every observing tool takes truth
    const p = mcp_connect();
    try {
      const tools = result_of(await p.request<ToolList>("tools/list", {}));
      for (
        const name of [
          "start",
          "step",
          "goto",
          "use",
          "turn_to",
          "attack",
          "observe",
        ]
      ) {
        const t = tool_of(tools, name);
        assert(
          t.inputSchema.properties.truth?.type === "boolean" &&
            /default false/.test(
              t.inputSchema.properties.truth.description ?? "",
            ),
          name + "'s truth: " + JSON.stringify(t.inputSchema.properties.truth),
        );
      }
    } finally {
      await p.close();
    }
  } finally {
    await c.close();
  }
});

// The dev tools (mcp/dev_tools.ts) are the dev profile's alone, and this
// server imports their module only for it
Deno.test("agent_mcp: only the dev profile lists the dev tools", async () => {
  const DEV_ONLY = ["screenshot", "log", "dev_read", "dev_write"];
  for (const profile of ["play", "benchmark"] as const) {
    const c = mcp_connect({ profile });
    try {
      const names = result_of(await c.request<ToolList>("tools/list", {})).tools
        .map((t) => t.name);
      assert(
        names.every((n) => DEV_ONLY.includes(n) === false),
        profile + " lists " + names,
      );
      const called = await c.request<ToolResult>("tools/call", {
        name: "dev_write",
        arguments: { session: "s1", module: "view", fn: "thaw" },
      });
      assert(
        called.error !== undefined || called.result?.isError === true,
        profile + "'s dev_write ran: " + JSON.stringify(called),
      );
    } finally {
      await c.close();
    }
  }
  const source = await Deno.readTextFile(
    new URL("apps/headless/agent_mcp.ts", ROOT),
  );
  // a static import, or an import() but the dev profile's
  const named = [
    ...source.matchAll(/^.*(?:from |import\()"\.\/mcp\/dev_tools\.ts".*$/gm),
  ].map((m) => m[0].trim());
  assert(
    named.length === 2 &&
      named.every((line) =>
        line.includes('typeof import("./mcp/dev_tools.ts")') ||
        line.includes('profile === "dev" ? await import("./mcp/dev_tools.ts")')
      ),
    "agent_mcp.ts imports the dev tools: " + named.join("\n"),
  );
});

Deno.test("agent_mcp: a benchmark result has its record's lines before the footer", async () => {
  const s = await mcp_session({ profile: "benchmark" });
  try {
    const started = footer(await s.call("start", { seed: 1 }));
    const cheat = await s.raw("step", { impulse: 9 });
    assert(
      cheat.isError === true &&
        /impulse 9 is not in the benchmark profile/.test(cheat.content[0].text),
      "impulse 9: " + JSON.stringify(cheat),
    );
    const text = await s.call("step", { impulse: 2, tics: 4 });
    const t = started.tic;
    const lines = "\nrecord tic=" + t + " impulse=9 refused\nrecord tic=" +
      (t + 1) + " impulse=2\ntic=" + (t + 4) + " hash=";
    assert(text.includes(lines), "record: " + text);
    footer(text);

    // observe reads the record, and leaves it for the next call that acts
    await s.raw("step", { impulse: 255 });
    const refused = "record tic=" + (t + 4) + " impulse=255 refused\n";
    for (const name of ["observe", "observe", "step"]) {
      const { text, o: checked } = same_facts(
        name,
        await s.raw(name, { ents: 64 }),
      );
      assert(text.includes(refused), name + ": " + text);
      assert(checked.record?.length === 1, name + "'s record");
      assert(
        checked.entities.every((e) => !e.hidden && e.hp === undefined),
        name + " shows more than is in sight",
      );
    }
    assert(!(await s.call("observe")).includes("record "), "the record stays");
  } finally {
    await s.close();
  }
});

Deno.test("agent_mcp: the grant check names each grant the profile doesn't have, or has and shouldn't", () => {
  const grants = (
    extra: string[],
  ) =>
  (d: Deno.PermissionDescriptor): { state: Deno.PermissionState } => {
    const flag = d.name + ("variable" in d ? "=" + d.variable : "") +
      ("command" in d ? "=" + d.command : "");
    const task = [
      "read",
      "env=ICARO_DATA",
      "env=HOME",
      "env=USERPROFILE",
      "run=deno",
      ...extra,
    ];
    return { state: task.includes(flag) ? "granted" : "prompt" };
  };
  for (const profile of ["play", "benchmark"] as const) {
    assert(agent_mcp_grant_check(profile, grants([])).length === 0, profile);
    const wrong = agent_mcp_grant_check(profile, grants(["net", "write"]));
    assert(
      wrong.join() === "write is granted,net is granted",
      profile + ": " + wrong,
    );
    const all = agent_mcp_grant_check(profile, () => ({ state: "granted" }));
    assert(
      all.join() ===
        "env is granted,run is granted,write is granted,net is granted,sys is granted,ffi is granted,import is granted",
      "-A: " + all,
    );
  }
});

Deno.test("agent_mcp: the server refuses to start with grants that don't match its profile", async () => {
  const entry = fileURLToPath(new URL("apps/headless/agent_mcp.ts", ROOT));
  const config = "--config=" + fileURLToPath(new URL("deno.json", ROOT));
  const PLAY =
    "--allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno";
  const cases: [flags: string, profile: string[], wanted: string][] = [
    [PLAY + " --allow-net", [], "net is granted"],
    [PLAY + " --allow-write", ["--profile=benchmark"], "write is granted"],
    [
      "--allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE",
      [],
      "run=deno is not granted",
    ],
    [PLAY, ["--profile=dev"], "write is not granted"],
    [PLAY, ["--profile=other"], "takes no arguments"],
  ];
  for (const [flags, profile, wanted] of cases) {
    const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "--quiet",
        "--no-prompt",
        config,
        ...flags.split(" "),
        entry,
        ...profile,
      ],
      cwd: fileURLToPath(ROOT),
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    const text = new TextDecoder().decode(stderr);
    assert(code === 2, flags + " " + profile + ": exit " + code + " " + text);
    assert(text.includes(wanted), flags + ": " + text);
    assert(stdout.length === 0, "wrote to stdout");
  }
});

Deno.test("agent_mcp: stdio framing, one JSON reply per line", async () => {
  const c = mcp_connect();
  try {
    // Junk lines get no reply and don't end the connection
    c.write("not json\n\n");
    // A message split mid-line, as a pipe may
    const msg = '{"jsonrpc":"2.0","id":41,"method":"ping"}\n';
    const reply = c.request("ping", {}, 42);
    c.write(msg.slice(0, 17));
    await new Promise((r) => setTimeout(r, 10));
    c.write(msg.slice(17));
    assert((await reply).result !== undefined, "ping 42");
    await new Promise((r) => setTimeout(r, 10));
    assert(
      c.unmatched.length === 1 && c.unmatched[0].id === 41 &&
        c.unmatched[0].result !== undefined,
      "split ping: " + JSON.stringify(c.unmatched),
    );
  } finally {
    await c.close();
  }
});

// The process itself, for what the in-memory streams above can't show
// The grants: the task adds running deno and nothing else, and no network
// rests on the children's flags, since --allow-run=deno could start anything
Deno.test("agent_mcp: the tasks run deno, and a session child has no network or write", async () => {
  const { tasks }: DenoConfig = JSON.parse(
    await Deno.readTextFile(new URL("deno.json", ROOT)),
  );
  // dev also writes: its sessions' temporary folders (their browser children
  // write the screenshots)
  const GRANTS: Record<string, string> = {
    play:
      "--allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno",
    benchmark:
      "--allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno",
    dev:
      "--allow-read --allow-write --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno",
  };
  // Object.entries gives its keys as strings
  const checked: Record<string, typeof AGENT_MCP_GRANTS["play"]> =
    AGENT_MCP_GRANTS;
  const profile_args: Record<string, string[]> = AGENT_MCP_PROFILE_ARGS;
  for (const [profile, name] of Object.entries(AGENT_MCP_TASKS)) {
    const task = tasks[name].command.split(" ");
    assert(task.slice(0, 2).join(" ") === "deno run", "task: " + task);
    const grants = task.filter((a) => a.startsWith("--allow-"));
    assert(
      grants.join(" ") === GRANTS[profile],
      name + "'s grants: " + grants,
    );
    // the grants the server checks for are the task's
    const flags = grants.flatMap((g) => {
      const [flag, list] = g.slice("--allow-".length).split("=");
      return list === undefined ?
        [flag] :
        list.split(",").map((v) => flag + "=" + v);
    });
    const table = checked[profile].filter(([, want]) => want).map(([d]) => {
      const scope = "variable" in d ?
        d.variable :
        "command" in d ?
        d.command :
        undefined;
      return d.name + (scope !== undefined ? "=" + scope : "");
    });
    assert(
      table.sort().join() === flags.sort().join(),
      name + ": " + table + " != " + flags,
    );
    const entry = task.indexOf("apps/headless/agent_mcp.ts");
    assert(
      task.slice(entry + 1).join(" ") ===
        profile_args[profile].join(" "),
      name + " picks another profile: " + task.slice(entry + 1),
    );
  }
  // A benchmark child has a play child's command, and the flag for it
  const bench = play_backend("headless", ROOT, "benchmark");
  const play = play_backend("headless", ROOT);
  assert(
    JSON.stringify(bench.args) ===
      JSON.stringify([...play.args, "--benchmark"]),
    "the benchmark child: " + bench.args,
  );
  const { command, args } = play_backend("headless");
  // by name, as the grant names it (a shim on PATH is not Deno.execPath())
  assert(command === "deno", "the child is deno: " + command);
  const flags = args.filter((a) => a.startsWith("-"));
  assert(
    flags.join(" ") ===
      "--no-prompt --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE --config=" +
        fileURLToPath(new URL("deno.json", ROOT)),
    "the child's flags: " + flags,
  );
  assert(
    args.at(-1) ===
      fileURLToPath(new URL("apps/headless/mcp/session_child.ts", ROOT)),
    "the child: " + args.at(-1),
  );

  // No child may run a process: exec's runs in the server, because Deno gives
  // a subprocess no less than it asks for, so a child that could run deno could
  // run `deno -A`, and a child loads maps and mods from anyone
  for (const profile of ["play", "benchmark"] as const) {
    const { args } = play_backend("headless", ROOT, profile);
    assert(
      args.some((a) => a.startsWith("--allow-run")) === false,
      profile + " child has a run grant: " + args,
    );
  }
  assert(
    dev_backend("headless", "/tmp/x", ROOT).args.some((a) =>
      a.startsWith("--allow-run")
    ) === false,
    "the dev child has a run grant",
  );

  // A child with those flags is refused the network, a write and a spawn
  const probe = stand_in("probe");
  const { stdout } = await new Deno.Command(probe.command, {
    args: probe.args,
    cwd: fileURLToPath(ROOT),
    stdout: "piped",
    stderr: "null",
  }).output();
  const tried: Record<string, string> = JSON.parse(
    new TextDecoder().decode(stdout),
  );
  for (const [what, how] of Object.entries(tried)) {
    assert(how === "NotCapable", what + ": " + how);
  }
  assert(Object.keys(tried).join() === "net,write,run", JSON.stringify(tried));
});

// The play child's command, running apps/headless/tests/fixtures/play_child_stand_in.ts
// in its place, with its flags
function stand_in(mode: string) {
  const { command, args } = play_backend("headless");
  return {
    command,
    args: [
      ...args.slice(0, -1),
      fileURLToPath(
        new URL("apps/headless/tests/fixtures/play_child_stand_in.ts", ROOT),
      ),
      mode,
    ],
  };
}

// An opener whose children are stand-ins
const stand_in_open =
  (mode: string): AgentMcpOpener => async (content, signal) =>
    (await play_spawn(stand_in(mode), content, { signal })).session;

function no_paths(text: string): void {
  for (
    const path of [fileURLToPath(ROOT), "file:", String(Deno.env.get("HOME"))]
  ) {
    assert(text.includes(path) === false, "names " + path + ": " + text);
  }
}

Deno.test("agent_mcp: a child that dies with a stack trace names no path", async () => {
  // In open: the open fails, and so does a call queued behind it
  const a = await mcp_client({ open: stand_in_open("die-in-open") });
  try {
    const [opened, queued] = await Promise.all([
      a.raw("open"),
      a.raw("observe", { session: "s1" }),
    ]);
    for (const r of [opened, queued]) {
      const text = r.content[0].text;
      assert(r.isError === true && text.includes("process ended"), text);
      no_paths(text);
    }
    // A failed open leaves no session, not a closed one
    const after = await a.raw("observe", { session: "s1" });
    assert(
      after.content[0].text.includes('no session "s1"'),
      JSON.stringify(after),
    );
  } finally {
    await a.close();
  }

  // After open: the call it dies in, and the ones after it
  const b = await mcp_client({ open: stand_in_open("die-after-open") });
  try {
    const s = await b.open();
    for (const name of ["start", "observe"]) {
      const r = await b.raw(name, { session: s });
      const text = r.content[0].text;
      assert(r.isError === true, name + ": " + text);
      assert(text.startsWith("error: session s1 has ended: "), text);
      no_paths(text);
    }
  } finally {
    await b.close();
  }
});

// close's abort kills a child still opening: else close would wait for the
// open's 600 s timeout
// The server's end kills a child still opening: else it would wait for the
// open's 600 s timeout
Deno.test("agent_mcp: the server's end kills a child that is still opening", async () => {
  const c = await mcp_client({ open: stand_in_open("silent") });
  c.raw("open"); // its reply never comes: the connection goes
  await new Promise((r) => setTimeout(r, 200));
  const t0 = performance.now();
  await c.close();
  const ms = performance.now() - t0;
  assert(ms < 5000, "the end waited " + Math.round(ms) + " ms");
});

Deno.test("agent_mcp: errors name no local path, with either separator", () => {
  const data = GD_DATA_DIR.replace(/\/$/, "");
  const home = Deno.env.get("HOME");
  const cases: [text: string, want: string][] = [
    [data + "/ad not found", "<data>/ad not found"],
    [data + " not found", "<data> not found"],
    [data + "\\ad", "<data>\\ad"],
    [fileURLToPath(ROOT) + "apps/x.ts:1", "./apps/x.ts:1"],
    [ROOT.href + "apps/x.ts:1", "./apps/x.ts:1"],
  ];
  if (home !== undefined) cases.push([home + "/other", "~/other"]);
  for (const [text, want] of cases) {
    const got = agent_mcp_scrub(text);
    assert(got === want, JSON.stringify(text) + " -> " + JSON.stringify(got));
  }
});

Deno.test("agent_mcp: a piped open, start, step and close run in order, and print nothing else on stdout", async () => {
  const { tasks }: DenoConfig = JSON.parse(
    await Deno.readTextFile(new URL("deno.json", ROOT)),
  );
  const task = tasks["agent-mcp"].command.split(" ");
  const child = new Deno.Command(Deno.execPath(), {
    args: task.slice(1),
    cwd: fileURLToPath(ROOT),
    stdin: "piped",
    stdout: "piped",
    stderr: "null",
  }).spawn();
  const messages = [
    {
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
      },
    },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/call", params: { name: "open", arguments: {} } },
    // Sent before open's reply: they wait for the session, and close runs
    // after them, in order
    {
      id: 3,
      method: "tools/call",
      params: {
        name: "start",
        arguments: { session: "s1", map: GD_MAPS.level },
      },
    },
    {
      id: 4,
      method: "tools/call",
      params: { name: "step", arguments: { session: "s1", tics: 72 } },
    },
    {
      id: 5,
      method: "tools/call",
      params: { name: "close", arguments: { session: "s1" } },
    },
    {
      id: 6,
      method: "tools/call",
      params: { name: "observe", arguments: { session: "s1" } },
    },
  ].map((m) => JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n").join("");
  const writer = child.stdin.getWriter();
  await writer.write(new TextEncoder().encode(messages));
  await writer.close();
  const { stdout } = await child.output();
  const lines = new TextDecoder().decode(stdout).trimEnd().split("\n");
  const replies = lines.map((line): RpcMessage<ToolResult> => {
    assert(line.startsWith("{"), "not a message: " + line);
    return JSON.parse(line);
  });
  assert(
    replies.map((r) => r.id).sort().join() === "1,2,3,4,5,6",
    "replies: " + lines.join("\n"),
  );
  for (const id of [2, 3, 4, 5]) {
    const r = replies.find((r) => r.id === id);
    assertExists(r, "no reply " + id);
    assert(result_of(r).isError !== true, id + ": " + JSON.stringify(r));
  }
  const reply4 = replies.find((r) => r.id === 4);
  assertExists(reply4, "no reply 4");
  const step = result_of(reply4).content[0].text;
  assert(/\ntic=[0-9]+ hash=/.test(step), step);
  const reply6 = replies.find((r) => r.id === 6);
  assertExists(reply6, "no reply 6");
  const after = result_of(reply6);
  assert(
    after.isError === true && after.content[0].text.includes("s1 is closed"),
    JSON.stringify(after),
  );
});

Deno.test({
  name: "agent_mcp: calls run one at a time, in order",
  ...ENGINE_TEST,
  fn: async () => {
    await call("start", { map: GD_MAPS.level, skill: 1 });
    await call("step", { tics: 50, ents: 0 });
    // Sent together: observe must wait for the new game. start does work
    // outside apps/headless/agent/clock.ts's own queue (the map check,
    // the disconnect).
    const [started, seen] = await Promise.all([
      call("start", { map: GD_MAPS.level, skill: 1 }),
      call("observe", { ents: 0 }),
    ]);
    assert(
      footer(seen).tic === footer(started).tic,
      "observe ran during start: " + footer(started).tic + " vs " +
        footer(seen).tic,
    );
    const [stepped, after] = await Promise.all([
      call("step", { tics: 30, ents: 0 }),
      call("observe", { ents: 0 }),
    ]);
    assert(
      footer(after).tic === footer(stepped).tic,
      "observe ran during the step",
    );
  },
});

Deno.test({
  name: "agent_mcp: bad tool arguments come back as tool errors",
  ...ENGINE_TEST,
  fn: async () => {
    const bad: [name: string, args: ToolArguments][] = [
      ["start", { map: "e1m1;quit" }],
      ["start", { seed: 1.5 }],
      ["start", { map: "nope" }],
      ["start", { skill: 4 }],
      ["cmd", {}],
      ["step", { tics: "many" }],
      ["step", { tics: 99999 }],
      ["step", { impulse: 0 }],
      ["step", { session: 7 }],
      ["step", { session: "s99" }],
      ["open", { base: "nope" }],
      ["open", { game: ["../x"] }],
      ["open", { gamedir: ["id1/../.."] }],
    ];
    for (const [name, args] of bad) {
      const r = await raw(name, args);
      assert(
        r.isError === true,
        name + " " + JSON.stringify(args) + ": " + JSON.stringify(r),
      );
    }
  },
});

Deno.test({
  name:
    "agent_mcp: start returns the load's events, and observe doesn't repeat them",
  ...ENGINE_TEST,
  fn: async () => {
    const level = "\nlevel: " + GD_MAPS.level + " ";
    // Twice: the second load's events come back too, though the first
    // start's observation had marked everything before it read
    for (let i = 0; i < 2; i++) {
      const started = await call("start", { map: GD_MAPS.level, skill: 1 });
      assert(started.includes(level), "no level event: " + started);
    }
    const seen = await call("observe", { ents: 0 });
    assert(seen.includes(level) === false, "level event repeated: " + seen);
  },
});

Deno.test({
  name: "agent_mcp: a missing map fails at once and keeps the game",
  ...ENGINE_TEST,
  fn: async () => {
    const before = footer(
      await call("start", { map: GD_MAPS.level, skill: 1 }),
    );
    const t0 = performance.now();
    const r = await raw("start", { map: "e1m9x" });
    assert(
      r.isError === true && r.content[0].text.includes("no map"),
      JSON.stringify(r),
    );
    assert(
      performance.now() - t0 < 1000,
      "took " + Math.round(performance.now() - t0) + " ms",
    );
    const after = await call("observe", { ents: 0 });
    assert(after.startsWith(GD_MAPS.level + " "), "the game ended: " + after);
    assert(footer(after).tic === before.tic, "tics ran");
  },
});

// quit must not shut the host down: the Worker, unanswered, would stop after 60
// s, and every later call would fail. Each route to it ends the game, and start
// begins a new one that the Worker still serves. Each route has a session of
// its own, so the menu or console it opens goes with it.
Deno.test({
  name: "agent_mcp: quitting ends the game and start begins a new one",
  ...ENGINE_TEST,
  fn: async () => {
    const routes: Record<string, (call: Call) => Promise<void>> = {
      cmd: async (call) => {
        await call("cmd", { text: "quit" });
      },
      // The menu's disconnect, toggleconsole and the typed line all run on
      // the next frame
      menu: async (call) => {
        await call("key", { name: "escape" });
        await call("menu", { label: "Quit" });
        await call("key", { name: "y" });
        await call("step", { tics: 1 });
      },
      console: async (call) => {
        await call("key", { name: "`" });
        await call("step", { tics: 1 });
        for (const c of "quit") await call("key", { name: c });
        await call("key", { name: "enter" });
        await call("step", { tics: 1 });
      },
    };
    const c = await mcp_client();
    try {
      for (const [route, quit] of Object.entries(routes)) {
        const s = await c.open();
        const call: Call = (name, args = {}) =>
          c.call(name, { session: s, ...args });
        await call("start", { map: GD_MAPS.level, skill: 1 });
        const t0 = performance.now();
        await quit(call);
        const ms = performance.now() - t0;
        assert(ms < 2000, route + ": took " + Math.round(ms) + " ms");

        const r = await c.raw("goto", { session: s, pos: [0, 0, 0] });
        const text = r.content[0].text;
        assert(r.isError === true, route + ": goto ran: " + text);
        assert(text.includes("the start tool"), route + ": " + text);
        const seen = await call("observe", { ents: 0 });
        assert(seen.startsWith("state=disconnected"), route + ": " + seen);

        await call("start", { map: GD_MAPS.level, skill: 1 });
        const truth = await call("observe", { ents: 1, truth: true });
        assert(truth.startsWith(GD_MAPS.level + " "), route + ": " + truth);
        await call("close");
      }
    } finally {
      await c.close();
    }
  },
});

// Moves, turns, switches weapon, fires, jumps, walks a path: player physics,
// QuakeC weapon code, goto and (with the noise) the monsters' reactions. It starts with
// buttons held from the game before, which start must release.
const ACTION_LOG: [name: string, args: ToolArguments][] = [
  ["cmd", { text: "god" }], // the goto meets grunts; stay alive for the weapon check
  ["goto", { pos: [688, 480, 80], max_tics: 200 }],
  ["step", { buttons: "forward", tics: 72 }],
  ["step", { yaw: 90, tics: 1 }],
  ["step", { buttons: "forward,moveleft", tics: 36 }],
  ["step", { impulse: 1, tics: 10 }],
  ["step", { impulse: 2, buttons: "attack", tics: 40 }],
  ["step", { yaw: -135, buttons: "forward,jump", tics: 60 }],
  ["cmd", { text: "give h 10" }],
  ["step", { buttons: "attack", tics: 72 }],
  ["step", { tics: 144 }],
  ["cmd", { text: "impulse 1" }],
  ["step", { tics: 10 }],
];

// The log's calls, from the held buttons before start; play(name, args)
// makes a call and resolves with its text, or with the texts of several
// sessions
const LOG: typeof ACTION_LOG = [
  // Leave buttons held in whatever game is running
  ["step", { buttons: "moveright,attack", hold: true, tics: 0 }],
  ["start", { map: GD_MAPS.level, skill: 1 }],
  ...ACTION_LOG,
];

async function playLog(seed: number, play: Call = call) {
  let start: string | null = null;
  let last = "";
  for (const [name, args] of LOG) {
    last = await play(name, name === "start" ? { ...args, seed } : args);
    if (name === "start") start = last;
  }
  assertExists(start, "the log has no start");
  return { start, last };
}

// The footer line of each session's text: "tic=N", and " hash=H" in a game
const ends = (texts: string[]) =>
  texts.map((t) => t.slice(t.lastIndexOf("\ntic=") + 1));

Deno.test({
  name: "agent_mcp: a seeded action log replays to the same state hash",
  ...ENGINE_TEST,
  fn: async () => {
    // The process's first game, then a restart: the strict case, since the
    // first load also fills the model and sound caches
    const run = async (seed: number) => {
      const { start, last } = await playLog(seed);
      return { start: footer(start), end: footer(last), text: last };
    };
    const a = await run(1234);
    const b = await run(1234);
    assert(
      a.start.tic === b.start.tic && a.start.hash === b.start.hash,
      "after start: " + JSON.stringify(a.start) + " vs " +
        JSON.stringify(b.start),
    );
    assert(a.end.tic === b.end.tic, "tics " + a.end.tic + " vs " + b.end.tic);
    assert(
      a.end.hash === b.end.hash,
      "replay diverged:\n" + a.text + "\n---\n" + b.text,
    );
    assert(
      a.end.tic > a.start.tic + 400,
      "the log ran " + (a.end.tic - a.start.tic) + " tics",
    );
    // The axe arrives as weapon 0 (a byte): Agent_Weapon names it
    assert(
      / weapon=axe /.test(a.text),
      "weapon after impulse 1: " + a.text.split("\n")[0],
    );

    // A different seed is a different game (monsters' first thinks are random)
    const c = await run(99);
    assert(c.start.hash !== a.start.hash, "seed 99 matches seed 1234 at start");
    assert(c.end.hash !== a.end.hash, "seed 99 matches seed 1234 at the end");

    // Two sessions at once, each a process's first game: the same hash as
    // each other after every call, and as the game above at the end
    const two = await mcp_client();
    try {
      const ids = [await two.open(), await two.open()];
      const both: Call = async (name, args) => {
        const texts = await Promise.all(
          ids.map((session) => two.call(name, { session, ...args })),
        );
        const [x, y] = ends(texts);
        assert(
          x === y,
          name + " " + JSON.stringify(args) + ": " + x + " vs " + y,
        );
        return texts[0];
      };
      const { last } = await playLog(1234, both);
      assert(
        footer(last).hash === a.end.hash,
        "two sessions diverged from one: " + footer(last).hash + " vs " +
          a.end.hash,
      );
    } finally {
      await two.close();
    }
  },
});

// Kills a child: the call in flight and the ones after it say which session
// ended, and name no local path (the child's stderr has stack traces)
Deno.test({
  name: "agent_mcp: a dead session child is reported, without local paths",
  ...ENGINE_TEST,
  fn: async () => {
    const children: AgentMcpSession[] = [];
    const c = await mcp_client({
      open: async (content, signal) => {
        const s = await agent_mcp_open_child(content, signal);
        children.push(s);
        return s;
      },
    });
    try {
      const [s1, s2] = [await c.open(), await c.open()];
      await c.call("start", { session: s1, map: GD_MAPS.level, skill: 1 });
      await c.call("start", { session: s2, map: GD_MAPS.level, skill: 1 });
      // s1's long step (seconds) doesn't hold up s2
      let stepped = false;
      const inflight = c.raw("step", { session: s1, tics: 72 * 60 })
        .finally(() => stepped = true);
      await c.call("observe", { session: s2, ents: 0 });
      assert(stepped === false, "s2 waited for s1's step");
      children[0].kill();
      const replies = [
        await inflight,
        await c.raw("observe", { session: s1 }),
        await c.raw("menu", { session: s1, label: "quit" }),
      ];
      for (const r of replies) {
        const text = r.content[0].text;
        assert(r.isError === true, "ran in a dead session: " + text);
        assert(text.includes("session " + s1 + " has ended"), text);
        for (
          const path of [
            fileURLToPath(ROOT),
            "file:",
            String(Deno.env.get("HOME")),
          ]
        ) {
          assert(text.includes(path) === false, "names " + path + ": " + text);
        }
      }
      // The other session runs on
      await c.call("step", { session: s2, tics: 1 });
      assert(
        (await c.call("close", { session: s1 })) === "session s1 is closed",
        "close a dead session",
      );
      // close is idempotent; a closed session's calls say so
      await c.call("close", { session: s1 });
      const gone = await c.raw("observe", { session: s1 });
      assert(
        gone.content[0].text.includes("s1 is closed"),
        JSON.stringify(gone),
      );

      // A child's own error names no path either: headless_init names the
      // folder it didn't find. A call queued behind the open says so too.
      const [bad, queued] = await Promise.all([
        c.raw("open", { gamedir: ["nosuchdir"] }),
        c.raw("observe", { session: "s3" }),
      ]);
      for (const r of [bad, queued]) {
        const text = r.content[0].text;
        assert(r.isError === true && text.includes("nosuchdir"), text);
        for (
          const path of [
            fileURLToPath(ROOT),
            "file:",
            String(Deno.env.get("HOME")),
          ]
        ) {
          assert(text.includes(path) === false, "names " + path + ": " + text);
        }
      }
      assert(
        queued.content[0].text.startsWith("error: session s3 did not open: "),
        queued.content[0].text,
      );
    } finally {
      await c.close();
    }
    // Closing the connection ends the other session's child
    assert(
      children.every((s) => s.ended !== null),
      "a child outlived its server",
    );
  },
});

Deno.test({
  name:
    "agent_mcp: server-only tiers are refused without a local server, and no room can be joined",
  ...ENGINE_TEST,
  fn: async () => {
    const refused = async (name: string, args: ToolArguments) => {
      const r = await raw(name, args);
      const text = r.content[0].text;
      assert(r.isError === true, name + " was not refused: " + text);
      assert(text.includes("needs a local server"), text);
    };

    await call("start", { seed: 1 });
    await call("observe", { map: 5, truth: true });

    await call("cmd", { text: "disconnect" });
    await refused("observe", { map: 21 });
    await refused("observe", { truth: true });
    await refused("step", { map: 5 });
    await call("observe");

    // No remote transports (and in the child no net permission): no public room
    await call("cmd", { text: "connect wss://rooms.example/room/1" });
    await call("step", { tics: 8 });
    const seen = await call("observe", { ents: 0 });
    assert(seen.startsWith("state=disconnected"), "joined a room: " + seen);
    await refused("observe", { map: 5 });
  },
});

// close ends a session at once, whatever is queued: the call in flight ends
// with its process and the calls behind it fail. A second close waits for the
// first.
function tic_of(text: string): number {
  const m = /\ntic=([0-9]+)/.exec(text);
  assertExists(m, "no tic in: " + text);
  return Number(m[1]);
}

// A cancelled step stops at its next tic, and the session runs on from there;
// a cancelled call still queued is dropped, and only it
Deno.test({
  name:
    "agent_mcp: a cancelled step stops between tics, and a queued one is dropped",
  ...ENGINE_TEST,
  fn: async () => {
    const c = await mcp_client();
    try {
      const s = await c.open();
      await c.call("start", { session: s, map: GD_MAPS.level, skill: 1 });
      const tic0 = tic_of(await c.call("observe", { session: s, ents: 0 }));
      const step = (tics: number, id: number) =>
        c.request<ToolResult>("tools/call", {
          name: "step",
          arguments: { session: s, tics, ents: 0 },
        }, id);

      // Running: a minute of tics, cancelled after a moment
      step(72 * 60, 9001); // no reply: the SDK sends none for a cancelled call
      const after = c.call("observe", { session: s, ents: 0 });
      await new Promise((r) => setTimeout(r, 300));
      const t0 = performance.now();
      c.notify("notifications/cancelled", { requestId: 9001, reason: "test" });
      const tic1 = tic_of(await after);
      const ms = performance.now() - t0;
      assert(ms < 1500, "the step ran on for " + Math.round(ms) + " ms");
      assert(tic1 > tic0 && tic1 < tic0 + 72 * 60, tic0 + " -> " + tic1);
      const next = await c.call("step", { session: s, tics: 1, ents: 0 });
      assert(tic_of(next) === tic1 + 1, "the session runs on: " + next);

      // Queued: dropped, while the calls on either side run
      const first = step(72, 9002);
      step(720, 9003);
      const last = c.call("observe", { session: s, ents: 0 });
      c.notify("notifications/cancelled", { requestId: 9003, reason: "test" });
      const r = await first;
      assert(result_of(r).isError !== true, JSON.stringify(r));
      assert(tic_of(result_of(r).content[0].text) === tic1 + 1 + 72, "first");
      assert(tic_of(await last) === tic1 + 1 + 72, "the queued step ran");
      assert(c.unmatched.length === 0, JSON.stringify(c.unmatched));
    } finally {
      await c.close();
    }
  },
});

// A cancelled call that doesn't stop ends its session with its process
Deno.test("agent_mcp: structured output has the text's facts, and observe changes nothing", async () => {
  const s = await mcp_session();
  const both = async (name: string, args: ToolArguments = {}) =>
    same_facts(name, await s.raw(name, args));
  try {
    const started = await both("start", { seed: 1 });
    assert(started.o.events.length > 0, "no events from a start");
    const seen = await both("step", { tics: 0, truth: true, ents: 64, map: 9 });
    assert(seen.o.events.length === 0 && seen.o.map?.size === 9, seen.text);

    // events no call that acts has returned: observe leaves them unread
    await s.raw("key", { name: "escape" });
    const ui = output_of(await s.raw<UiOutput>("key", { name: "escape" }));
    assert(ui.schema === "icaro.ui/1" && ui.ui.menu === null, "key's ui");
    const missed = await s.raw("goto", { id: 65535 });
    assert(missed.isError === true && missed.structuredContent === undefined);
    const first = await both("observe");
    assert((await both("observe")).text === first.text, "observe changed it");
    const again = await both("observe", { since: 0 });
    assert(
      JSON.stringify(again.o.events) === JSON.stringify(started.o.events),
      "since 0: " + again.text,
    );
    const past = await s.raw("observe", { since: again.o.next + 1 });
    assert(
      past.content[0].text.startsWith("error: observe: since"),
      past.content[0].text,
    );

    // the macros' outcomes
    const door = seen.o.entities.find((e) => e.kind === "button");
    assertExists(door, "no button in: " + seen.text);
    const used = await both("use", { id: door.id, max_tics: 5 });
    assertExists(used.o.outcome, "use has no outcome: " + used.text);
    assert(used.o.outcome.ended !== "facing", used.text);
    const turned = await both("turn_to", { yaw: 90 });
    assert(turned.o.outcome?.ended === "facing", turned.text);
    const { map } = (await both("observe", { map: 5 })).o;
    assertExists(map, "observe has no map");
    const { x, y, z } = map;
    const walked = await both("goto", { pos: [x, y, z] });
    assert(walked.o.outcome?.ended === "arrived", walked.text);
    const foe = seen.o.entities.find((e) => e.hp !== undefined);
    assertExists(foe, "no monster in: " + seen.text);
    const shot = await both("attack", { id: foe.id, max_tics: 5 });
    assert(shot.o.outcome?.target === "#" + foe.id, shot.text);

    // what the player holds, and what has the keys
    await s.raw("cmd", { text: "give a 150" });
    const armed = (await both("step", { impulse: 9, tics: 5 })).o.status;
    assertExists(armed, "no status after impulse 9");
    assertExists(armed.shells, "no shells in the status");
    assertExists(armed.armor, "no armor in the status");
    assert(armed.keys?.length === 2 && armed.shells > 25, "impulse 9");
    assert(armed.armor > 0 && armed.armor_type !== null, "armor");
    for (const name of ["`", "escape", "escape"]) {
      const key = await s.raw<UiOutput>("key", { name });
      const { content } = key;
      const { ui } = output_of(key);
      const line = ui_line(ui);
      assert(content[0].text.split("\n").includes(line), content[0].text);
      const seen = await both("observe", { ents: 0 });
      assertJson(seen.o.ui, ui, "the ui after " + name);
    }

    // game text and the guide's are the same in both, whatever they name
    const said = await s.raw<ConsoleOutput>("cmd", {
      text: 'echo "ui=console icaro.cmd";echo icaro.cmd',
    });
    const { output: echoed } = output_of(said);
    assert(echoed.includes("\nmsg: icaro.cmd"), "echo: " + echoed);
    await both("observe", { ents: 0, since: 0 });
    assert(said.content[0].text.startsWith(echoed), said.content[0].text);
    for (const topic of ["overview", "menus"]) {
      const { content, structuredContent } = await s.raw<GuideOutput>("guide", {
        topic,
        session: undefined,
      });
      assert(content[0].text === structuredContent?.text, "guide " + topic);
    }

    // cmd: a page at a time, without running anything
    const page = await s.raw<ConsoleOutput>("cmd", {
      text: "cvarlist;cvarlist;cmdlist",
    });
    let { output, next, total, tic } = output_of(page);
    assert(output.length <= PAGE_CHARS && next === output.length, "a page");
    while (next !== null) {
      const more = output_of(
        await s.raw<ConsoleOutput>("cmd", { from: next }),
      );
      assert(more.tic === tic, "reading a page ran a tic");
      output += more.output;
      next = more.next;
    }
    assert(output.length === total && total > PAGE_CHARS, "the pages");
    assert(output.match(/ cvars\n/g)?.length === 2, "all of both lists");
    for (const args of [{}, { text: "echo", from: 0 }, { from: total }]) {
      assert((await s.raw("cmd", args)).isError === true, "cmd takes one");
    }
  } finally {
    await s.close();
  }
});

Deno.test("agent_mcp: a cmd that fails leaves no earlier output to read", async () => {
  const s = await mcp_session({
    open: () =>
      Promise.resolve({
        ended: null,
        request: (op: string, { text }: { text?: unknown }) =>
          text === "bad" ?
            Promise.reject(new Error("cmd: it failed")) :
            Promise.resolve({ text: op + " " + text, tic: 0, hash: "" }),
        close: () => Promise.resolve(),
        kill: () => {},
        cancel: () => {},
      }),
  });
  try {
    await s.call("cmd", { text: "good" });
    assert((await s.call("cmd", { from: 0 })).startsWith("cmd good"));
    assert((await s.raw("cmd", { text: "bad" })).isError === true);
    const stale = await s.raw("cmd", { from: 0 });
    assert(
      stale.isError === true && /no output to read/.test(stale.content[0].text),
      "after a failed cmd: " + stale.content[0].text,
    );
  } finally {
    await s.close();
  }
});

// exec: text first, the same facts as fields, and calls that repeat the run
Deno.test("agent_mcp: exec's result is text first with the same facts structured, and its calls repeat the run", async () => {
  const c = await mcp_client();
  try {
    const one = await c.open();
    const two = await c.open();
    const code = `
      await start({ seed: 5 });
      let o = await step({ buttons: "forward", tics: 36 });
      for (let i = 0; i < 3; i++) o = await step({ yaw: 30, buttons: "forward", tics: 12 });
      console.log("hp", o.status.hp);
      return { hp: o.status.hp, first: o.text.split("\\n")[0] };`;
    const r = await c.raw<ExecOutput<{ hp: number; first: string }>>("exec", {
      session: one,
      code,
      seed: 9,
    });
    assert(r.isError !== true, JSON.stringify(r));
    const text = r.content[0].text;
    const o = output_of(r);
    assert(o.schema === "icaro.exec/1" && o.ended === "returned", text);
    assert(text.startsWith("exec returned " + JSON.stringify(o.value)), text);
    assert(o.logs.join() === "hp " + o.value.hp && text.includes("hp "), text);
    assert(o.calls.length === 5 && o.calls_total === 5, JSON.stringify(o));
    assert(o.seed === 9 && o.max_tics === 7200 && o.max_ms === 30000);
    assert(o.replayable === true, "five short calls repeat the run");
    assert(o.tics > 72 && text.includes("tics=" + o.tics + "/7200"), text);
    // the footer is the run's end; each call's tic and hash are listed
    assert(text.endsWith("tic=" + o.tic + " hash=" + o.hash), text);
    assert(o.calls.at(-1)?.hash === o.hash && o.calls.at(-1)?.tic === o.tic);
    for (const call of o.calls) {
      assert(text.includes("tic=" + call.tic + " hash=" + call.hash), text);
    }
    assert(r.content.length === 1, "one text part");

    // The listed calls, run as the tools in the other session, end the same
    let last: ToolResult<Stamp> | null = null;
    for (const call of o.calls) {
      last = await c.raw<Stamp>(call.op, {
        session: two,
        ...JSON.parse(call.args),
      });
      assert(last.isError !== true, JSON.stringify(last));
    }
    assert(last?.structuredContent?.hash === o.hash, "a replay by the tools");
    assert(last?.structuredContent?.tic === o.tic);

    // A throw is a result, with what it did before, not a tool error
    const thrown = await c.raw<ExecOutput>("exec", {
      session: one,
      code: `await step({ tics: 3 }); throw new Error("no way");`,
    });
    assert(thrown.isError !== true, JSON.stringify(thrown));
    assert(
      thrown.structuredContent?.ended === "error" &&
        thrown.content[0].text.startsWith("exec error: Error: no way"),
      thrown.content[0].text,
    );
    assert(thrown.structuredContent?.calls.length === 1);

    // The caps end a run, say what to do, and leave the game where it is
    const capped = await c.raw<ExecOutput>("exec", {
      session: one,
      code: "for (;;) await step({ tics: 100 })",
      max_tics: 250,
    });
    assert(capped.structuredContent?.ended === "tics", capped.content[0].text);
    assert(capped.structuredContent?.tics === 250);
    assert(
      /^exec tics: .*max_tics \(250\).*call exec again/.test(
        capped.content[0].text,
      ),
      capped.content[0].text,
    );
    const timed = await c.raw<ExecOutput>("exec", {
      session: one,
      code: "for (;;) {}",
      max_ms: 1000,
    });
    assert(timed.structuredContent?.ended === "time", timed.content[0].text);
    assert(/raise max_ms/.test(timed.content[0].text), timed.content[0].text);

    // Arguments are checked, and a path is in no error
    const wrong: [args: ToolArguments, want: RegExp][] = [
      [{ code: "" }, /code/],
      [{ code: "1", max_ms: 99999 }, /max_ms/],
      [{ code: "1", max_tics: 0 }, /max_tics/],
      [{ code: "1", seed: 1.5 }, /seed/],
      [{ code: "1", extra: 1 }, /extra|unrecognized/i],
    ];
    for (const [args, want] of wrong) {
      const bad = await c.raw("exec", { session: one, ...args });
      assert(
        bad.isError === true && want.test(bad.content[0].text),
        JSON.stringify(args) + ": " + bad.content[0].text,
      );
      no_paths(bad.content[0].text);
    }
    const escape = await c.raw<ExecOutput>("exec", {
      session: one,
      code: `return Deno.readTextFileSync("/etc/hosts")`,
    });
    assert(escape.structuredContent?.ended === "error", escape.content[0].text);
    no_paths(escape.content[0].text);
    assert(escape.content[0].text.includes("use the play functions"));
  } finally {
    await c.close();
  }
});

// The program's calls are the session child's, so its gate is the tools'; a
// cancel ends the run, wherever it is, and the session runs on
Deno.test({
  name:
    "agent_mcp: exec's calls pass the child's gate, and a cancel ends the run",
  ...ENGINE_TEST,
  fn: async () => {
    const c = await mcp_client();
    try {
      const s = await c.open();
      await c.call("start", { session: s, map: GD_MAPS.level, skill: 1 });
      // the tiers need a local server, which exec's calls are refused as a tool is
      await c.call("cmd", { session: s, text: "disconnect" });
      const gated = await c.raw<ExecOutput<[string[], ...string[]]>>("exec", {
        session: s,
        code: `
        const out = [];
        for (const args of [{ map: 21 }, { truth: true }]) {
          try { await observe(args); out.push("ran"); }
          catch (e) { out.push(e.message); }
        }
        return [out, typeof exec, typeof dev_write, typeof step];`,
      });
      const [out, ...types] = output_of(gated).value;
      assert(
        out.length === 2 && out.every((m) => /needs a local server/.test(m)),
        JSON.stringify(gated.structuredContent),
      );
      assert(types.join() === "undefined,undefined,function", types.join());

      // A cancel in a call, and between calls: each ends at once, and the next
      // call of the session runs
      const tic0 = tic_of(await c.call("observe", { session: s, ents: 0 }));
      let id = 9100;
      for (
        const code of [
          "for (;;) await step({ tics: 72 })",
          "await step({ tics: 1 }); for (;;) {}",
        ]
      ) {
        c.request("tools/call", {
          name: "exec",
          arguments: { session: s, code, max_tics: 43200, max_ms: 55000 },
        }, ++id); // no reply: the SDK sends none for a cancelled call
        const after = c.call("observe", { session: s, ents: 0 });
        await new Promise((r) => setTimeout(r, 600));
        const t0 = performance.now();
        c.notify("notifications/cancelled", { requestId: id, reason: "test" });
        const tic1 = tic_of(await after);
        const ms = performance.now() - t0;
        assert(ms < 3000, "the run went on for " + Math.round(ms) + " ms");
        assert(tic1 > tic0, "the game ran: " + tic0 + " -> " + tic1);
        const next = await c.call("step", { session: s, tics: 1, ents: 0 });
        assert(tic_of(next) === tic1 + 1, "the session runs on: " + next);
      }
      assert(c.unmatched.length === 0, JSON.stringify(c.unmatched));
    } finally {
      await c.close();
    }
  },
});

// The tool list has it in play, and benchmark's child has no way to run it
Deno.test("agent_mcp: exec is in play's tool list, not benchmark's, and benchmark refuses a call to it", async () => {
  const play = mcp_connect();
  try {
    const { tools } = result_of(
      await play.request<ToolList>("tools/list", {}),
    );
    const exec = tools.find((t) => t.name === "exec");
    assertExists(exec, "play has no exec");
    assert(
      exec.annotations.destructiveHint === true &&
        exec.annotations.openWorldHint === false &&
        exec.annotations.idempotentHint === false,
      JSON.stringify(exec.annotations),
    );
    assert(
      exec.inputSchema.required?.join() === "session,code" &&
        exec.inputSchema.properties.max_ms.maximum === 55000,
      JSON.stringify(exec.inputSchema),
    );
  } finally {
    await play.close();
  }
  const bench = mcp_connect({ profile: "benchmark" });
  try {
    const names = result_of(await bench.request<ToolList>("tools/list", {}))
      .tools.map((t) => t.name);
    assert(names.includes("exec") === false, "benchmark lists exec");
    const called = await bench.request<ToolResult>("tools/call", {
      name: "exec",
      arguments: { session: "s1", code: "return 1" },
    });
    assert(
      called.error !== undefined || called.result?.isError === true,
      "benchmark ran exec: " + JSON.stringify(called),
    );
  } finally {
    await bench.close();
  }
});

Deno.test("agent_mcp: a cancelled call that doesn't stop ends its session", async () => {
  const c = await mcp_client({
    open: stand_in_open("hang-after-open"),
    cancel_grace: 200,
  });
  try {
    const s = await c.open();
    c.request("tools/call", {
      name: "cmd",
      arguments: { session: s, text: "x" },
    }, 9001);
    const after = c.raw("observe", { session: s });
    await new Promise((r) => setTimeout(r, 50));
    c.notify("notifications/cancelled", { requestId: 9001, reason: "test" });
    const text = (await after).content[0].text;
    assert(
      text.startsWith(
        "error: session s1 has ended: the call was cancelled and didn't stop within 200 ms",
      ),
      text,
    );
  } finally {
    await c.close();
  }
});

// A stub session: no process
const stub = (fails = false): AgentMcpOpener => (_content, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        fails ? reject(new Error("no such content")) : resolve({
          ended: null,
          request: () => Promise.resolve({ text: "ok", tic: 0, hash: "" }),
          close: () => Promise.resolve(),
          kill: () => {},
          cancel: () => {},
        }),
      20,
    );
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    });
  });

// Closing the connection waits for a session that is still closing
Deno.test("agent_mcp: the server's end waits for a closing session", async () => {
  let release = () => {};
  let closing = false;
  const c = await mcp_client({
    open: () =>
      Promise.resolve({
        ended: null,
        request: () => Promise.resolve({ text: "ok", tic: 0, hash: "" }),
        close: () => {
          closing = true;
          return new Promise((r) => release = r);
        },
        kill: () => {},
        cancel: () => {},
      }),
  });
  const s = await c.open();
  c.raw("close", { session: s }); // its reply never comes: the connection goes
  while (closing === false) await new Promise((r) => setTimeout(r, 1));
  let ended = false;
  const end = c.close().then(() => ended = true);
  await new Promise((r) => setTimeout(r, 20));
  assert(ended === false, "the server ended before its session closed");
  release();
  await end;
});

Deno.test("agent_mcp: open refuses past the cap, and close behind a failing open succeeds", async () => {
  const c = await mcp_client({ open: stub(), max_sessions: 2 });
  try {
    const [a, b] = [await c.open(), await c.open()];
    const over = await c.raw("open");
    assert(
      over.isError === true &&
        over.content[0].text ===
          "error: open: 2 sessions are open (" + a + ", " + b +
            "): close one first",
      JSON.stringify(over),
    );
    await c.call("close", { session: a });
    await c.open();
  } finally {
    await c.close();
  }

  const d = await mcp_client({ open: stub(true) });
  try {
    const [opened, closed] = await Promise.all([
      d.raw("open"),
      d.raw("close", { session: "s1" }),
    ]);
    assert(opened.isError === true, JSON.stringify(opened));
    assert(
      closed.isError !== true &&
        closed.content[0].text === "session s1 is closed",
      JSON.stringify(closed),
    );
  } finally {
    await d.close();
  }
});

// close (and the server's end) stops an open that hasn't finished
// A cancelled open stops its child and leaves no session
Deno.test("agent_mcp: a cancelled open leaves no session", async () => {
  const c = await mcp_client({
    open: (_content, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted")))
      ),
  });
  try {
    c.request("tools/call", { name: "open", arguments: {} }, 9001); // no reply
    const queued = c.raw("observe", { session: "s1" });
    await new Promise((r) => setTimeout(r, 10));
    c.notify("notifications/cancelled", { requestId: 9001, reason: "test" });
    const q = (await queued).content[0].text;
    assert(q.startsWith("error: session s1 did not open: "), q);
    const after = (await c.raw("observe", { session: "s1" })).content[0].text;
    assert(after.includes('no session "s1"'), after);
  } finally {
    await c.close();
  }
});

// THIS PROCESS'S ENGINE

// Unseeded, both hooks are off again
Deno.test({
  name:
    "agent_mcp: an unseeded start turns the seeded clock and randomness off",
  ...ENGINE_TEST,
  fn: async () => {
    const local = await mcp_session({ open: local_open });
    await local.call("start", { map: GD_MAPS.level, skill: 1, seed: 5 });
    await local.call("start", { map: GD_MAPS.level, skill: 1 });
    // The virtual clock only moves with tics; the wall clock moves while we wait
    const c0 = sysFloatTime();
    await new Promise((r) => setTimeout(r, 20));
    assert(sysFloatTime() - c0 > 0.01, "the virtual clock is still on");
    const realRandom = Math.random;
    Math.random = () => 0.125;
    try {
      assert(sysRandom() === 0.125, "Sys_Random is still seeded");
    } finally {
      Math.random = realRandom;
    }
  },
});

Deno.test({
  name: "agent_mcp: a realtime observe asks the Worker for its edicts",
  ...ENGINE_TEST,
  fn: async () => {
    const { agent } = await local_engine();
    agent.agentServerLink(agent.agentServerWorker()); // drops the records
    agent.agentAttach("realtime");
    try {
      assert(agentEdictCount() === 0, "records left over");
      agent.agentObserve();
      for (let i = 0; i < 100 && agentEdictCount() === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert(agentEdictCount() > 0, "no edicts after an observe");
    } finally {
      agent.agentAttach("lockstep");
    }
  },
});

// The Worker runs a forwarded `map` only when ticked: waiting for the load
// without a tic sat out the 2 s timeout
Deno.test({
  name: "agent_mcp: a load after a disconnect doesn't wait out its timeout",
  ...ENGINE_TEST,
  fn: async () => {
    const { agent } = await local_engine();
    await agent.agentNewGame("lq_e1m1", 1);
    const start = performance.now();
    await agent.agentNewGame("lq_e1m1", 1);
    const ms = performance.now() - start;
    assert(ms < 1900, "a warm reload took " + Math.round(ms) + " ms");
  },
});

// The guide's text is also the Skills extension's skill://icaro files
// (mcp/skills.ts), for the clients that have it; the guide tool is for the
// rest. Each profile has only its own text, and the two are the same text.
Deno.test("agent_mcp: each profile serves its own guide as skill:// resources, the same text as the guide tool", async () => {
  const dev = await import("../mcp/dev_tools.ts");
  const NOT_BENCH = /\b(exec|goto|use \{|turn_to|attack \{|cmd|truth|map: N)\b/;
  const NOT_PLAY = /\b(dev_read|dev_write|screenshot|building)\b/;
  for (const profile of ["play", "benchmark", "dev"] as const) {
    const c = mcp_connect(profile === "dev" ? { profile, dev } : { profile });
    try {
      const init = await c.request<InitResult>("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "icaro-test", version: "1" },
      });
      assert(
        result_of(init).capabilities.extensions?.[
          "io.modelcontextprotocol/skills"
        ] !== undefined,
        profile + " doesn't declare the skills extension",
      );
      c.notify("notifications/initialized");

      // the same one skill in each, found by skills/list, with its files
      const listed =
        result_of(await c.request<SkillList>("skills/list", {})).skills;
      assert(listed.length === 1, profile + ": " + JSON.stringify(listed));
      assert(listed[0].uri === "skill://icaro/SKILL.md", listed[0].uri);
      const uris = listed[0].resources.map((r) => r.uri);
      const topics = ["observation", "moving", "fighting", "menus"];
      if (profile !== "benchmark") topics.push("exec");
      if (profile === "dev") topics.push("building");
      assertJson(
        uris.sort(),
        ["skill://icaro/SKILL.md"].concat(
          topics.map((t) => `skill://icaro/references/${t}.md`),
        ).sort(),
        profile + "'s skill files",
      );

      // each file reads, and is what the guide tool answers
      for (const uri of uris) {
        const read = await c.request<ResourceRead>("resources/read", { uri });
        const { text, mimeType } = result_of(read).contents[0];
        assert(mimeType === "text/markdown", uri);
        const topic = uri.endsWith("/SKILL.md") ?
          "overview" :
          uri.slice(uri.lastIndexOf("/") + 1, -3);
        const guide = await c.request<ToolResult<GuideOutput>>("tools/call", {
          name: "guide",
          arguments: { topic },
        });
        const answer = result_of(guide);
        const said = output_of(answer).text;
        assert(answer.content[0].text === said, uri);
        assert(
          topic === "overview" ?
            text.startsWith("---\nname: icaro\ndescription: ") &&
            text.endsWith("\n---\n" + said) :
            text === said,
          profile + " " + uri + " differs from the guide: " + text,
        );
        assert(
          profile === "dev" || NOT_PLAY.test(text) === false,
          profile + " " + uri + " names a dev tool",
        );
        assert(
          profile !== "benchmark" || NOT_BENCH.test(text) === false,
          "benchmark " + uri + " names a tool it lacks",
        );
      }

      // what the profile lacks isn't served, and the error names no path
      const missing = profile === "dev" ?
        "skill://icaro/references/nothing.md" :
        "skill://icaro/references/building.md";
      for (
        const uri of [
          missing,
          "skill://other/SKILL.md",
          "skill://icaro/../../etc/passwd",
          "skill://icaro/references/",
        ]
      ) {
        const bad = await c.request("resources/read", { uri });
        assertExists(bad.error, uri + ": " + JSON.stringify(bad));
        assert(bad.error.code === -32602, uri + ": " + JSON.stringify(bad));
        assert(
          !/\/Users\/|\/home\/|\.ts\b|\bC:\\/.test(bad.error.message),
          "a path in: " + bad.error.message,
        );
      }

      // the observation schema is still the only listed resource
      const { resources } = result_of(
        await c.request<ResourceList>("resources/list", {}),
      );
      assert(
        resources.length === 1 && resources[0].uri === OBSERVATION_URI,
        profile + " lists " + JSON.stringify(resources),
      );
    } finally {
      await c.close();
    }
  }
});
