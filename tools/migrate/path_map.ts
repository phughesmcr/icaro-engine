// Origin: Icaro
//
// Writes tools/migrate/path_map.json: one row per file under src/, server/,
// lobby/, web/, gamedata/ and base/. Nothing is moved. Run:
//   deno run --allow-read=. --allow-write=tools/migrate/path_map.json tools/migrate/path_map.ts

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A planned move. `to` is null when the desktop archive deletes the file. */
export interface PathRow {
  from: string;
  to: string | null;
  reason: string;
  provisional?: true;
}

interface Rule {
  prefix: string;
  dir: string;
  reason: string;
  /** Basenames starting with one of these lose that prefix. */
  drop: string[];
}

/**
 * Longest matching prefix wins. A file keeps its basename, minus `drop`,
 * unless PROVISIONAL or NAME says otherwise.
 */
const RULES: Rule[] = [
  {
    prefix: "src/platform/desktop/",
    dir: "",
    reason: "Removed by the desktop archive. Not given a new home.",
    drop: [],
  },
  {
    prefix: "src/core/client/part_",
    dir: "src/fx/",
    reason: "Particle and decal simulation. The renderer only draws it.",
    drop: ["part_"],
  },
  {
    prefix: "src/core/server/pr_particles.ts",
    dir: "src/fx/",
    reason: "QuakeC particle builtins. They feed the effect simulation.",
    drop: ["pr_"],
  },
  {
    prefix: "src/render/r_part",
    dir: "src/fx/",
    reason: "Particle rendering data that belongs with the effect simulation.",
    drop: ["r_"],
  },
  {
    prefix: "src/core/client/pmove.ts",
    dir: "src/sim/",
    reason: "The one movement module. Today it is client-only.",
    drop: [],
  },
  {
    prefix: "src/core/common/nq_",
    dir: "src/sim/",
    reason: "NetQuake movement kernels shared by the server and prediction.",
    drop: [],
  },
  {
    prefix: "src/core/common/phys_cvars.ts",
    dir: "src/sim/",
    reason: "Movement cvars. They belong with the one movement module.",
    drop: [],
  },
  {
    prefix: "src/core/common/teleport_turn.ts",
    dir: "src/sim/",
    reason: "Teleport view-turn, shared by server physics and prediction.",
    drop: [],
  },
  {
    prefix: "src/core/common/v_roll.ts",
    dir: "src/sim/",
    reason: "Damage roll. Shared movement state, not a client view effect.",
    drop: [],
  },
  {
    prefix: "src/core/model/bsp_tree.ts",
    dir: "src/sim/",
    reason: "BSP trace. Collision, not model drawing.",
    drop: [],
  },
  {
    prefix: "src/core/model/bsp_geometry.ts",
    dir: "src/sim/",
    reason: "BSP clip hulls. Collision, not model drawing.",
    drop: [],
  },
  {
    prefix: "src/core/server/world.ts",
    dir: "src/sim/",
    reason: "The world and its area links. Shared by server and prediction.",
    drop: [],
  },
  {
    prefix: "src/core/server/world_state.ts",
    dir: "src/sim/",
    reason: "World state beside the world.",
    drop: [],
  },
  {
    prefix: "src/core/common/mathlib.ts",
    dir: "src/sim/",
    reason: "Shared vectors and angles.",
    drop: [],
  },
  {
    prefix: "src/core/common/link.ts",
    dir: "src/sim/",
    reason: "Area-node links for the world.",
    drop: [],
  },
  {
    prefix: "src/core/common/zone.ts",
    dir: "src/sim/",
    reason: "The hunk allocator.",
    drop: [],
  },
  {
    prefix: "src/core/common/worldspawn.ts",
    dir: "src/sim/",
    reason: "worldspawn keys the sim reads.",
    drop: [],
  },
  {
    prefix: "src/core/common/anorms.ts",
    dir: "src/render/model/",
    reason: "Alias-model normal table. Drawing data, not simulation.",
    drop: [],
  },
  {
    prefix: "src/core/progs/",
    dir: "src/vm/",
    reason: "The QuakeC VM. It imports no server code.",
    drop: ["pr_"],
  },
  {
    prefix: "src/core/server/progdefs.ts",
    dir: "src/vm/",
    reason: "The progs ABI. It belongs to the VM, not the session.",
    drop: [],
  },
  {
    prefix: "src/core/game/",
    dir: "src/game-api/",
    reason: "The game-module seam the TypeScript API grows from.",
    drop: [],
  },
  {
    prefix: "src/core/server/",
    dir: "src/server/",
    reason: "The session, the entity encoder and the physics drivers.",
    drop: ["sv_", "pr_"],
  },
  {
    prefix: "src/core/client/",
    dir: "src/client/",
    reason: "The client session: parse, demo, prediction, view and CSQC.",
    drop: ["cl_"],
  },
  {
    prefix: "src/core/pak/",
    dir: "src/fs/",
    reason: "Pak and the virtual file system.",
    drop: ["pak_"],
  },
  {
    prefix: "src/core/common/path.ts",
    dir: "src/fs/",
    reason: "Virtual paths. They belong with the file system.",
    drop: [],
  },
  {
    prefix: "src/core/model/bspfile.ts",
    dir: "src/fs/",
    reason: "BSP file format.",
    drop: [],
  },
  {
    prefix: "src/core/model/bsp_bspx.ts",
    dir: "src/fs/",
    reason: "BSPX lumps. A file format.",
    drop: [],
  },
  {
    prefix: "src/core/model/bsp_external.ts",
    dir: "src/fs/",
    reason: "External BSP lumps. A file format.",
    drop: [],
  },
  {
    prefix: "src/core/draw/wad.ts",
    dir: "src/fs/",
    reason: "WAD image archive. A file format.",
    drop: [],
  },
  {
    prefix: "src/core/keys/",
    dir: "src/console/keys/",
    reason: "Key bindings. They sit with the console.",
    drop: ["key_"],
  },
  {
    prefix: "src/core/console/",
    dir: "src/console/",
    reason: "Commands, cvars and the console buffer.",
    drop: ["con_"],
  },
  {
    prefix: "src/core/common/com_args",
    dir: "src/console/",
    reason: "Command-line arguments. They are console input.",
    drop: ["com_"],
  },
  {
    prefix: "src/core/common/con_print.ts",
    dir: "src/console/",
    reason: "The print path into the console.",
    drop: ["con_"],
  },
  {
    prefix: "src/games/shared/menu/",
    dir: "src/ui/menu/",
    reason: "The menu toolkit. A game draws with it; it does not own it.",
    drop: ["menu_"],
  },
  {
    prefix: "src/core/draw/con_",
    dir: "src/ui/",
    reason: "Console drawing. The UI, not the renderer.",
    drop: [],
  },
  {
    prefix: "src/core/draw/",
    dir: "src/ui/",
    reason: "2D pictures, the screen and the command list.",
    drop: ["gl_", "scr_"],
  },
  {
    prefix: "src/core/sound/",
    dir: "src/audio/",
    reason: "The mixer. The WebAudio device stays behind the output port.",
    drop: ["snd_"],
  },
  {
    prefix: "src/core/net/",
    dir: "src/net/",
    reason: "The netchan.",
    drop: ["net_"],
  },
  {
    prefix: "src/platform/net/",
    dir: "src/net/",
    reason: "Framing and the channel. Drivers stay under platform/browser.",
    drop: ["net_"],
  },
  {
    prefix: "src/core/common/protocol_defs.ts",
    dir: "src/net/",
    reason: "Protocol numbers shared by the client, the room and the lobby.",
    drop: [],
  },
  {
    prefix: "src/core/common/msg",
    dir: "src/net/",
    reason: "The packet reader and writer.",
    drop: [],
  },
  {
    prefix: "src/core/common/sizebuf.ts",
    dir: "src/net/",
    reason: "The packet buffer.",
    drop: [],
  },
  {
    prefix: "src/core/common/crc.ts",
    dir: "src/net/",
    reason: "NetQuake checksums.",
    drop: [],
  },
  {
    prefix: "src/core/common/digest.ts",
    dir: "src/net/",
    reason: "Content digests on the wire.",
    drop: [],
  },
  {
    prefix: "src/core/common/mdfour.ts",
    dir: "src/net/",
    reason: "MD4, used by the protocol.",
    drop: [],
  },
  {
    prefix: "src/core/model/",
    dir: "src/render/model/",
    reason: "Model loaders the renderer consumes.",
    drop: ["mod_"],
  },
  {
    prefix: "src/render/",
    dir: "src/render/",
    reason: "The Three.js backend.",
    drop: ["gl_", "r_"],
  },
  {
    prefix: "src/platform/browser/",
    dir: "src/platform/browser/",
    reason: "A browser driver.",
    drop: [],
  },
  {
    prefix: "src/platform/ports/",
    dir: "src/platform/ports/",
    reason: "Port types. Stage 6 moves each one next to its consumer.",
    drop: [],
  },
  {
    prefix: "src/platform/",
    dir: "src/platform/",
    reason:
      "Shared by the browser and Deno. The target tree has no third platform folder.",
    drop: [],
  },
  {
    prefix: "src/games/",
    dir: "src/games/",
    reason: "A game. It registers at runtime and owns its content rules.",
    drop: ["cl_"],
  },
  {
    prefix: "src/core/agent/",
    dir: "src/sim/agent/",
    reason:
      "Navigation and observation on the world. The target tree has no agent folder.",
    drop: [],
  },
  {
    prefix: "src/core/host/",
    dir: "src/server/",
    reason:
      "The host frame. It runs the client and the server; the folder is the server side of that.",
    drop: ["host_"],
  },
  {
    prefix: "src/core/common/",
    dir: "src/sim/",
    reason: "Shared deterministic code that is not a protocol or a console.",
    drop: ["com_"],
  },
  {
    prefix: "src/app/dev/",
    dir: "apps/headless/dev/",
    reason:
      "The agent harness. Engine-side only, and the headless app is what runs it.",
    drop: [],
  },
  {
    prefix: "src/app/headless_host.ts",
    dir: "apps/headless/",
    reason: "The headless composition root.",
    drop: [],
  },
  {
    prefix: "src/app/",
    dir: "apps/web/",
    reason:
      "The page's composition: the entry, the launcher and the page workers.",
    drop: [],
  },
  {
    prefix: "server/agent_mcp",
    dir: "apps/headless/",
    reason: "The MCP server. It is the headless harness, not the room.",
    drop: [],
  },
  {
    prefix: "server/tests/agent_mcp",
    dir: "apps/headless/tests/",
    reason: "Tests of the MCP server, beside the harness.",
    drop: [],
  },
  {
    prefix: "server/",
    dir: "apps/room-server/",
    reason: "The Deno room host.",
    drop: [],
  },
  {
    prefix: "lobby/",
    dir: "apps/lobby/",
    reason: "One lobby core, with the Durable Object adapter beside it.",
    drop: [],
  },
  {
    prefix: "web/worker/",
    dir: "apps/edge/client/",
    reason: "The client Worker.",
    drop: [],
  },
  {
    prefix: "web/librequake_worker/",
    dir: "apps/edge/librequake/",
    reason: "The LibreQuake Worker.",
    drop: [],
  },
  {
    prefix: "web/build/",
    dir: "tools/client-build/",
    reason: "The bundler. It is tooling, not the page.",
    drop: [],
  },
  {
    prefix: "web/tests/",
    dir: "apps/web/tests/",
    reason: "Tests of the page and the bundle, beside the page.",
    drop: [],
  },
  {
    prefix: "web/",
    dir: "apps/web/",
    reason: "The page: index, service worker, manifest and static files.",
    drop: [],
  },
  {
    prefix: "gamedata/",
    dir: "tools/gamedata/",
    reason:
      "The data folder and fetch. Tooling, not an app and not the engine.",
    drop: [],
  },
  {
    prefix: "base/",
    dir: "content/base/",
    reason: "Icaro's own content.",
    drop: [],
  },
];

/**
 * God modules, and files over about 1,500 lines that do more than one job.
 * They keep their basename. Stage 3 splits them and then names the pieces.
 */
const PROVISIONAL: Record<string, string> = {
  "src/core/client/cl_parse.ts":
    "Parses every server message. Stage 3 splits it. The name is provisional.",
  "src/core/server/sv_main.ts":
    "Session, datagrams and connection. Stage 3 splits it. The name is provisional.",
  "src/core/host/host_cmd.ts":
    "The host command list, many commands in one file. Stage 3 splits it. The name is provisional.",
  "src/core/net/net_main.ts":
    "Drivers, the loopback and the socket in one file. Stage 3 splits it. The name is provisional.",
  "src/core/client/cl_main.ts":
    "Connection, the frame and client state. More than one job. The name is provisional.",
  "src/core/client/cl_csqc.ts":
    "CSQC load plus the client builtin table and the HUD calls. The name is provisional.",
  "src/core/client/cl_pred.ts":
    "Prediction, entity interpolation and a slice of parsing. The name is provisional.",
  "src/core/server/pr_cmds.ts":
    "The server builtin groups in one file. The name is provisional.",
  "src/core/server/sv_phys.ts":
    "Push, toss, step and the client physics. The name is provisional.",
  "src/core/progs/pr_builtins.ts":
    "VM builtins of several kinds. The name is provisional.",
  "src/render/gl_rmain.ts":
    "Scene setup and several draw passes. The name is provisional.",
  "src/platform/browser/in_web.ts":
    "Keyboard, mouse and gamepad in one driver. The name is provisional.",
  "src/core/draw/gl_screen.ts":
    "Refdef, console, centre print, loading plaque and prompts. The name is provisional.",
  "src/core/host/host.ts":
    "The host frame, errors and bringing the local client and server up. The name is provisional.",
};

/**
 * Whole destination, when the directory rule puts the file in the wrong
 * place. The reason stays the rule's, unless REASON has one.
 */
const DEST: Record<string, string> = {
  "src/core/host/local_client.ts": "src/client/local_client.ts",
  "src/core/host/client_host.ts": "src/client/client_setup.ts",
  "src/core/host/host_error.ts": "src/server/host_error.ts",
  "src/core/host/host_state.ts": "src/server/host_state.ts",
  "src/core/common/loc.ts": "src/ui/loc.ts",
  "src/core/common/loc_store.ts": "src/ui/loc_store.ts",
  "src/core/common/wordwrap.ts": "src/ui/wordwrap.ts",
  "src/core/common/unicode_translit.ts": "src/console/unicode_translit.ts",
  "src/core/common/parse_state.ts": "src/sim/text_parse_state.ts",
  "src/core/model/kex_nav.ts": "src/sim/kex_nav.ts",
};

const REASON: Record<string, string> = {
  "src/core/host/local_client.ts":
    "The local client. It is client code that the host starts.",
  "src/core/host/client_host.ts":
    "Client bring-up. It is client code that the host starts.",
  "src/core/common/loc.ts": "Localisation strings. UI text, not simulation.",
  "src/core/common/loc_store.ts":
    "Localisation storage. UI text, not simulation.",
  "src/core/common/wordwrap.ts": "Wrapping for console and menu text.",
  "src/core/common/unicode_translit.ts":
    "Console transliteration of names the player types.",
  "src/core/common/parse_state.ts": "State for the shared text parser.",
  "src/core/model/kex_nav.ts":
    "A KEX nav mesh. The agent walks it; the renderer does not draw it.",
  "src/core/host/host_error.ts": "Host errors. `error.ts` would not say whose.",
  "src/core/host/host_state.ts": "Host state. `state.ts` would not say whose.",
};

/** Basename replacements where dropping a prefix is the wrong job name. */
const NAME: Record<string, string> = {
  "src/core/client/pmove.ts": "pmove.ts",
  "src/core/sound/snd_dma.ts": "output.ts",
  "src/core/server/sv_user.ts": "client_command.ts",
  "src/core/server/sv_move.ts": "walk_move.ts",
  "src/core/common/parse.ts": "text_parse.ts",
  "src/core/common/common.ts": "common.ts",
  "src/core/draw/render.ts": "refresh.ts",
  "src/core/draw/render_port.ts": "render_port.ts",
  "src/core/draw/r_bind.ts": "bind.ts",
  "src/render/glquake.ts": "backend.ts",
  "src/games/quake/cl_game.ts": "client.ts",
  "src/games/icaro/cl_game.ts": "client.ts",
  "src/games/shared/cl_tent.ts": "temp_entities.ts",
  "src/games/quake/quakedef.ts": "constants.ts",
  "src/games/quake/sbar.ts": "status_bar.ts",
  "src/games/quake/sbar2.ts": "status_bar_alt.ts",
  "src/games/quake/sbar_common.ts": "status_bar_common.ts",
  "src/games/quake/sbar_state.ts": "status_bar_state.ts",
  "src/games/quake/gl_screen_hud.ts": "status_hud.ts",
  "src/core/host/local_server.ts": "local_server.ts",
  "src/core/host/server_context.ts": "context.ts",
  "src/app/headless_host.ts": "host.ts",
};

const ROOTS = ["src", "server", "lobby", "web", "gamedata", "base"];

/** Every file under the mapped roots, repo-relative, `/` separated. */
export function mappedFiles(root = "."): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist" || name.startsWith(".")) {
        continue;
      }
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      out.push(path.split("\\").join("/").replace(/^\.\//, ""));
    }
  };
  for (const dir of ROOTS) walk(join(root, dir));
  out.sort();
  return out;
}

function ruleFor(path: string): Rule {
  let best: Rule | null = null;
  for (const rule of RULES) {
    if (path.startsWith(rule.prefix) === false) continue;
    if (best === null || rule.prefix.length > best.prefix.length) best = rule;
  }
  if (best === null) {
    throw new Error("no rule for " + path);
  }
  return best;
}

function basenameOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? path : path.slice(slash + 1);
}

function jobBasename(path: string, rule: Rule): string {
  const named = NAME[path];
  if (named !== undefined) return named;
  let base = basenameOf(path);
  for (const prefix of rule.drop) {
    if (base.startsWith(prefix)) {
      base = base.slice(prefix.length);
      break;
    }
  }
  if (base.length === 0) {
    throw new Error("empty name for " + path);
  }
  return base;
}

/** One row for every mapped file. Sorted by target, then by source. */
export function pathRows(root = "."): PathRow[] {
  const rows: PathRow[] = [];
  for (const from of mappedFiles(root)) {
    if (from.startsWith("src/platform/desktop/")) {
      rows.push({
        from,
        to: null,
        reason: "Removed by the desktop archive. Not given a new home.",
      });
      continue;
    }
    const rule = ruleFor(from);
    const why = PROVISIONAL[from];
    const forced = DEST[from];
    let to: string;
    if (forced !== undefined) {
      to = forced;
    } else {
      const base = why !== undefined ?
        basenameOf(from) :
        jobBasename(from, rule);
      if (rule.prefix.endsWith("/") && why === undefined) {
        const rel = from.slice(rule.prefix.length);
        const slash = rel.lastIndexOf("/");
        const sub = slash === -1 ? "" : rel.slice(0, slash + 1);
        to = rule.dir + sub + base;
      } else if (rule.prefix.endsWith("/") && why !== undefined) {
        to = rule.dir + from.slice(rule.prefix.length);
      } else {
        to = rule.dir + base;
      }
    }
    const row: PathRow = {
      from,
      to,
      reason: why ?? REASON[from] ?? rule.reason,
    };
    if (why !== undefined) row.provisional = true;
    rows.push(row);
  }
  rows.sort((a, b) => {
    const at = a.to ?? "\uffff";
    const bt = b.to ?? "\uffff";
    if (at < bt) return -1;
    if (at > bt) return 1;
    if (a.from < b.from) return -1;
    if (a.from > b.from) return 1;
    return 0;
  });
  const seen = new Map<string, string>();
  for (const row of rows) {
    if (row.to === null) continue;
    const prev = seen.get(row.to);
    if (prev !== undefined) {
      throw new Error(`${row.to} is both ${prev} and ${row.from}`);
    }
    seen.set(row.to, row.from);
  }
  return rows;
}

function main(): void {
  const rows = pathRows();
  const json = JSON.stringify(rows, null, 2) + "\n";
  writeFileSync(new URL("./path_map.json", import.meta.url), json);
  const provisional = rows.filter((row) => row.provisional === true).length;
  const removed = rows.filter((row) => row.to === null).length;
  console.log(
    `${rows.length} rows, ${provisional} provisional, ${removed} removed`,
  );
}

if (import.meta.main) main();

/** The committed JSON, so a test can check the generator still matches it. */
export function committedMap(): PathRow[] {
  const text = readFileSync(
    new URL("./path_map.json", import.meta.url),
    "utf8",
  );
  return JSON.parse(text) as PathRow[];
}
