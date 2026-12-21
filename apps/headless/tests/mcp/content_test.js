// apps/headless/mcp/content.ts: parsing agent_mcp.ts's content arguments, the
// names they refuse, the headless_init options they give, and, through
// agent_mcp.ts, the tool texts that follow them and a host started on
// LibreQuake. The commercial layouts are checked as paths only
// (headless_search_paths touches no file).

import {
  assert,
  assertRejects,
  assertThrows,
} from "../../../../tests/support/assert.ts";
import {
  AGENT_MCP_BASES,
  agent_mcp_headless_options,
  agent_mcp_parse_args,
} from "../../mcp/content.ts";
import { agent_mcp_set_content } from "../../agent_mcp.ts";
import { headlessSearchPaths } from "../../host.ts";
import { comSetContent } from "../../../../src/console/args.ts";
import { quakeContent } from "../../../../src/games/quake/content.ts";
import { quakeProducts } from "../../../../src/games/quake/products.ts";
import { URLCFG_BASE_DIRS } from "../../../../src/platform/browser/url_config.ts";
import { comGetLooseFileBasePaths } from "../../../../src/fs/game_files.ts";
import {
  GD_BASE_DIR,
  GD_DATA_DIR,
  GD_MAPS,
} from "../../../../src/platform/deno/game_data.ts";
import {
  mcp_connect,
  mcp_session,
} from "../../../../tests/support/agent_mcp_client.ts";

comSetContent(quakeContent);

function same(actual, expected, what) {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    what + ": " + JSON.stringify(actual),
  );
}

const DATA = GD_DATA_DIR;

// The search paths the host would mount for a command line
async function paths(args) {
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

// The tool texts a client sees on a new connection
async function texts() {
  const c = mcp_connect();
  try {
    const init = await c.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    const list = await c.request("tools/list", {});
    const start = list.result.tools.find((t) => t.name === "start");
    return {
      instructions: init.result.instructions,
      map: start.inputSchema.properties.map.description,
      cmd: list.result.tools.find((t) => t.name === "cmd").description,
    };
  } finally {
    await c.close();
  }
}

Deno.test("agent_mcp content: the tool texts name the content and its maps", async () => {
  try {
    agent_mcp_set_content(
      await agent_mcp_parse_args(["-base", "id1", "-rogue"]),
    );
    const other = await texts();
    assert(
      other.instructions.startsWith("Plays Quake (-base id1 -rogue) ") &&
        other.instructions.includes('start {map: "start"'),
      "instructions: " + other.instructions.slice(0, 300),
    );
    assert(other.map === "Map name, e.g. start (default)", other.map);
    for (const text of Object.values(other)) {
      assert(!text.includes("lq_"), "a LibreQuake map: " + text);
    }

    agent_mcp_set_content(
      await agent_mcp_parse_args(["-base", "librequake"]),
    );
    const lq = await texts();
    assert(
      lq.instructions.startsWith("Plays Quake (LibreQuake) ") &&
        lq.map.includes(GD_MAPS.level) && lq.cmd.includes(GD_MAPS.next),
      "LibreQuake texts: " + JSON.stringify(lq).slice(0, 300),
    );

    agent_mcp_set_content(await agent_mcp_parse_args(["-base", "icaro"]));
    const icaro = await texts();
    assert(
      icaro.instructions.startsWith("Plays Quake (-base icaro) ") &&
        icaro.cmd.includes("map next"),
      "Icaro texts: " + JSON.stringify(icaro).slice(0, 300),
    );
    for (const text of Object.values(icaro)) {
      assert(!text.includes("lq_"), "a LibreQuake map: " + text);
    }
  } finally {
    agent_mcp_set_content(await agent_mcp_parse_args([]));
  }
});

// The host runs once per process (and api.ts keeps a MessageChannel open),
// so this is the file's only engine test, and it runs last
Deno.test({
  name: "agent_mcp content: -base librequake starts a headless game",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const content = await agent_mcp_parse_args(["-base", "librequake"]);
    agent_mcp_set_content(content);
    const session = await mcp_session();
    try {
      const text = await session.call("start", { skill: 1 });
      assert(text.startsWith(GD_MAPS.level + " "), "observation: " + text);
    } finally {
      await session.close();
    }
    // Only a host given a base searches the data folder's id1/ too
    // (headless_init), so the arguments reached it
    assert(
      comGetLooseFileBasePaths().includes(DATA + "id1/"),
      "loose dirs: " + comGetLooseFileBasePaths(),
    );
    assertThrows(
      () => agent_mcp_set_content(content),
      /already loaded/,
      "content changed under a running engine",
    );
  },
});
