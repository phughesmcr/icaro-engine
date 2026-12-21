// The developer MCP server (tools/dev/dev_mcp.ts): its tools over the real
// protocol, headless sessions on Icaro's base, and the deno.json task. Also
// that apps/headless/agent_mcp.ts, which a playing agent talks to, has no write tool.

import { PassThrough } from "node:stream";
import {
  DEV_CALLS,
  dev_mcp_close_all,
  dev_mcp_serve,
  DEV_READS,
  DEV_WRITES,
} from "../dev/dev_mcp.ts";
import { dev_root } from "../../apps/headless/mcp/sessions.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";
import { mcp_client } from "../../tests/support/agent_mcp_client.ts";
import { assert, assertJson } from "../../tests/support/assert.ts";

const ROOT = decodeURIComponent(new URL("../../", import.meta.url).pathname);

const TOOLS = [
  "close",
  "cmd",
  "dev",
  "log",
  "map",
  "mark",
  "open",
  "shot",
  "stats",
  "step",
];

const INITIALIZE = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "icaro-test", version: "1" },
};

const names = (listed) => listed.result.tools.map((t) => t.name).sort();

// A client on in-memory streams, one JSON-RPC message per line
async function connect() {
  const input = new PassThrough();
  const output = new PassThrough();
  const handle = dev_mcp_serve(input, output);
  const waiting = new Map();
  let buf = "";
  let next_id = 1;
  output.setEncoding("utf8");
  output.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      waiting.get(msg.id)?.(msg);
    }
  });
  const send = (msg) =>
    input.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  const request = (method, params) => {
    const id = next_id++;
    return new Promise((resolve) => {
      waiting.set(id, resolve);
      send({ id, method, params });
    });
  };

  await request("initialize", INITIALIZE);
  send({ method: "notifications/initialized" });

  // The result's text; a tool error or a protocol error throws
  const call = async (name, args = {}) => {
    const r = await request("tools/call", { name, arguments: args });
    if (r.result === undefined) throw new Error(r.error.message);
    if (r.result.isError === true) throw new Error(r.result.content[0].text);
    return r.result.content[0].text;
  };
  const close = async () => {
    await dev_mcp_close_all();
    input.end();
    await handle.close();
  };

  return { request, call, close };
}

async function refused(promise, pattern, what) {
  try {
    await promise;
  } catch (err) {
    assert(pattern.test(err.message), what + ": " + err.message);
    return;
  }
  throw new Error(what + ": was not refused");
}

Deno.test("dev-mcp: no eval tool, and no way to one", async () => {
  const c = await connect();
  try {
    assertJson(names(await c.request("tools/list", {})), TOOLS, "the tools");
    await refused(c.call("eval", { fn: "() => 1" }), /eval/, "eval");
    await refused(
      c.call("open", { checkout: "/tmp" }),
      /not a git checkout/,
      "a folder that is no checkout",
    );
    await refused(
      c.call("open", { checkout: "tools/dev" }),
      /absolute path/,
      "a relative checkout",
    );
    await refused(
      c.call("open", { backend: "browser", ref: "HEAD" }),
      /Unrecognized key.*ref/s,
      "another commit",
    );
    await refused(
      c.call("dev", { session: "s0", module: "../guard", fn: "x" }),
      /module/,
      "a module outside the dev folder",
    );
    await refused(
      c.call("shot", { session: "s0", file: "/tmp/a.png" }),
      /file/,
      "a shot outside tools/dev/out/",
    );
  } finally {
    await c.close();
  }
});

Deno.test("dev-mcp: a client opens a session, inspects it and closes", async () => {
  const c = await connect();
  try {
    const opened = JSON.parse(await c.call("open", { base: "icaro" }));
    const session = opened.session;
    assert(Number.isInteger(opened.mark) && opened.mark > 0, "open's mark");
    const startup = JSON.parse(
      await c.call("log", { session, since: opened.mark }),
    );
    assertJson(startup.length, 0, "the log after open's mark");
    const dev = async (module, fn, ...args) =>
      JSON.parse(await c.call("dev", { session, module, fn, args }));

    await refused(
      dev("edicts", "set", 1, { health: 50 }),
      /edicts set refused: this process runs no server/,
      "a write before a map",
    );
    await c.call("map", { session, name: GD_BASE_MAPS.hub });

    const [fov] = await dev("cvars", "find", "fov");
    assertJson(fov.name, "fov", "a cvar");
    const file = await dev("files", "find", "progs.dat");
    assert(file.winner !== null, "progs.dat is found");
    const found = await dev("edicts", "find", { classname: "player" });
    assertJson(found.total, 1, "the player's edict");

    const written = await dev("edicts", "set", found.edicts[0].num, {
      health: 50,
    });
    assertJson(written.fields.health.value, 50, "a write on a local game");

    const mark = Number(await c.call("mark", { session }));
    await c.call("cmd", { session, text: "echo over mcp" });
    await c.call("step", { session, tics: 2 });
    const log = JSON.parse(await c.call("log", { session, since: mark }));
    assert(log.some((e) => e.text === "over mcp"), "the log since the mark");

    const obs = JSON.parse(
      await c.call("step", {
        session,
        action: { face: 0 },
        format: "json",
        ents: 3,
        map: 5,
      }),
    );
    assert(obs.entities.length <= 3, "a json step lists at most ents");
    for (const e of obs.entities) {
      assert(Number.isInteger(e.id) && typeof e.x === "number", "an entity");
    }
    assertJson(obs.map.size, 5, "a json step's map");
    const turned = JSON.parse(
      await c.call("step", { session, action: { yaw: 90 }, format: "json" }),
    );
    assert(
      Math.abs(turned.player.yaw - 90) < 1,
      "yaw turns: " + turned.player.yaw,
    );
    const text = await c.call("step", { session });
    assert(/ pos=/.test(text), "a step is text by default");
    await refused(
      c.call("step", { session, action: { button: "forward" } }),
      /button/,
      "an action field step doesn't take",
    );
    const netplay = await dev("netplay", "read");
    assert(Array.isArray(netplay.errors), "netplay read: " + netplay);
    await refused(
      dev("edicts", "nothing"),
      /^error: dev: edicts has no function "nothing" \(functions: get, find, set\)$/,
      "an unknown function",
    );

    assertJson(await c.call("close", { session }), "ok", "close");
    await refused(c.call("mark", { session }), /no session/, "after close");
  } finally {
    await c.close();
  }
});

Deno.test("dev-mcp: open's checkout runs a session from a worktree of this repository", async () => {
  const c = await connect();
  try {
    // this checkout, named: a worktree session passes its own folder
    const opened = JSON.parse(
      await c.call("open", { base: "icaro", checkout: ROOT }),
    );
    assert(Number.isInteger(opened.mark), "open from the named checkout");
    await c.call("close", { session: opened.session });
  } finally {
    await c.close();
  }
});

Deno.test("dev-mcp: dev_root accepts only a worktree of the same repository", async () => {
  const tmp = await Deno.makeTempDir({ prefix: "icaro-dev-root-test-" });
  try {
    const repo = async (name, worktree_of = null) => {
      const dir = tmp + "/" + name;
      await Deno.mkdir(dir + "/tools/dev", { recursive: true });
      await Deno.writeTextFile(dir + "/tools/dev/headless_child.ts", "");
      if (worktree_of === null) {
        await Deno.mkdir(dir + "/.git/worktrees/wt", { recursive: true });
      } else {
        const gitdir = worktree_of + "/.git/worktrees/" + name;
        await Deno.mkdir(gitdir, { recursive: true });
        await Deno.writeTextFile(gitdir + "/commondir", "../..\n");
        await Deno.writeTextFile(dir + "/.git", "gitdir: " + gitdir + "\n");
      }
      return await Deno.realPath(dir);
    };
    const main = await repo("main");
    const wt = await repo("wt", main);
    const wt2 = await repo("wt2", main);
    const other = await repo("other");

    const url = (await dev_root(wt, main)).pathname;
    assert(url === wt + "/", "the worktree's folder, got " + url);
    assert(
      (await dev_root(main, wt)).pathname === main + "/",
      "the main checkout, from a worktree",
    );
    assert(
      (await dev_root(wt2, wt)).pathname === wt2 + "/",
      "a sibling worktree, from a worktree",
    );
    await refused(
      dev_root(other, main),
      /not a checkout of this repository/,
      "another repository",
    );
    await refused(dev_root(tmp, main), /not a git checkout/, "no .git");
    await refused(dev_root(tmp + "/nowhere", main), /no folder/, "no folder");
    await refused(dev_root("wt", main), /absolute path/, "a relative path");
    await Deno.remove(wt + "/tools/dev/headless_child.ts");
    await refused(
      dev_root(wt, main),
      /no tools\/dev\/headless_child\.ts/,
      "an old checkout",
    );
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});

Deno.test("dev-mcp: dev's description lists every dev function", async () => {
  const listed = (table, module) =>
    (table[module] ?? []).map((fn) => fn.slice(0, fn.indexOf("(")));
  for await (const entry of Deno.readDir(ROOT + "apps/headless/dev")) {
    const module = entry.name.replace(/\.ts$/, "");
    if (module === "guard" || module === entry.name) continue;
    const source = await Deno.readTextFile(
      ROOT + "apps/headless/dev/" + entry.name,
    );
    // dev* exports (devMatches) are helpers for the engine's own callers
    const exported = [
      ...source.matchAll(/^export (?:async )?function (\w+)/gm),
    ].map((m) => m[1]).filter((name) => /^dev[A-Z]/.test(name) === false)
      .sort();
    const described = [
      ...listed(DEV_READS, module),
      ...listed(DEV_WRITES, module),
    ].sort();
    assertJson(described, exported, module + "'s functions");
  }
});

Deno.test("dev-mcp: dev refuses what its description doesn't list", async () => {
  const c = await connect();
  try {
    // No session is open: the check comes first, so nothing is imported
    const dev = (module, fn) =>
      c.call("dev", { session: "s1", module, fn, args: [] });
    const modules = [...DEV_CALLS.keys()].join(", ");
    const no_module = (module) =>
      "error: dev: no module " + JSON.stringify(module) + " (modules: " +
      modules + ")";
    for (const module of ["nosuch", "guard", "remote", "constructor"]) {
      try {
        await dev(module, "x");
        throw new Error(module + ": was not refused");
      } catch (err) {
        assertJson(err.message, no_module(module), module);
        assert(
          err.message.includes(ROOT) === false &&
            err.message.includes("file:") === false,
          module + ": a local path",
        );
      }
    }
    for (
      const [module, fn] of [
        ["edicts", "devClientEntity"],
        ["edicts", "constructor"],
        ["view", "__proto__"],
        ["cvars", "set"],
      ]
    ) {
      await refused(
        dev(module, fn),
        new RegExp(
          "^error: dev: " + module + " has no function " +
            JSON.stringify(fn) + " \\(functions: " +
            [...DEV_CALLS.get(module)].join(", ") + "\\)$",
        ),
        module + "." + fn,
      );
    }
    // a listed function reaches the session, which isn't open
    await refused(dev("cvars", "get"), /^error: no session "s1"/, "cvars get");
  } finally {
    await c.close();
  }
});

Deno.test("dev-mcp: agent_mcp has no write tool", async () => {
  // A new play tool goes in this list; one that writes engine state (as eval
  // or the dev modules do) belongs in dev_mcp.ts instead
  const agent = await mcp_client();
  try {
    assertJson(
      names(await agent.request("tools/list", {})),
      [
        "attack",
        "close",
        "cmd",
        "goto",
        "key",
        "menu",
        "observe",
        "open",
        "screenshot",
        "start",
        "step",
        "turn_to",
      ],
      "the playing agent's tools",
    );
  } finally {
    await agent.close();
  }
});

Deno.test("deno task dev-mcp serves on stdio and ends its sessions", async () => {
  const task = JSON.parse(await Deno.readTextFile(ROOT + "deno.json"))
    .tasks["dev-mcp"].command.split(" ");
  assertJson(task.slice(0, 2), ["deno", "run"], "the task");
  assert(
    task.some((a) => a.startsWith("--allow-net")) === false,
    "the server has no network",
  );

  // the sessions' folders go here, so that one left behind shows
  const tmp = await Deno.makeTempDir({ prefix: "icaro-dev-mcp-test-" });
  try {
    const child = new Deno.Command(Deno.execPath(), {
      args: task.slice(1),
      cwd: ROOT,
      env: { TMPDIR: tmp, TMP: tmp, TEMP: tmp },
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const messages = [
      { id: 1, method: "initialize", params: INITIALIZE },
      { method: "notifications/initialized" },
      {
        id: 2,
        method: "tools/call",
        params: { name: "open", arguments: { base: "icaro" } },
      },
    ];
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(
      messages.map((m) => JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n")
        .join(""),
    ));
    await writer.close(); // with the session still open

    const output = await child.output();
    const decoder = new TextDecoder();
    assert(output.success, decoder.decode(output.stderr));
    const replies = decoder.decode(output.stdout).trim().split("\n")
      .map((line) => JSON.parse(line)); // stdout is the protocol's alone
    assertJson(
      JSON.parse(replies.find((r) => r.id === 2).result.content[0].text)
        .session,
      "s1",
      "the session opened",
    );
    const left = [];
    for await (const entry of Deno.readDir(tmp)) left.push(entry.name);
    assertJson(
      left.filter((name) => name.startsWith("icaro-dev-")),
      [],
      "session folders left behind",
    );
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});
