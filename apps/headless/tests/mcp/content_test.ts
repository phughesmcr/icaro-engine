// apps/headless/mcp/content.ts: parsing the content arguments (agent_mcp.ts's
// open, the session child's open), the names they refuse, the headless_init
// options they give, and, through agent_mcp.ts, the open result that names
// them and a session child started on LibreQuake (so --allow-run=deno). The
// commercial layouts are checked as paths only (headless_search_paths touches
// no file).

import { assert, assertRejects } from "../../../../tests/support/assert.ts";
import {
  AGENT_MCP_BASES,
  agent_mcp_headless_options,
  agent_mcp_parse_args,
} from "../../mcp/content.ts";
import { headlessSearchPaths } from "../../host.ts";
import { comSetContent } from "../../../../src/console/args.ts";
import { quakeContent } from "../../../../src/games/quake/content.ts";
import { quakeProducts } from "../../../../src/games/quake/products.ts";
import { URLCFG_BASE_DIRS } from "../../../../src/platform/browser/url_config.ts";
import {
  GD_BASE_DIR,
  GD_DATA_DIR,
  GD_MAPS,
} from "../../../../src/platform/deno/game_data.ts";
import {
  mcp_client,
  mcp_session,
  type ToolArguments,
} from "../../../../tests/support/agent_mcp_client.ts";

comSetContent(quakeContent);

function same(actual: unknown, expected: unknown, what: string) {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    what + ": " + JSON.stringify(actual),
  );
}

const DATA = GD_DATA_DIR;

// The search paths the host would mount for a command line
async function paths(args: string[]) {
  return headlessSearchPaths(
    agent_mcp_headless_options(await agent_mcp_parse_args(args)),
  );
}

Deno.test("agent_mcp content: no arguments are the repository's data", async () => {
  const content = await agent_mcp_parse_args([]);
  same(content, { base: null, argv: [], gamedirs: [] }, "content");
  same(await paths([]), headlessSearchPaths(), "paths");
});

Deno.test("agent_mcp content: game flags and directory names", async () => {
  same(
    await agent_mcp_parse_args([
      "-game",
      "mg1",
      "-hipnotic",
      "-gamedir",
      "ad",
      "-base",
      "rerelease",
      "-rogue",
      "-quoth",
      "-gamedir",
      "my_mod-2",
      "-game",
      "dopa",
    ]),
    {
      base: "rerelease",
      argv: ["-game", "mg1", "-hipnotic", "-rogue", "-quoth", "-game", "dopa"],
      gamedirs: ["ad", "my_mod-2"],
    },
    "content",
  );
});

Deno.test("agent_mcp content: bad arguments throw", async () => {
  const bad = [
    ["-base"],
    ["-base", "static"],
    ["-base", "../id1"],
    ["-base", "toString"],
    ["-base", "id1", "-base", "id1"],
    ["-nomonsters"],
    ["hipnotic"],
    ["-pak", "x.pak"],
  ];
  const names = [
    "..",
    ".",
    "../x",
    "a/b",
    "a\\b",
    "/etc",
    "c:",
    ".hidden",
    "-hipnotic",
    "",
    "id1",
    "ID1",
    "rerelease",
    "librequake",
    "x".repeat(33),
  ];
  for (const flag of ["-game", "-gamedir"]) {
    bad.push([flag]);
    for (const name of names) bad.push([flag, name]);
  }
  // each refusal names the argument it refused
  for (const args of bad) {
    await assertRejects(
      () => agent_mcp_parse_args(args),
      new RegExp(args[0]),
      "accepted " + JSON.stringify(args),
    );
  }
});

Deno.test("agent_mcp content: -base names are the browser's ?base=", () => {
  same(
    [...AGENT_MCP_BASES].sort(),
    [
      "id1",
      ...Object.keys(URLCFG_BASE_DIRS),
      ...Object.keys(quakeProducts.baseDirs),
    ].sort(),
    "bases",
  );
});

Deno.test("agent_mcp content: each base's directories are in the data folder", async () => {
  const lq = await paths(["-base", "librequake"]);
  same(lq.pak, GD_BASE_DIR + "id1/pak0.pak", "librequake pak");
  same(lq.pakSequence, true, "librequake sequence");

  const kex = await paths(["-base", "rerelease", "-game", "mg1"]);
  same(kex.pak, DATA + "rerelease/id1/pak0.pak", "rerelease pak");
  same(kex.gameDirs, [DATA + "rerelease/mg1"], "rerelease -game");

  // id's data is <data>/id1 (C's layout), game directories <data>/<name>
  const id = await paths(["-base", "id1", "-hipnotic", "-gamedir", "ad"]);
  same(id.pak, DATA + "id1/pak0.pak", "id1 pak");
  same(id.pakSequence, true, "id1 sequence");
  same(id.gameDirs, [DATA + "hipnotic", DATA + "ad"], "id1 games");
  same(id.argv, ["quake", "-hipnotic"], "id1 argv");

  // -gamedir is <data>/<name> whatever the base; -game is the basedir's
  const mixed = await paths(["-game", "a", "-gamedir", "b"]);
  same(mixed.gameDirs, [GD_BASE_DIR + "a", DATA + "b"], "default base");
});

// open's reply, which names the session's content and its maps; the
// session is a stub, so no engine starts
async function opened(args: ToolArguments) {
  const stub = () =>
    Promise.resolve({
      ended: null,
      request: () => Promise.reject(new Error("a stub")),
      close: () => Promise.resolve(),
      kill: () => {},
      cancel: () => {},
    });
  const c = await mcp_client({ open: stub });
  try {
    return await c.call("open", args);
  } finally {
    await c.close();
  }
}

Deno.test("agent_mcp content: open names the content and its maps", async () => {
  const other = await opened({ base: "id1", game: ["rogue"] });
  assert(
    other.startsWith(
      "session s1: Quake (-base id1 -rogue), start map start.",
    ) &&
      other.includes('map: "start"'),
    "id1: " + other,
  );
  assert(!other.includes("lq_"), "a LibreQuake map: " + other);

  const lq = await opened({ base: "librequake" });
  assert(
    lq.startsWith(
      "session s1: Quake (LibreQuake), start map " + GD_MAPS.level +
        ", then " + GD_MAPS.next + ".",
    ),
    "LibreQuake: " + lq,
  );

  const icaro = await opened({ base: "icaro" });
  assert(
    icaro.startsWith("session s1: Quake (-base icaro), start map ") &&
      icaro.includes(", then next."),
    "Icaro: " + icaro,
  );
  assert(!icaro.includes("lq_"), "a LibreQuake map: " + icaro);

  // game and gamedir are -game and -gamedir, the mission packs their flags
  const mixed = await opened({
    base: "id1",
    game: ["hipnotic", "ad"],
    gamedir: ["mine"],
  });
  assert(
    mixed.startsWith(
      "session s1: Quake (-base id1 -hipnotic -game ad -gamedir mine)",
    ),
    "mixed: " + mixed,
  );
});

Deno.test("agent_mcp content: open refuses names, in the server", async () => {
  for (
    const args of [
      { game: ["../x"] },
      { game: ["id1/sub"] },
      { gamedir: [""] },
      { gamedir: [".."] },
    ]
  ) {
    const c = await mcp_client({
      open: () => {
        throw new Error("opened " + JSON.stringify(args));
      },
    });
    try {
      const r = await c.raw("open", args);
      assert(
        r.isError === true && r.content[0].text.startsWith("error: open: "),
        JSON.stringify(args) + ": " + JSON.stringify(r),
      );
    } finally {
      await c.close();
    }
  }
});

// A session child on a base: only a host given a base searches the data
// folder's id1/ too (headless_init), so the content reached the child
Deno.test({
  name: "agent_mcp content: open {base: librequake} starts a headless game",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const session = await mcp_session({ content: { base: "librequake" } });
    try {
      const text = await session.call("start", { skill: 1 });
      assert(text.startsWith(GD_MAPS.level + " "), "observation: " + text);
      const path = await session.call("cmd", { text: "path" });
      assert(path.includes(DATA + "id1"), "search paths: " + path);
    } finally {
      await session.close();
    }
  },
});
