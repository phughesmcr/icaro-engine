// Origin: Icaro
//
// Content resolution for the MCP servers: which base, game directories and
// data a run mounts, as headlessInit's options. apps/headless/agent_mcp.ts
// takes it from its process arguments, tools/dev/headless_child.ts from
// open's options. Web-only addition: no C counterpart.
//
// No engine state and no SDK: sys.ts loads only when a name is checked, so a
// server can send console output elsewhere before the engine loads.

import {
  GD_BASE_DIR,
  GD_BASE_MAPS,
  GD_DATA_DIR,
  GD_ICARO_DIR,
  GD_MAPS,
  GD_TITLE,
} from "../../../src/platform/deno/game_data.ts";

export const MISSION_PACK_FLAGS = ["-rogue", "-hipnotic", "-quoth"];

// -base names: apps/web/src/main.ts's ?base= (baseDirs in
// src/games/quake/products.ts, URLCFG_BASE_DIRS in
// src/platform/browser/url_config.ts, and id1;
// apps/headless/tests/mcp/content_test.js checks that they agree)
export const AGENT_MCP_BASES = [
  "id1",
  "rerelease",
  "librequake",
  "icaro",
] as const;
type Base = typeof AGENT_MCP_BASES[number];

/** The content a run mounts */
export type AgentMcpContent = {
  base: Base | null; // null: the repository's data (src/platform/deno/game_data.ts)
  argv: string[]; // the engine's game flags: -hipnotic, -game <dir>...
  gamedirs: string[]; // -gamedir names: <data>/<name>
};

export const AGENT_MCP_USAGE = `arguments: [-base ${
  AGENT_MCP_BASES.join("|")
}] [-rogue] [-hipnotic] [-quoth] [-game <name>]... [-gamedir <name>]...`;

/**
 * Parses the server's command line. Throws on anything it doesn't know.
 *
 * -base <name>: the data, as the browser's ?base=. id1 is id's own data,
 *   <data>/id1/, with game directories in <data>. rerelease and librequake are
 *   <data>/<name>, holding id1/ and the game directories, and so is icaro
 *   (Icaro's own base, `deno task base-build`), whose own game directory is
 *   icaro/ in place of id1/. Without -base, the
 *   repository's data (src/platform/deno/game_data.ts).
 * -rogue, -hipnotic, -quoth, -game <name>: common.c COM_InitFilesystem's game
 *   directories, <basedir>/<name>, with their mission-pack flags.
 * -gamedir <name>: mounts <data>/<name> over those, whatever the base
 *   (headlessInit's gameDirs). It sets no mission-pack flags.
 *
 * A <name> must pass sys.ts comGameDirIsValid, so no argument can name a
 * path.
 */
export async function agent_mcp_parse_args(
  args: string[],
): Promise<AgentMcpContent> {
  const { comGameDirIsValid } = await import("../../../src/platform/sys.ts");
  const content: AgentMcpContent = { base: null, argv: [], gamedirs: [] };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (MISSION_PACK_FLAGS.includes(arg)) {
      content.argv.push(arg);
    } else if (arg === "-base") {
      const name = args[++i];
      const base = AGENT_MCP_BASES.find((b) => b === name);
      if (base === undefined) {
        throw new Error(
          "-base takes " + AGENT_MCP_BASES.join(", ") + ", not " +
            JSON.stringify(name ?? ""),
        );
      }
      if (content.base !== null) throw new Error("-base is given twice");
      content.base = base;
    } else if (arg === "-game" || arg === "-gamedir") {
      const name = args[++i];
      if (name === undefined || comGameDirIsValid(name) === false) {
        throw new Error(
          arg + " takes a game directory name, not " +
            JSON.stringify(name ?? ""),
        );
      }
      if (arg === "-game") content.argv.push(arg, name);
      else content.gamedirs.push(name);
    } else {
      throw new Error("unknown argument " + JSON.stringify(arg));
    }
  }

  return content;
}

/** headlessInit's options for content; <data> is the game data folder. */
export function agent_mcp_headless_options(content: AgentMcpContent) {
  const data_dir = GD_DATA_DIR.slice(0, -1);
  const opts: {
    base?: string;
    pak?: string;
    pakSequence?: boolean;
    argv: string[];
    gameDirs: string[];
  } = {
    argv: content.argv.slice(),
    gameDirs: content.gamedirs.map((name) => data_dir + "/" + name),
  };

  if (content.base === "librequake") {
    opts.base = GD_BASE_DIR;
  } else if (content.base === "rerelease") {
    opts.base = data_dir + "/rerelease";
  } else if (content.base === "id1") {
    opts.base = data_dir;
  } else if (content.base === "icaro") {
    opts.base = GD_ICARO_DIR;
  }

  return opts;
}

// Whether content is the repository's data alone, whose maps GD_MAPS names
function is_repository_data(content: AgentMcpContent): boolean {
  return (content.base === null || content.base === "librequake") &&
    content.argv.length === 0 && content.gamedirs.length === 0;
}

/**
 * What the tool texts call the content, and the maps they name. Other data
 * has its own maps: every id game and most mods have a start map.
 */
export function agent_mcp_content_names(content: AgentMcpContent) {
  if (is_repository_data(content)) {
    return { title: GD_TITLE, level: GD_MAPS.level, next: GD_MAPS.next };
  }
  if (
    content.base === "icaro" && content.argv.length === 0 &&
    content.gamedirs.length === 0
  ) {
    return {
      title: "-base icaro",
      level: GD_BASE_MAPS.hub,
      next: GD_BASE_MAPS.next,
    };
  }
  const words = [
    "-base " + (content.base ?? "librequake"),
    ...content.argv,
    ...content.gamedirs.map((name) => "-gamedir " + name),
  ];
  return { title: words.join(" "), level: "start", next: "start" };
}
