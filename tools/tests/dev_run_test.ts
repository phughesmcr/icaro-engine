// The developer tools' session and scenario runner (tools/dev/, deno task
// dev-run) and their write check (apps/headless/dev/guard.ts): sessions on Icaro's
// base and on LibreQuake, each in a child process, and the import graph that
// keeps the dev tools out of the game and the servers.

import {
  assert,
  assertJson,
  assertRejects,
} from "../../tests/support/assert.ts";
import { fileURLToPath } from "node:url";
import { dev_run, dev_script_path } from "../dev/run.ts";
import {
  dev_open,
  type DevLogEntry,
  type DevResult,
  type DevSession,
} from "../../apps/headless/mcp/sessions.ts";
import { analyse } from "../layer_graph.ts";
import { Pak_Write } from "../formats/pak.ts";
import { GD_BASE_MAPS, GD_MAPS } from "../../src/platform/deno/game_data.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

async function withScript<T>(
  source: string,
  fn: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await Deno.makeTempDir({ prefix: "icaro-dev-test-" });
  try {
    await Deno.writeTextFile(dir + "/script.js", source);
    return await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** An op of the child's, whose answer sessions.ts leaves unknown */
async function request(
  s: DevSession,
  op: string,
  args: unknown,
): Promise<DevResult> {
  return await s.request(op, args) as DevResult;
}

// What the server and the client say of the level
const READ_STATE = `async (load) => {
  const { localServer } = await load("src/host/local_server.ts");
  const sv = localServer();
  const { cls, cl } = await load("src/client/session.ts");
  return {
    active: sv.active,
    map: sv.name,
    signon: cls.signon,
    levelname: cl.levelname,
  };
}`;

Deno.test("dev-run: a script loads a map and reads state", async () => {
  const script = `export default async function ({ open }) {
    const s = await open({ base: "icaro" });
    await s.map("${GD_BASE_MAPS.hub}");
    const state = await s.eval(${READ_STATE});
    const mark = await s.mark();
    const echoed = await s.cmd("echo from the script");
    const observation = await s.step({ tics: 36, buttons: "forward" });
    const since = await s.log(mark);
    const refusal = await s.dev("guard", "devWriteRefusal");
    return { state, echoed, observation, since, refusal, mark };
  }`;
  const result = await withScript(
    script,
    (dir) => dev_run("script.js", dir),
  ) as {
    state: { active: boolean; map: string; signon: number; levelname: string };
    echoed: string;
    observation: string;
    since: DevLogEntry[];
    refusal: string | null;
    mark: number;
  };

  assertJson(result.state.active, true, "a server runs");
  assertJson(result.state.map, GD_BASE_MAPS.hub, "on the map asked for");
  assertJson(result.state.signon, 4, "the client signed on");
  assertJson(result.echoed, "from the script", "cmd's printed lines");
  assert(
    result.observation.startsWith(GD_BASE_MAPS.hub + " t="),
    "step's observation: " + result.observation,
  );
  assert(result.mark > 0, "the boot is in the log before the mark");
  assert(
    result.since.some((e) =>
      e.kind === "console" && e.text === "from the script" &&
      e.seq >= result.mark
    ),
    "the log since the mark holds the line",
  );
  assertJson(result.refusal, null, "a local game may be written");
});

Deno.test("dev-run: two sessions with different content at once", async () => {
  const opened = await Promise.allSettled([
    dev_open({ base: "icaro" }),
    dev_open(), // LibreQuake, the repository's data
  ]);
  const sessions = opened.filter((o) => o.status === "fulfilled")
    .map((o) => o.value);
  try {
    assertJson(
      opened.map((o) => o.status),
      ["fulfilled", "fulfilled"],
      "both opened: " +
        opened.map((o) => o.status === "rejected" ? o.reason.message : "")
          .join(" "),
    );
    const [base, libre] = sessions;
    await Promise.all([
      base.map(GD_BASE_MAPS.hub),
      libre.map(GD_MAPS.level),
    ]);
    const [a, b] = await Promise.all([
      base.eval(eval_read_state),
      libre.eval(eval_read_state),
    ]);
    assertJson(a.map, GD_BASE_MAPS.hub, "the base's map");
    assertJson(b.map, GD_MAPS.level, "LibreQuake's map");

    await assertRejects(
      () => base.map(GD_MAPS.level),
      /no map/,
      "the base has no LibreQuake map",
    );
    assertJson(
      (await base.eval(eval_read_state)).map,
      GD_BASE_MAPS.hub,
      "and the running game is left alone",
    );

    // lockstep runs no frames to slide the console away, so map puts it up
    const con = (lines?: number) =>
      base.eval(async (load, n) => {
        const { scrState } = await load("src/ui/screen_state.ts");
        if (n !== undefined) scrState.scrConCurrent = n;
        return scrState.scrConCurrent;
      }, lines);
    await con(240);
    await base.map(GD_BASE_MAPS.hub);
    assertJson(await con(), 0, "the console is up after map");

    // storage and cvars are each session's own
    await base.cmd("_cl_name first");
    assert((await libre.cmd("_cl_name")).includes("first") === false, "shared");
    assert((await base.cmd("_cl_name")).includes("first"), "not set");
    // nor does a session opened afterwards find it saved
    const later = await dev_open({ base: "icaro" });
    sessions.push(later);
    assert(
      (await later.cmd("_cl_name")).includes("first") === false,
      "saved across sessions",
    );
  } finally {
    await Promise.all(sessions.map((s) => s.close()));
  }
});

// sent as source, like any eval
const eval_read_state: Parameters<DevSession["eval"]>[0] = async (load) => {
  const { localServer } = await load("src/host/local_server.ts");
  return { map: localServer().name };
};

Deno.test("dev-run: a script URL or a network share is refused", async () => {
  for (
    const script of [
      "https://example.com/script.js",
      "http://127.0.0.1:8137/script.js",
      "file:///tmp/script.js",
      "data:text/javascript,export default () => 1",
      "jsr:@std/path",
      "npm:zod",
      "//host/share/script.js",
      "\\\\host\\share\\script.js",
    ]
  ) {
    await assertRejects(() => dev_run(script, ROOT), /local script/, script);
  }
  // a Windows drive is not a URL scheme: the file is looked for
  let error = null;
  try {
    dev_script_path("C:/no/such/script.js", ROOT);
  } catch (err) {
    error = err;
  }
  assert(error instanceof Deno.errors.NotFound, "drive path: " + error);
});

Deno.test("dev session: what open, load, dev and eval refuse", async () => {
  await assertRejects(
    () => dev_open({ backend: "nope" }),
    /no backend/,
    "unknown backend",
  );
  await assertRejects(
    () => dev_open({ base: "https://example.com/id1" }),
    /base is one of/,
    "a URL for a base",
  );
  await assertRejects(
    () => dev_open({ base: "icaro", game: "../x" }),
    /bad game directory/,
    "a path for a game",
  );
  await assertRejects(
    () => dev_open({ base: "icaro", renderer: "webgpu" }),
    /no option renderer/,
    "a browser option headless",
  );

  const s = await dev_open({ base: "icaro" });
  try {
    await s.map(GD_BASE_MAPS.hub);
    await assertRejects(
      () => s.eval((load) => load("https://example.com/x.js")),
      /not a URL/,
      "load of a URL",
    );
    await assertRejects(
      () => s.eval((load) => load("../outside.js")),
      /outside the repository/,
      "load above the root",
    );
    await assertRejects(
      () => s.dev("../../core/host", "Host_Frame"),
      /bad module name/,
      "dev outside apps/headless/dev",
    );
    await assertRejects(
      () => s.dev("guard", "toString"),
      /no function/,
      "dev of no export",
    );
    const local = 1;
    await assertRejects(
      () => s.eval(() => local),
      /local is not defined/,
      "a closure",
    );
    await assertRejects(
      () => s.step({ tics: 1.5 }),
      /whole number/,
      "half a tic",
    );
    assertJson(await s.eval((_load, n) => n * 2, 21), 42, "arg and result");
    assertJson(
      await s.eval((_load, o = {}) => o.x ?? "default"),
      "default",
      "no arg",
    );

    // the child, where eval runs, has no network, subprocesses or wider writes
    assertJson(
      await s.eval(() =>
        (["net", "run", "ffi", "write"] as const).filter((name) =>
          Deno.permissions.querySync({ name }).state === "granted"
        )
      ),
      [],
      "the child's permissions",
    );

    // all of console is logged, and none of it reaches the replies' pipe
    const mark = await s.mark();
    await s.eval(() => {
      console.log("said %s", "this");
      console.table([{ column: 1 }]);
      console.dir({ viaDir: 2 });
      console.warn("careful");
      console.trace("traced");
    });
    const printed = await s.log(mark);
    for (
      const [kind, part] of [
        ["console", "said this"],
        ["console", "column"],
        ["console", "viaDir"],
        ["warn", "careful"],
        ["error", "traced"],
      ]
    ) {
      assert(
        printed.some((e) => e.kind === kind && e.text.includes(part)),
        `the log lacks ${kind} "${part}": ${JSON.stringify(printed)}`,
      );
    }
  } finally {
    await s.close();
  }
});

Deno.test("dev guard: a write needs a local game with no guest", async () => {
  const s = await dev_open({ base: "icaro" });
  try {
    await assertRejects(
      () => s.eval(() => 1),
      /eval refused: this process runs no server/,
      "before a map",
    );
    await assertRejects(
      () => s.dev("guard", "devCheckWrite", "edit"),
      /edit refused/,
      "a dev write before a map",
    );

    await s.map(GD_BASE_MAPS.hub);
    await s.dev("guard", "devCheckWrite", "edit");
    await assertRejects(
      () => s.eval((load) => load("src/server/state.ts")),
      /runs in the server Worker/,
      "the page's server modules hold nothing",
    );
    // a guest, as a hosted room has: active, on an open socket of another
    // driver than the player's
    await s.serverEval(async (load) => {
      const { svs } = await load("src/server/state.ts");
      const { NetSocket } = await load("src/net/socket.ts");
      svs.clients[1].active = true;
      svs.clients[1].netconnection = Object.assign(new NetSocket(), {
        driver: 2,
      });
    });
    await assertRejects(
      () => s.eval(() => 1),
      /eval refused: client 1 is not the loopback one/,
      "with a guest",
    );
    await assertRejects(
      () => s.serverEval(() => 1),
      /eval refused: client 1 is not the loopback one/,
      "where the server runs",
    );
    assertJson(
      await s.dev("guard", "devWriteRefusal"),
      "client 1 is not the loopback one",
      "the reason",
    );
  } finally {
    await s.close();
  }
});

Deno.test("dev session: the play child's ops, with the tic count and hash, marked after a write", async () => {
  const s = await dev_open({ base: "icaro" });
  try {
    const start = { map: GD_BASE_MAPS.hub, skill: 1, seed: 7 };
    const first = await request(s, "start", start);
    assert(/^start /.test(first.text), "start's observation: " + first.text);
    assert(first.hash !== "", "a hash, from the server Worker");
    const walked = await request(s, "step", { tics: 36, buttons: "forward" });
    assertJson(walked.tic, first.tic + 36, "the tics since start");
    const seen = await request(s, "observe", {});
    assertJson(seen.written, undefined, "not written");
    assertJson(seen.hash, walked.hash, "observe doesn't advance");
    await assertRejects(
      () => request(s, "nosuch", {}),
      /unknown op "nosuch"/,
      "an op of neither table",
    );
    await assertRejects(
      () => request(s, "step", 1),
      /the arguments are one object/,
      "the positional form",
    );

    await s.eval(() => 1);
    assertJson((await request(s, "observe", {})).written, true, "after eval");

    // a seeded start again: the same game, no longer written
    const again = await request(s, "start", start);
    assertJson(again.written, undefined, "start begins a game unwritten");
    assertJson(again.hash, first.hash, "the same seed's hash");
    const walked_again = await request(s, "step", {
      tics: 36,
      buttons: "forward",
    });
    assertJson(walked_again.hash, walked.hash, "and after the same step");
  } finally {
    await s.close();
  }
});

Deno.test("dev session: a request that hangs ends the session", async () => {
  // Short, but well above the hub map load (under 1 s), even under --parallel
  // on a CI runner.
  const s = await dev_open({ base: "icaro", timeout: 5_000 });
  try {
    await s.map(GD_BASE_MAPS.hub);
    await assertRejects(
      () =>
        s.eval(() => {
          for (;;);
        }),
      /no reply after/,
      "an endless eval",
    );
    await assertRejects(() => s.mark(), /no reply after/, "and after it");
  } finally {
    await s.close();
  }
});

Deno.test("deno task dev-run runs a script with its own permissions", async () => {
  const task: string[] = JSON.parse(await Deno.readTextFile(ROOT + "deno.json"))
    .tasks["dev-run"].command.split(" ");
  assertJson(task.slice(0, 2), ["deno", "run"], "the task");
  assert(
    task.some((a) => a.startsWith("--allow-net")) === false,
    "the runner has no network",
  );
  const script = `export default async function ({ open }) {
    const s = await open({ base: "icaro" });
    await s.map("${GD_BASE_MAPS.hub}");
    return await s.cmd("echo done"); // left open: the runner closes it
  }`;
  await withScript(script, async (dir) => {
    const output = await new Deno.Command(Deno.execPath(), {
      args: [...task.slice(1), "script.js"],
      cwd: ROOT,
      env: { INIT_CWD: dir },
    }).output();
    const decoder = new TextDecoder();
    assert(output.success, decoder.decode(output.stderr));
    assertJson(decoder.decode(output.stdout), "done\n", "its output");
  });
});

Deno.test("dev-run: a game directory beside Icaro's base", async () => {
  const task: string[] = JSON.parse(await Deno.readTextFile(ROOT + "deno.json"))
    .tasks["dev-run"].command.split(" ");
  // the data folder holds only the game: the base is the session's own build
  const script = `export default async function ({ open }) {
    let missing = "";
    try {
      await open({ base: "icaro", game: "nosuch" });
    } catch (err) {
      missing = err.message;
    }
    const s = await open({ base: "icaro", game: "mygame" });
    await s.map("${GD_BASE_MAPS.hub}");
    return {
      missing,
      said: await s.cmd("exec mygame.cfg"),
      maps: await s.dev("files", "maps"),
    };
  }`;
  await withScript(script, async (dir) => {
    await Deno.mkdir(dir + "/data/icaro/mygame", { recursive: true });
    const cfg = new TextEncoder().encode("echo from mygame\n");
    await Deno.writeFile(
      dir + "/data/icaro/mygame/pak0.pak",
      Pak_Write([
        { name: "mygame.cfg", data: cfg },
        { name: "maps/mine.bsp", data: new Uint8Array(4) },
      ]),
    );
    const output = await new Deno.Command(Deno.execPath(), {
      args: [...task.slice(1), "script.js"],
      cwd: ROOT,
      env: { INIT_CWD: dir, ICARO_DATA: dir + "/data" },
    }).output();
    const decoder = new TextDecoder();
    assert(output.success, decoder.decode(output.stderr));
    const { missing, said, maps }: {
      missing: string;
      said: string;
      maps: { name: string; base: boolean }[];
    } = JSON.parse(
      decoder.decode(output.stdout),
    );
    assert(
      /icaro\/nosuch not found/.test(missing),
      "a missing game: " + missing,
    );
    assert(/^from mygame$/m.test(said), "the game's pak is mounted: " + said);
    // the tour tours a game's own maps, the ones not in the base
    assertJson(
      maps.filter((m) => m.base === false).map((m) => m.name),
      ["mine"],
      "the game's maps",
    );
  });
});

// THE IMPORT GRAPH

// What may never reach a dev tool: the page, the room server, the MCP
// server agents talk to (with its dev profile's tool module, which names the
// dev functions but runs them only in a dev child), and its play session child
const ROOTS = [
  "apps/web/src/main.ts",
  "apps/room-server/game_server.ts",
  "apps/headless/agent_mcp.ts",
  "apps/headless/mcp/session_child.ts",
];

// Dev files the roots reach, and files outside apps/headless/dev/ that name it in a
// string (an import() the graph can't follow)
function devLeaks(root: string): { reached: Set<string>; leaks: string[] } {
  const { files, edges } = analyse(root);
  const reached = new Set(ROOTS.filter((f) => files.includes(f)));
  // a Set's iteration visits what is added during it
  for (const from of reached) {
    for (const e of edges) if (e.from === from) reached.add(e.to);
  }

  const leaks = [...reached].filter((f) => f.startsWith("apps/headless/dev/"));
  for (const file of files) {
    if (file.startsWith("apps/headless/dev/")) continue;
    const text = Deno.readTextFileSync(root + "/" + file);
    if (
      /["'`][^"'`\n]*headless\/dev\/[^"'`\n]*["'`]/.test(text) ||
      (file.startsWith("apps/headless/") && /["'`]\.\/dev\//.test(text))
    ) {
      leaks.push("names it: " + file);
    }
  }
  return { reached, leaks: leaks.sort() };
}

Deno.test("dev tools: the game and the servers don't import apps/headless/dev/", () => {
  const { reached, leaks } = devLeaks(ROOT);
  // the walk goes through: from apps/web/src/main.ts's import() to the server code
  for (
    const file of [
      "apps/web/src/engine_start.ts",
      "src/host/startup.ts",
      "src/server/spawn.ts",
      "apps/headless/mcp/dev_tools.ts",
      "apps/headless/mcp/dev_calls.ts",
    ]
  ) {
    assert(reached.has(file), "the walk misses " + file);
  }
  assertJson(leaks, [], "apps/headless/dev/ is reachable");
});

Deno.test("dev tools: the import-graph check sees a leak", async () => {
  const dir = await Deno.makeTempDir({ prefix: "icaro-dev-graph-" });
  try {
    const write = async (path: string, text: string) => {
      const full = dir + "/" + path;
      await Deno.mkdir(full.slice(0, full.lastIndexOf("/")), {
        recursive: true,
      });
      await Deno.writeTextFile(full, text);
    };
    await write("apps/headless/dev/guard.ts", "export const a = 1;\n");
    await write("src/empty.ts", "export {};\n");
    await write("apps/headless/dev/edit.ts", "export const b = 1;\n");
    await write("apps/headless/a.js", 'import "./dev/guard.ts";\n');
    await write("apps/headless/b.js", 'export * from "./dev/edit.ts";\n');
    await write(
      "apps/web/src/main.ts",
      'await import("../../headless/a.js");\n',
    );
    await write(
      "apps/room-server/game_server.ts",
      'import "../headless/b.js";\n',
    );
    await write(
      "apps/room-server/other.js",
      "const m = `../headless/dev/${1}.ts`;\n",
    );

    assertJson(devLeaks(dir).leaks, [
      "apps/headless/dev/edit.ts",
      "apps/headless/dev/guard.ts",
      "names it: apps/headless/a.js",
      "names it: apps/headless/b.js",
      "names it: apps/room-server/other.js",
    ], "leaks");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
