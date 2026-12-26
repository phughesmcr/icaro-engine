// apps/headless/mcp/dev_tools.ts and dev_calls.ts: agent-mcp's dev profile
// over the real protocol (tests/support/agent_mcp_client.ts), with headless
// dev children on Icaro's base. Its tool list and annotations; that dev_read
// and dev_write call only what the table lists, through the tool and through
// a raw child request; that a write needs a local server; a written result's
// footer; screenshot's file name, scale and image, log, and step's json format; open's
// checkout and dev_root's check; that the table matches the dev modules'
// exports; and that deno task agent-mcp-dev ends its sessions on stdio's end.

import {
  assert,
  assertExists,
  assertInstanceOf,
  assertJson,
} from "../../../../tests/support/assert.ts";
import {
  mcp_client,
  type RpcMessage,
  type ToolArguments,
  type ToolResult,
} from "../../../../tests/support/agent_mcp_client.ts";
import type { AgentMcpSession } from "../../agent_mcp.ts";
import type { AgentObservation } from "../../agent/types.ts";
import * as dev from "../../mcp/dev_tools.ts";
import { dev_call_check, DEV_READS, DEV_WRITES } from "../../mcp/dev_calls.ts";
import type { ExecResult } from "../../mcp/exec.ts";
import { OBSERVATION_SCHEMA } from "../../mcp/results.ts";
import {
  dev_open,
  dev_root,
  type DevLog,
  type DevSession,
  play_backend,
  play_spawn,
} from "../../mcp/sessions.ts";

const ROOT = decodeURIComponent(
  new URL("../../../../", import.meta.url).pathname,
);

/** A tool's annotations, as the tests read them */
interface Hints {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** The parts of a tools/list result the tests read */
interface ToolList {
  tools: {
    name: string;
    description: string;
    annotations: Hints;
    inputSchema: {
      additionalProperties?: unknown;
      properties: Record<string, unknown>;
    };
  }[];
}

/** exec's structured output: the run's result, and the session's stamp */
type ExecOutput = Pick<ExecResult, "ended" | "calls"> & {
  value: unknown[]; // the test's program returns a list
  hash: string;
  written?: boolean;
};

// The dev profile's tools, in order, and their annotations (R read-only, D
// destructive, I idempotent): play's, then the dev tools
const DEV_TOOLS = [
  ["guide", "R I"],
  ["open", ""],
  ["close", "D I"],
  ["start", "D"],
  ["step", ""],
  ["goto", ""],
  ["use", ""],
  ["turn_to", "I"],
  ["attack", ""],
  ["observe", "R I"],
  ["cmd", "D"],
  ["key", ""],
  ["menu", ""],
  ["exec", "D"],
  ["screenshot", ""],
  ["log", "R I"],
  ["dev_read", "R I"],
  ["dev_write", "D"],
];

function hints(a: Hints) {
  return [
    a.readOnlyHint === true ? "R" : "",
    a.destructiveHint === true ? "D" : "",
    a.idempotentHint === true ? "I" : "",
  ].filter((h) => h !== "").join(" ");
}

const dev_client = () => mcp_client({ profile: "dev", dev });

Deno.test("dev profile: its tools, with play's and step's format", async () => {
  const c = await dev_client();
  try {
    const { result } = await c.request<ToolList>("tools/list", {});
    assertExists(result);
    const { tools } = result;
    assertJson(
      tools.map((t) => [t.name, hints(t.annotations)]),
      DEV_TOOLS,
      "the dev profile's tools",
    );
    for (const t of tools) {
      assert(t.annotations.openWorldHint === false, t.name + " is local");
      assert(t.inputSchema.additionalProperties === false, t.name + " schema");
    }
    const by = (name: string) => {
      const tool = tools.find((t) => t.name === name);
      assertExists(tool, "no tool " + name);
      return tool;
    };
    assertJson(
      Object.keys(by("open").inputSchema.properties).sort(),
      [
        "args",
        "backend",
        "base",
        "checkout",
        "game",
        "headed",
        "renderer",
        "size",
      ],
      "open's arguments",
    );
    assert(
      by("step").inputSchema.properties.format !== undefined,
      "step takes a format",
    );
    // the table writes the descriptions
    for (const [module, fns] of Object.entries(DEV_READS)) {
      assert(
        by("dev_read").description.includes(module + " " + fns.join(", ")),
        "dev_read lists " + module,
      );
    }
    for (const [module, fns] of Object.entries(DEV_WRITES)) {
      assert(
        by("dev_write").description.includes(module + " " + fns.join(", ")),
        "dev_write lists " + module,
      );
    }
  } finally {
    await c.close();
  }
});

Deno.test("dev profile: dev_read and dev_write call only what the table lists, and a write needs a local server", async () => {
  const c = await dev_client();
  try {
    const id = await c.open({ base: "icaro" });
    const err = async (name: string, args: ToolArguments) => {
      const r = await c.raw(name, { session: id, ...args });
      assert(r.isError === true, name + " ran: " + r.content[0].text);
      const text = r.content[0].text;
      assert(text.includes(ROOT) === false, "a local path: " + text);
      return text;
    };
    const reads = Object.keys(DEV_READS).join(", ");
    for (const module of ["guard", "remote", "nosuch", "constructor", "view"]) {
      assertJson(
        await err("dev_read", { module, fn: "get" }),
        "error: dev_read: no module " + JSON.stringify(module) +
          " (modules: " + reads + ")",
        "dev_read " + module,
      );
    }
    for (
      const [tool, module, fn] of [
        ["dev_read", "edicts", "set"],
        ["dev_read", "edicts", "devClientEntity"],
        ["dev_read", "cvars", "__proto__"],
        ["dev_write", "view", "constructor"],
        ["dev_write", "edicts", "get"],
      ]
    ) {
      assert(
        (await err(tool, { module, fn })).startsWith(
          "error: " + tool + ": " + module + " has no function " +
            JSON.stringify(fn),
        ),
        tool + " " + module + " " + fn,
      );
    }
    // before a game there is no server: refused, and view thaw, which checks
    // nothing itself, too
    for (
      const [module, fn, args] of [
        ["edicts", "set", [1, { health: 1 }]],
        ["view", "thaw", []],
      ] satisfies [string, string, unknown[]][]
    ) {
      assert(
        /^error: dev_write .* refused: this process runs no server/.test(
          await err("dev_write", { module, fn, args }),
        ),
        "dev_write " + module + " " + fn + " before a game",
      );
    }
    assert(
      /headless session has no pixels: open one with backend browser/.test(
        await err("screenshot", { file: "a.png" }),
      ),
      "screenshot headless",
    );
    assert(
      /headless session has no pixels: open one with backend browser/.test(
        await err("screenshot", {}),
      ),
      "screenshot headless, with no file",
    );
    for (const file of ["/tmp/a.png", "../a.png", "out/a.png", "a.txt"]) {
      assert(
        /file/.test(await err("screenshot", { file })),
        "screenshot outside tools/dev/out/: " + file,
      );
    }

    const started = await c.call("start", { session: id, seed: 1 });
    assert(
      /\ntic=\d+ hash=[0-9a-f]+ next=\d+$/.test(started),
      "start: " + started,
    );
    const read = await c.call("dev_read", {
      session: id,
      module: "edicts",
      fn: "get",
      args: [1, ["health"]],
    });
    assert(/"health":\{"type":"float","value":100\}/.test(read), read);
    assert(/ hash=[0-9a-f]+$/.test(read), "a read isn't written: " + read);
    const wrote = await c.call("dev_write", {
      session: id,
      module: "edicts",
      fn: "set",
      args: [1, { health: 50 }],
    });
    assert(/"value":50/.test(wrote), wrote);
    assert(/ hash=[0-9a-f]+ written$/.test(wrote), "footer: " + wrote);
    assert(
      / written$/.test(await c.call("observe", { session: id })),
      "written until the next start",
    );
    assert(
      / written$/.test(await c.call("start", { session: id, seed: 1 })) ===
        false,
      "a start clears it",
    );
    // the guide has the dev tools' topic, and only here
    const guide = await c.call("guide", { topic: "building" });
    assert(/dev_write/.test(guide), "building: " + guide);
    const log: DevLog = JSON.parse(
      (await c.call("log", { session: id, since: 0 })).split("\ntic=")[0],
    );
    assert(log.next === log.entries.length && log.next > 0, "log's cursor");
    await c.call("cmd", { session: id, text: "echo over mcp" });
    const since: DevLog = JSON.parse(
      (await c.call("log", { session: id, since: log.next })).split(
        "\ntic=",
      )[0],
    );
    assert(
      since.entries.some((e) => e.text === "over mcp"),
      "the log since the cursor: " + JSON.stringify(since.entries),
    );

    // step's json format: the observation's fields, within ents and map
    const json_step = async (args: ToolArguments): Promise<AgentObservation> =>
      JSON.parse(
        (await c.call("step", { session: id, format: "json", ...args }))
          .split("\ntic=")[0],
      );
    const { structuredContent } = await c.raw<{ exact: AgentObservation }>(
      "step",
      { session: id, format: "json" },
    );
    OBSERVATION_SCHEMA.parse(structuredContent);
    assert(
      structuredContent?.exact.player?.hp === 100,
      "a json step's object is in its structured output",
    );
    const obs = await json_step({ face: 0, ents: 3, map: 5 });
    assert(obs.entities.length <= 3, "a json step lists at most ents");
    for (const e of obs.entities) {
      assert(Number.isInteger(e.id) && typeof e.x === "number", "an entity");
    }
    assertJson(obs.map?.size, 5, "a json step's map");
    const turned = await json_step({ yaw: 90 });
    assertExists(turned.player);
    assert(
      Math.abs(turned.player.yaw - 90) < 1,
      "yaw turns: " + turned.player.yaw,
    );
    assert(
      / pos=/.test(await c.call("step", { session: id })),
      "a step is text by default",
    );
  } finally {
    await c.close();
  }
});

Deno.test("dev profile: open's checkout is a worktree of this repository, or refused", async () => {
  const c = await dev_client();
  const tmp = await Deno.makeTempDir({ prefix: "icaro-dev-checkout-test-" });
  try {
    // this checkout, named, as a worktree session names its own folder
    const id = await c.open({ base: "icaro", checkout: ROOT });
    await c.call("close", { session: id });
    for (
      const [checkout, refusal] of [
        [tmp, /is not a checkout of this repository/],
        ["tools/dev", /is an absolute path/],
      ] satisfies [string, RegExp][]
    ) {
      const r = await c.raw("open", { base: "icaro", checkout });
      assert(
        r.isError === true && refusal.test(r.content[0].text),
        checkout + ": " + r.content[0].text,
      );
    }
  } finally {
    await c.close();
    await Deno.remove(tmp, { recursive: true });
  }
});

async function refused(
  promise: Promise<unknown>,
  pattern: RegExp,
  what: string,
) {
  try {
    await promise;
  } catch (err) {
    assertInstanceOf(err, Error);
    assert(pattern.test(err.message), what + ": " + err.message);
    return;
  }
  throw new Error(what + ": was not refused");
}

// dev_root on folders laid out as git lays them out, and forged ones: a
// checkout's scripts run with this server's permissions (-A in a browser),
// so only a folder that git made a checkout of this repository is one
Deno.test("dev profile: dev_root accepts only a worktree of the same repository", async () => {
  const tmp = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "icaro-dev-root-test-" }),
  );
  try {
    const folder = async (name: string) => {
      const dir = tmp + "/" + name;
      await Deno.mkdir(dir + "/tools/dev", { recursive: true });
      await Deno.writeTextFile(dir + "/tools/dev/headless_child.ts", "");
      return dir;
    };
    const repo = async (name: string) => {
      const dir = await folder(name);
      await Deno.mkdir(dir + "/.git/worktrees", { recursive: true });
      return dir;
    };
    // as git worktree add leaves it: the .git file and the entry naming it
    const worktree = async (name: string, of: string) => {
      const dir = await folder(name);
      const gitdir = of + "/.git/worktrees/" + name;
      await Deno.mkdir(gitdir, { recursive: true });
      await Deno.writeTextFile(gitdir + "/commondir", "../..\n");
      await Deno.writeTextFile(gitdir + "/gitdir", dir + "/.git\n");
      await Deno.writeTextFile(dir + "/.git", "gitdir: " + gitdir + "\n");
      return dir;
    };
    const main = await repo("main");
    const wt = await worktree("wt", main);
    const wt2 = await worktree("wt2", main);
    const other = await repo("other");
    const other_wt = await worktree("other_wt", other);

    assert((await dev_root(wt, main)).pathname === wt + "/", "a worktree");
    assert(
      (await dev_root(main, wt)).pathname === main + "/",
      "the main checkout, from a worktree",
    );
    assert(
      (await dev_root(wt2, wt)).pathname === wt2 + "/",
      "a sibling worktree, from a worktree",
    );

    const linked = await folder("linked");
    await Deno.symlink(main + "/.git", linked + "/.git");
    const named_main = await folder("named_main");
    await Deno.writeTextFile(
      named_main + "/.git",
      "gitdir: " + main + "/.git\n",
    );
    const named_wt = await folder("named_wt");
    await Deno.writeTextFile(
      named_wt + "/.git",
      "gitdir: " + main + "/.git/worktrees/wt\n",
    );
    for (
      const [dir, what] of [
        [other, "another repository"],
        [other_wt, "another repository's worktree"],
        [linked, "a folder whose .git links to this repository's"],
        [named_main, "a .git file naming this repository's .git"],
        [named_wt, "a .git file naming another worktree's entry"],
        [tmp, "a folder with no .git"],
      ]
    ) {
      await refused(
        dev_root(dir, main),
        /not a checkout of this repository/,
        what,
      );
    }
    await refused(dev_root(tmp + "/nowhere", main), /no folder/, "no folder");
    await refused(dev_root("wt", main), /absolute path/, "a relative path");
    await Deno.remove(wt + "/tools/dev/headless_child.ts");
    await refused(
      dev_root(wt, main),
      /no tools\/dev\/headless_child\.ts/,
      "an old checkout",
    );
    // and its errors name no folder of the server's
    await refused(
      dev_root(other).then(() => {}, (err: Error) => {
        if (err.message.includes(ROOT.replace(/\/$/, ""))) {
          throw new Error("named " + ROOT);
        }
        throw err;
      }),
      /not a checkout of this repository/,
      "this server's folder unnamed",
    );
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});

// The server checks a call against the table before it sends it on: a
// checkout's child is that checkout's code, and might not
Deno.test("dev profile: the server refuses a call off the table, whatever the child", async () => {
  const { command, args } = play_backend("headless");
  const stand_in = {
    command,
    args: [
      ...args.slice(0, -1),
      ROOT + "apps/headless/tests/fixtures/play_child_stand_in.ts",
      "answer-all",
    ],
  };
  const c = await mcp_client({
    profile: "dev",
    dev: {
      ...dev,
      dev_session_open: async (_args, signal) => ({
        session: (await play_spawn(stand_in, {}, { signal })).session,
        answer: (id) => ({
          text: "session " + id + ": browser",
          data: { session: id, content: "headless", map: "start" },
        }),
      }),
    },
  });
  try {
    await c.call("open", {});
    const ran = await c.call("dev_read", {
      session: "s1",
      module: "cvars",
      fn: "get",
      args: ["skill"],
    });
    assert(ran.startsWith('"ran dev_read"'), "a listed call goes on: " + ran);
    for (
      const [tool, module, fn, refusal] of [
        ["dev_read", "guard", "devCheckWrite", /no module "guard"/],
        ["dev_read", "edicts", "set", /has no function "set"/],
        ["dev_write", "../dev/edicts", "set", /no module/],
        ["dev_write", "view", "constructor", /has no function/],
      ] satisfies [string, string, string, RegExp][]
    ) {
      const r = await c.raw(tool, { session: "s1", module, fn, args: [] });
      const text = r.content[0].text;
      assert(
        r.isError === true && refusal.test(text),
        tool + " " + module + " " + fn + ": " + text,
      );
    }
  } finally {
    await c.close();
  }
});

Deno.test("dev profile: the child refuses a call off the table, whoever sends it", async () => {
  const s = await dev_open({ base: "icaro" });
  try {
    for (
      const [op, args, refusal] of [
        [
          "dev_read",
          { module: "guard", fn: "devCheckWrite", args: ["x"] },
          /no module "guard"/,
        ],
        [
          "dev_read",
          { module: "edicts", fn: "set" },
          /edicts has no function "set"/,
        ],
        ["dev_write", { module: "../dev/edicts", fn: "set" }, /no module/],
        [
          "dev_write",
          { module: "view", fn: "thaw", args: {} },
          /args is a list/,
        ],
      ] satisfies [string, ToolArguments, RegExp][]
    ) {
      let message = "";
      try {
        await s.request(op, args);
      } catch (err) {
        assertInstanceOf(err, Error);
        message = err.message;
      }
      assert(
        refusal.test(message),
        op + " " + JSON.stringify(args) + ": " + message,
      );
    }
  } finally {
    await s.close();
  }
});

Deno.test("dev profile: the table lists every function of the dev modules", async () => {
  const listed = (table: typeof DEV_READS, module: string) =>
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
  // a read can't name a write, nor a write a read
  assertJson(
    dev_call_check("write", { module: "view", fn: "thaw" }),
    { module: "view", fn: "thaw", args: [] },
    "a listed write",
  );
});

Deno.test("dev profile: deno task agent-mcp-dev serves on stdio and ends its sessions", async () => {
  const config: { tasks: Record<string, { command: string }> } = JSON.parse(
    await Deno.readTextFile(ROOT + "deno.json"),
  );
  const task = config.tasks["agent-mcp-dev"].command.split(" ");
  // the sessions' folders go here, so that one left behind shows
  const tmp = await Deno.makeTempDir({ prefix: "icaro-agent-mcp-dev-test-" });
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
      {
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "icaro-test", version: "1" },
        },
      },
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
    const replies: RpcMessage<ToolResult>[] = decoder.decode(output.stdout)
      .trim().split("\n")
      .map((line) => JSON.parse(line)); // stdout is the protocol's alone
    const opened = replies.find((r) => r.id === 2)?.result?.content[0].text;
    assertExists(opened);
    assert(/^session s1: /.test(opened), "the session opened: " + opened);
    const left: string[] = [];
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

// A browser session's screenshot, answered by a stand-in child (CI has no
// Chromium; tools/tests/dev_browser_test.js runs the real one): the image
// follows the text, and the structured output has the text's facts.
Deno.test("dev profile: screenshot's image follows its text", async () => {
  const png = "iVBORw0KGgo=";
  const asked: [op: string, args: unknown][] = [];
  const session: AgentMcpSession = {
    ended: null,
    request(op: string, args: { file?: string }) {
      asked.push([op, args]);
      const path = args.file !== undefined ?
        { path: "tools/dev/out/a.png" } :
        {};
      return Promise.resolve({
        text: JSON.stringify({
          ...path,
          width: 640,
          height: 360,
          luminance: 9,
        }),
        image: png,
        tic: 3,
        hash: "ab",
      });
    },
    close: () => Promise.resolve(),
    kill: () => {},
    cancel: () => {},
  };
  const stand_in = {
    ...dev,
    dev_session_open: () =>
      Promise.resolve({
        // the server reads only an AgentMcpSession of it
        session: session as DevSession,
        answer: (id: string) => ({
          text: "session " + id + ": browser",
          data: { session: id, content: "browser", map: "start", log: 0 },
        }),
      }),
  };
  const c = await mcp_client({ profile: "dev", dev: stand_in });
  try {
    const id = await c.open({ backend: "browser" });
    for (const args of [{}, { file: "a.png", scale: 0.25 }]) {
      const r = await c.raw("screenshot", { session: id, ...args });
      assert(r.isError !== true, JSON.stringify(r).slice(0, 200));
      assertJson(
        r.content.map((p) => p.type),
        ["text", "image"],
        "text first, then the image",
      );
      assertJson(
        r.content[1],
        { type: "image", data: png, mimeType: "image/png" },
        "the image",
      );
      assert(
        /^\{.*"width":640.*\}\ntic=3 hash=ab$/.test(r.content[0].text),
        r.content[0].text,
      );
      assertJson(
        r.structuredContent,
        {
          schema: "icaro.screenshot/1",
          ...(args.file !== undefined ? { path: "tools/dev/out/a.png" } : {}),
          width: 640,
          height: 360,
          luminance: 9,
          tic: 3,
          hash: "ab",
        },
        "structured output, with no image in it",
      );
    }
    assertJson(
      asked.map(([op, args]) => [op, args]),
      [["screenshot", {}], ["screenshot", { file: "a.png", scale: 0.25 }]],
      "the child's ops",
    );
    for (const scale of [0, 0.05, 1.5, "1"]) {
      const r = await c.raw("screenshot", { session: id, scale });
      assert(r.isError === true, "scale " + scale + " ran");
    }
  } finally {
    await c.close();
  }
});

// exec in a dev session: the dev child's own step and cmd, and no dev function
Deno.test("dev profile: exec runs on a headless session's play ops, and reaches no dev function", async () => {
  const c = await dev_client();
  try {
    const id = await c.open({ base: "icaro" });
    await c.raw("start", { session: id, seed: 3 });
    const r = await c.raw<ExecOutput>("exec", {
      session: id,
      code: `
        const o = await step({ buttons: "forward", tics: 20 });
        return [o.tic, typeof dev_write, typeof dev_read, typeof screenshot];`,
    });
    assert(r.isError !== true, r.content[0].text);
    const o = r.structuredContent;
    assertExists(o);
    assert(o.ended === "returned", r.content[0].text);
    assert(
      JSON.stringify(o.value.slice(1)) ===
        '["undefined","undefined","undefined"]',
      JSON.stringify(o.value),
    );
    const last = o.calls.at(-1);
    assertExists(last);
    assert(o.hash === last.hash && o.written !== true);
  } finally {
    await c.close();
  }
});
