// apps/headless/agent_mcp.ts: the MCP server over the headless host, through the
// official SDK's stdio entry (tests/support/agent_mcp_client.ts). Checks both
// protocol eras, the tool schemas, that calls run one at a time, and that a
// seeded game replayed from an action log ends in the same state
// (Agent_StateHash), even against the process's first game.

import { assert } from "../../../tests/support/assert.ts";
import { sysFloatTime, sysRandom } from "../../../src/platform/sys.ts";
import {
  mcp_connect,
  mcp_session,
  MODERN_META,
  MODERN_VERSION,
} from "../../../tests/support/agent_mcp_client.ts";
import { agent_mcp_engine } from "../agent_mcp.ts";
import { agentEdictCount } from "../agent/server_link.ts";
import { GD_MAPS } from "../../../src/platform/deno/game_data.ts";

const TOOL_NAMES = [
  "start",
  "step",
  "goto",
  "turn_to",
  "attack",
  "observe",
  "cmd",
  "key",
  "menu",
  "screenshot",
];

// api.ts keeps a MessageChannel open for its yields, and the host runs
// once per process, so the engine tests share it and skip the sanitizers
const ENGINE_TEST = { sanitizeResources: false, sanitizeOps: false };

// One connection for the engine tests, opened on first use
let session = null;
async function call(name, args = {}) {
  if (session === null) {
    session = await mcp_session();
  }
  return await session.call(name, args);
}

async function raw(name, args) {
  if (session === null) {
    session = await mcp_session();
  }
  return await session.raw(name, args);
}

function footer(text) {
  const m = /\ntic=([0-9]+) hash=([0-9a-f]{8})$/.exec(text);
  assert(m !== null, "no tic/hash footer in: " + text);
  return { tic: Number(m[1]), hash: m[2] };
}

Deno.test("agent_mcp: initialize negotiates the protocol version", async () => {
  const c = mcp_connect();
  try {
    const r = await c.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    assert(
      r.result.protocolVersion === "2025-06-18",
      "a supported version is echoed: " + JSON.stringify(r),
    );
    assert(r.result.capabilities.tools !== undefined, "tools capability");
    assert(r.result.serverInfo.name === "icaro-engine", "server info");
    assert(
      typeof r.result.instructions === "string" &&
        r.result.instructions.includes("goto"),
      "instructions",
    );

    const old = await c.request("initialize", {
      protocolVersion: "2000-01-01",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    assert(
      /^2025-/.test(old.result.protocolVersion),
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
    assert(
      newer.error.data.supported.includes(MODERN_VERSION),
      "the error lists the supported versions",
    );

    const d = await c.request("server/discover", { _meta: MODERN_META });
    assert(
      d.result !== undefined &&
        d.result.supportedVersions.includes(MODERN_VERSION),
      "discover: " + JSON.stringify(d),
    );
    assert(d.result.instructions.includes("goto"), "instructions");
    const list = await c.request("tools/list", { _meta: MODERN_META });
    const names = list.result.tools.map((t) => t.name);
    assert(
      JSON.stringify(names) === JSON.stringify(TOOL_NAMES),
      "tools: " + names,
    );
    // Checked against the schema before the engine is touched
    const bad = await c.request("tools/call", {
      name: "step",
      arguments: { tics: -1 },
      _meta: MODERN_META,
    });
    assert(bad.result.isError === true, "bad argument: " + JSON.stringify(bad));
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
      const r = await c.request("tools/call", {
        name: "start",
        arguments: { map: GD_MAPS.level, skill: 1 },
        _meta: MODERN_META,
      });
      assert(
        r.result !== undefined && r.result.isError !== true,
        "start: " + JSON.stringify(r),
      );
      const text = r.result.content[0].text;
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
    const list = await c.request("tools/list", {}, "a");
    assert(list.id === "a", "string ids are echoed");
    const names = list.result.tools.map((t) => t.name);
    assert(
      JSON.stringify(names) === JSON.stringify(TOOL_NAMES),
      "tools: " + names,
    );
    for (const t of list.result.tools) {
      assert(
        t.inputSchema.type === "object" && typeof t.description === "string",
        t.name + " schema",
      );
      assert(
        t.inputSchema.additionalProperties === false,
        t.name + " takes unknown arguments",
      );
    }

    const go = list.result.tools.find((t) =>
      t.name === "goto"
    ).inputSchema.properties;
    assert(
      go.pos.type === "array" && go.pos.minItems === 3 && go.pos.maxItems === 3,
      "goto pos: " + JSON.stringify(go.pos),
    );
    assert(
      list.result.tools.find((t) => t.name === "observe").annotations
        .readOnlyHint === true,
      "observe is read-only",
    );
    assert(
      list.result.tools.find((t) => t.name === "cmd").annotations
        .destructiveHint === true,
      "cmd's quit and map end the game",
    );

    c.notify("notifications/initialized");
    const ping = await c.request("ping", {});
    assert(JSON.stringify(ping.result) === "{}", "ping");
    const bad = await c.request("resources/list", {});
    assert(bad.error.code === -32601, "method not found");
    const unknown = await c.request("tools/call", { name: "fly" });
    assert(
      unknown.error !== undefined || unknown.result.isError === true,
      "unknown tool: " + JSON.stringify(unknown),
    );
    const extra = await c.request("tools/call", {
      name: "cmd",
      arguments: { text: "echo", loud: true },
    });
    assert(extra.result.isError === true, "an unknown argument is an error");
    assert(
      c.unmatched.length === 0,
      "replies without a request: " + JSON.stringify(c.unmatched),
    );
  } finally {
    await c.close();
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
Deno.test("agent_mcp: the engine and its server Worker print nothing on stdout", async () => {
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--quiet",
      "--no-prompt",
      "--allow-read",
      "--allow-env=ICARO_DATA,HOME,USERPROFILE",
      new URL("../agent_mcp.ts", import.meta.url).pathname,
    ],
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
    {
      id: 2,
      method: "tools/call",
      params: { name: "start", arguments: { map: GD_MAPS.level } },
    },
  ].map((m) => JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n").join("");
  const writer = child.stdin.getWriter();
  await writer.write(new TextEncoder().encode(messages));
  await writer.close();
  const { stdout } = await child.output();
  const lines = new TextDecoder().decode(stdout).trimEnd().split("\n");
  const replies = lines.map((line) => {
    assert(line.startsWith("{"), "not a message: " + line);
    return JSON.parse(line);
  });
  assert(
    replies.map((r) => r.id).join() === "1,2",
    "replies: " + lines.join("\n"),
  );
  assert(replies[1].result.isError !== true, "start: " + lines[1]);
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
    const bad = [
      ["start", { map: "e1m1;quit" }],
      ["start", { seed: 1.5 }],
      ["start", { map: "nope" }],
      ["start", { skill: 4 }],
      ["cmd", {}],
      ["step", { tics: "many" }],
      ["step", { tics: 99999 }],
      ["step", { impulse: 0 }],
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

// quit used to shut the host down: the Worker, no longer answered, stopped
// after 60 s, and every later call failed. Each route to it ends the game,
// and start begins a new one that the Worker still serves.
Deno.test({
  name: "agent_mcp: quitting ends the game and start begins a new one",
  ...ENGINE_TEST,
  fn: async () => {
    const { keyState } = await import(
      "../../../src/console/keys/key_state.ts"
    );
    const { key_game } = await import("../../../src/platform/key_codes.ts");
    const routes = {
      cmd: async () => {
        await call("cmd", { text: "quit" });
      },
      // The menu's disconnect, toggleconsole and the typed line all run on
      // the next frame
      menu: async () => {
        await call("key", { name: "escape" });
        await call("menu", { label: "Quit" });
        await call("key", { name: "y" });
        await call("step", { tics: 1 });
      },
      console: async () => {
        await call("key", { name: "`" });
        await call("step", { tics: 1 });
        for (const c of "quit") await call("key", { name: c });
        await call("key", { name: "enter" });
        await call("step", { tics: 1 });
      },
    };
    try {
      for (const [route, quit] of Object.entries(routes)) {
        await call("start", { map: GD_MAPS.level, skill: 1 });
        const t0 = performance.now();
        await quit();
        const ms = performance.now() - t0;
        assert(ms < 2000, route + ": took " + Math.round(ms) + " ms");

        const r = await raw("goto", { pos: [0, 0, 0] });
        const text = r.content[0].text;
        assert(r.isError === true, route + ": goto ran: " + text);
        assert(text.includes("the start tool"), route + ": " + text);
        const seen = await call("observe", { ents: 0 });
        assert(seen.startsWith("state=disconnected"), route + ": " + seen);

        await call("start", { map: GD_MAPS.level, skill: 1 });
        const truth = await call("observe", { ents: 1, truth: true });
        assert(truth.startsWith(GD_MAPS.level + " "), route + ": " + truth);
        keyState.keyDest = key_game; // the menu or console the route opened
      }
    } finally {
      keyState.keyDest = key_game;
    }
  },
});

// Moves, turns, switches weapon, fires, jumps, walks a path: player physics,
// QuakeC weapon code, goto and (with the noise) the monsters' reactions. It starts with
// buttons held from the game before, which start must release.
const ACTION_LOG = [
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

async function playLog(seed) {
  // Leave buttons held in whatever game is running
  await call("step", { buttons: "moveright,attack", hold: true, tics: 0 });
  const start = footer(
    await call("start", { map: GD_MAPS.level, skill: 1, seed }),
  );
  let last = "";
  for (const [name, args] of ACTION_LOG) {
    last = await call(name, args);
  }
  return { start, end: footer(last), text: last };
}

Deno.test({
  name: "agent_mcp: a seeded action log replays to the same state hash",
  ...ENGINE_TEST,
  fn: async () => {
    // The process's first game, then a restart: the strict case, since the
    // first load also fills the model and sound caches
    const a = await playLog(1234);
    const b = await playLog(1234);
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
    const c = await playLog(99);
    assert(c.start.hash !== a.start.hash, "seed 99 matches seed 1234 at start");
    assert(c.end.hash !== a.end.hash, "seed 99 matches seed 1234 at the end");

    // Unseeded: both hooks are off again
    await call("start", { map: GD_MAPS.level, skill: 1 });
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
    const { agent } = await agent_mcp_engine();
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
    const { agent } = await agent_mcp_engine();
    await agent.agentNewGame("lq_e1m1", 1);
    const start = performance.now();
    await agent.agentNewGame("lq_e1m1", 1);
    const ms = performance.now() - start;
    assert(ms < 1900, "a warm reload took " + Math.round(ms) + " ms");
  },
});

Deno.test({
  name:
    "agent_mcp: server-only tiers are refused without a local server, and no room can be joined",
  ...ENGINE_TEST,
  fn: async () => {
    const refused = async (name, args) => {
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

    // No remote transports (and here no net permission): no public room
    await call("cmd", { text: "connect wss://rooms.example/room/1" });
    await call("step", { tics: 8 });
    const { cls } = await import("../../../src/client/session.ts");
    const { ca_connected } = await import("../../../src/host/client_port.ts");
    assert(cls.state !== ca_connected, "joined a remote server");
    await refused("observe", { map: 5 });
  },
});
