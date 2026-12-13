// Origin: Icaro
//
// Writes tools/migrate/path_map.json: one row per tracked file under src/,
// server/, lobby/, web/, gamedata/ and base/. Nothing is moved. Run:
//   deno run --allow-read --allow-run=git,deno --allow-write tools/migrate/path_map.ts

import { resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { type BadEdge, checkEdges, sourceGraph, SPLITS } from "./graph.ts";

/** A planned move. `to` is null when a file is deleted rather than moved. */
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
 * unless it is provisional, or NAME or DEST says otherwise.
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
    prefix: "src/core/client/cl_csqc_",
    dir: "src/client/csqc/",
    reason: "Client-side QuakeC. The folder is the review's client/csqc/.",
    drop: ["cl_csqc_"],
  },
  {
    prefix: "src/core/client/pmove.ts",
    dir: "src/sim/",
    reason: "The one movement module. Today it is client-only.",
    drop: [],
  },
  {
    prefix: "src/core/client/",
    dir: "src/client/",
    reason: "The client session.",
    drop: ["cl_"],
  },
  {
    prefix: "src/core/server/world_state.ts",
    dir: "src/sim/",
    reason:
      "The area links' types and what the world queries read of their owner.",
    drop: [],
  },
  {
    prefix: "src/core/server/",
    dir: "src/server/",
    reason: "The session, the entity encoder and the physics drivers.",
    drop: ["sv_", "pr_"],
  },
  {
    prefix: "src/core/progs/",
    dir: "src/vm/",
    reason: "The QuakeC VM. It imports no server code.",
    drop: ["pr_"],
  },
  {
    prefix: "src/core/game/",
    dir: "src/game-api/",
    reason: "The game-module seam the TypeScript API grows from.",
    drop: [],
  },
  {
    prefix: "src/core/host/",
    dir: "src/host/",
    reason:
      "Engine-wide ports and wiring. The VM, the simulation, the client, the console and the UI import them, so they are not under server/.",
    drop: ["host_"],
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
    prefix: "src/core/draw/",
    dir: "src/ui/",
    reason: "2D drawing. The screen layout lives in ui/.",
    drop: ["gl_", "scr_"],
  },
  {
    prefix: "src/core/sound/",
    dir: "src/audio/",
    reason: "The mixer. The WebAudio device stays in platform/browser.",
    drop: ["snd_"],
  },
  {
    prefix: "src/core/net/",
    dir: "src/net/",
    reason: "The netchan.",
    drop: ["net_"],
  },
  {
    prefix: "src/core/pak/",
    dir: "src/fs/",
    reason: "Pak and the virtual file system.",
    drop: ["pak_"],
  },
  {
    prefix: "src/core/model/",
    dir: "src/sim/model/",
    reason:
      "Model loading and the data the server and the world read. GPU upload stays in render/. The room server imports these, so they are not under render/.",
    drop: ["mod_"],
  },
  {
    prefix: "src/core/agent/",
    dir: "apps/headless/agent/",
    reason:
      "The agent harness, by the owner's decision. The room server does not load it; the page's entry imports it.",
    drop: ["agent_"],
  },
  {
    prefix: "src/core/common/com_args",
    dir: "src/console/",
    reason: "Command-line arguments. They are console input.",
    drop: ["com_"],
  },
  {
    prefix: "src/core/common/msg",
    dir: "src/net/",
    reason: "The packet reader and writer.",
    drop: [],
  },
  {
    prefix: "src/core/common/",
    dir: "src/sim/",
    reason:
      "Shared deterministic code that is not a protocol, a hash or a console.",
    drop: [],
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
    drop: ["net_", "gl_", "vid_", "sys_"],
  },
  {
    prefix: "src/platform/net/",
    dir: "src/net/",
    reason:
      "Framing and the channel. Browser transports stay under platform/browser.",
    drop: ["net_"],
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
    prefix: "src/games/shared/menu/",
    dir: "src/ui/menu/",
    reason: "The menu toolkit. A game draws with it; it does not own it.",
    drop: ["menu_"],
  },
  {
    prefix: "src/games/",
    dir: "src/games/",
    reason: "A game. It registers at runtime and owns its content rules.",
    drop: ["cl_"],
  },
  {
    prefix: "src/app/dev/",
    dir: "apps/headless/dev/",
    reason:
      "The dev harness. The headless app runs it. Nothing the game imports.",
    drop: [],
  },
  {
    prefix: "src/app/",
    dir: "apps/web/src/",
    reason: "The page: the entry, the launcher and the page workers.",
    drop: [],
  },
  {
    prefix: "server/tests/agent_mcp",
    dir: "apps/headless/tests/",
    reason: "Tests of the MCP server, beside the harness.",
    drop: [],
  },
  {
    prefix: "server/agent_mcp",
    dir: "apps/headless/",
    reason: "The MCP server. It is the headless harness, not the room.",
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
    prefix: "web/static/vendor/",
    dir: "vendor/",
    reason:
      "Third-party builds, outside src/ and apps/: not under the Origin rule, and not copied into the room image. Core may import vendor/.",
    drop: [],
  },
  {
    prefix: "web/",
    dir: "apps/web/",
    reason: "The page: index, service worker, manifest and static files.",
    drop: [],
  },
  {
    prefix: "gamedata/tests/fetch_data_test.js",
    dir: "tools/tests/",
    reason: "The test of the fetch tool, beside tools/.",
    drop: [],
  },
  {
    prefix: "gamedata/fetch_data.js",
    dir: "tools/",
    reason: "The fetch tool. Not the Deno file API the apps import.",
    drop: [],
  },
  {
    prefix: "gamedata/tests/",
    dir: "tests/platform/deno/",
    reason: "Tests of the Deno file API, beside that API's new folder.",
    drop: [],
  },
  {
    prefix: "gamedata/",
    dir: "src/platform/deno/",
    reason:
      "The Deno file API. Apps import it. This is the platform/deno/ the tree was missing.",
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
 * Stage 3 splits them. The flag stays; DEST may still put the file in the
 * folder the review names.
 */
const PROVISIONAL: Record<string, string> = {
  "src/core/client/cl_parse.ts":
    "Parses every server message. It sits in client/net/ with the demo, reconnect and csprogs download. Stage 3 splits it. The name is provisional.",
  "src/core/server/sv_main.ts":
    "Session, datagrams and connection. Stage 3 splits it. The name is provisional.",
  "src/core/host/host_cmd.ts":
    "The host command list, many commands in one file. Stage 3 splits it. The name is provisional.",
  "src/core/net/net_main.ts":
    "Drivers, the loopback and the socket in one file. Stage 3 splits it. The name is provisional.",
  "src/core/client/cl_main.ts":
    "Connection, the frame and client state. More than one job. The name is provisional.",
  "src/core/client/cl_csqc.ts":
    "CSQC load plus the client builtin table and the HUD calls. It sits in client/csqc/. The name is provisional.",
  "src/core/client/cl_pred.ts":
    "Prediction, entity interpolation and a slice of parsing. It sits in client/predict/. The name is provisional.",
  "src/core/server/pr_cmds.ts":
    "The server builtin groups in one file. They sit in server/builtins/. The name is provisional.",
  "src/core/server/sv_phys.ts":
    "Push, toss, step and the client physics. The name is provisional.",
  "src/core/progs/pr_builtins.ts":
    "VM builtins of several kinds. The name is provisional.",
  "src/render/gl_rmain.ts":
    "Scene setup and several draw passes. The name is provisional.",
  "src/platform/browser/in_web.ts":
    "Keyboard, mouse and gamepad in one driver. The name is provisional.",
  "src/core/draw/gl_screen.ts":
    "Refdef, console, centre print, loading plaque and prompts. The screen layout, so it is ui/. The name is provisional.",
  "src/core/host/host.ts":
    "The host frame: it brings the local client and server up and runs both. Named host_frame so it is not apps/headless/host.ts or client/client_setup.ts. Stage 3 splits it. The name is provisional.",
};

/** Whole destination, when the directory rule puts the file in the wrong place. */
const DEST: Record<string, string> = {
  "src/core/game/agent_game.ts": "src/host/agent_game.ts",
  "src/core/game/game_client.ts": "src/host/game_client.ts",
  "src/core/host/host.ts": "src/server/host_frame.ts",
  "src/core/host/host_cmd.ts": "src/server/host_cmd.ts",
  "src/core/host/room_clock.ts": "src/server/room_clock.ts",
  "src/core/server/server.ts": "src/host/server_defs.ts",
  "src/core/common/common.ts": "src/host/engine_init.ts",
  "src/core/client/cl_host.ts": "src/client/client_setup.ts",
  "src/core/client/cl_parse.ts": "src/client/net/cl_parse.ts",
  "src/core/client/cl_demo.ts": "src/client/net/demo.ts",
  "src/core/client/cl_reconnect.ts": "src/client/net/reconnect.ts",
  "src/core/client/cl_csdownload.ts": "src/client/net/csprogs_download.ts",
  "src/core/client/cl_pred.ts": "src/client/predict/cl_pred.ts",
  "src/core/client/cl_csqc.ts": "src/client/csqc/cl_csqc.ts",
  "src/core/client/view.ts": "src/client/view/view.ts",
  "src/core/client/chase.ts": "src/client/view/chase.ts",
  "src/core/client/cl_fte.ts": "src/client/net/fte.ts",
  "src/core/server/pr_cmds.ts": "src/server/builtins/pr_cmds.ts",
  "src/core/server/pr_particles.ts": "src/server/builtins/particles.ts",
  "src/core/server/pr_surfaces.ts": "src/server/builtins/surfaces.ts",
  "src/core/server/pr_files.ts": "src/vm/builtins/files.ts",
  "src/core/server/pr_search.ts": "src/vm/builtins/search.ts",
  "src/core/server/progdefs.ts": "src/vm/progdefs.ts",
  "src/core/model/kex_nav.ts": "src/fs/nav/kex_nav.ts",
  "src/core/common/anorms.ts": "src/sim/model/normals.ts",
  "src/core/common/crc.ts": "src/util/crc.ts",
  "src/core/common/digest.ts": "src/util/digest.ts",
  "src/core/common/mdfour.ts": "src/util/mdfour.ts",
  "src/core/common/parse.ts": "src/util/tokenize.ts",
  "src/core/common/parse_state.ts": "src/util/tokenize_state.ts",
  "src/core/common/path.ts": "src/fs/path.ts",
  "src/core/common/protocol_defs.ts": "src/net/protocol/protocol_defs.ts",
  "src/core/common/sizebuf.ts": "src/net/sizebuf.ts",
  "src/core/common/loc.ts": "src/console/loc.ts",
  "src/core/common/loc_store.ts": "src/console/loc_store.ts",
  "src/core/common/wordwrap.ts": "src/ui/wordwrap.ts",
  "src/core/common/unicode_translit.ts": "src/console/unicode_translit.ts",
  "src/core/common/zone.ts": "src/console/memory_init.ts",
  "src/core/common/con_print.ts": "src/console/print.ts",
  "src/core/draw/wad.ts": "src/fs/wad.ts",
  "src/core/draw/image.ts": "src/sim/model/image.ts",
  "src/core/draw/r_bind.ts": "src/platform/ports/scene_bind.ts",
  "src/core/draw/gl_fog.ts": "src/render/frontend/fog.ts",
  "src/core/draw/gl_refrag.ts": "src/render/frontend/efrags.ts",
  "src/core/draw/gl_texfilter.ts": "src/render/frontend/texture_filter.ts",
  "src/core/draw/scene_poly.ts": "src/render/frontend/scene_poly.ts",
  "src/core/draw/render_port.ts": "src/platform/ports/render_port.ts",
  "src/core/draw/render.ts": "src/render/frontend/refresh.ts",
  "src/render/r_part.ts": "src/render/particles/points.ts",
  "src/render/r_part_script.ts": "src/render/particles/script_draw.ts",
  "src/render/r_part_cap.ts": "src/render/particles/cap.ts",
  "src/render/gl_md5.ts": "src/render/model/md5_mesh.ts",
  "src/platform/browser/intro.ts": "apps/web/src/intro.ts",
  "src/platform/browser/webmcp.ts": "apps/web/src/webmcp.ts",
  "src/platform/browser/pwa_launch.ts": "apps/web/src/pwa_launch.ts",
  "src/platform/browser/net/lobby_types.ts": "src/net/protocol/lobby.ts",
  "src/app/headless_host.ts": "apps/headless/host.ts",
  "src/app/games.ts": "src/games/registry.ts",
  "src/app/client_games.ts": "src/games/client_registry.ts",
  "src/app/server_worker_link.ts": "src/host/server_worker_link.ts",
  "src/app/server_worker_protocol.ts": "src/host/server_worker_protocol.ts",
  "server/client_address.ts": "src/platform/deno/client_address.ts",
  "server/quic_listen.ts": "src/platform/deno/quic_listen.ts",
  "server/room_config.ts": "src/games/shared/room_config.ts",
  "server/room_process_manager.ts": "apps/lobby/room_process_manager.ts",
  "server/session_slots.ts": "src/platform/session_slots.ts",
  "server/room_status.ts": "src/net/protocol/room_status.ts",
  "server/tests/room_process_manager_test.js":
    "apps/lobby/tests/room_process_manager_test.js",
  "server/tests/fixtures/fake_room_server.sh":
    "apps/lobby/tests/fixtures/fake_room_server.sh",
  "src/core/progs/pr_mem.ts": "src/vm/builtins/memalloc.ts",
};

const REASON: Record<string, string> = {
  "src/core/game/agent_game.ts":
    "The installed game's agent description, which game_client.ts holds. It sits with it in host/.",
  "src/core/game/game_client.ts":
    "The installed client half of the game module. Model loading in sim/ reads its asset names, so it is not in game-api/.",
  "src/core/server/world.ts":
    "The world's links, moves and contents. Links run QuakeC touch and moves read QuakeC owners, so it is not in sim/.",
  "src/core/draw/gl_draw.ts":
    "Pictures, fill and the cache pic. 2D drawing, so ui/draw.ts. The GPU pass that draws the same lists is render/draw2d_pass.ts.",
  "src/core/draw/draw2d.ts":
    "The 2D command list the games build. ui/draw2d.ts. The pass that uploads it is render/draw2d_pass.ts.",
  "src/core/host/client_host.ts":
    "The host's port to the client (ca_dedicated and the hooks). The room server and the client both read it, so it is neither's. cl_host.ts is the client that fills it: client/client_setup.ts.",
  "src/core/host/host_cmd.ts":
    "The host commands (map, kill, god and the rest). Server-realm code, so server/.",
  "src/core/host/room_clock.ts":
    "The room's tick clock. Only the room server and the server worker run it.",
  "src/core/host/local_client.ts":
    "The player at this machine, as the server sees them. A port both sides use.",
  "src/core/host/server_context.ts":
    "The server state and services the VM, the world and model loading reach for. In host/ so none of them imports server/.",
  "src/core/server/server.ts":
    "server.h: the server and client structs, flags and constants. The VM, the world, the client and the UI read them, so they are not under server/.",
  "src/core/common/common.ts":
    "comInit, the registered-version check, and a barrel of print, messages and the tokenizer. The barrel goes; what is left is engine start-up.",
  "src/render/gl_md5.ts":
    "The rerelease's MD5 models (.md5mesh, .md5anim): loading and drawing. md5.ts would read as the MD5 hash in util/.",
  "src/platform/browser/sys_browser.ts":
    "Puts a fatal sysError on the page. Named for that; sys.ts beside platform/sys.ts would not say it.",
  "src/app/games.ts":
    "The game registry's server halves. The room server reads it, so it is src/games/, not the page.",
  "src/app/client_games.ts":
    "The registry's client halves. The page and the headless MCP server both read it.",
  "src/app/server_worker_link.ts":
    "Starts the local server in a worker and talks to it. The page and the headless host both use it. It starts apps/web/src/server_worker.ts from a new URL() string, not an import: a worker is loaded by URL.",
  "src/app/server_worker_protocol.ts":
    "The messages between the page and the server worker. It goes with the link.",
  "server/client_address.ts":
    "The client's address behind a proxy, for the two Deno WebSocket servers: the lobby and the game driver.",
  "server/quic_listen.ts":
    "QUIC listening. The room server and the lobby both use it.",
  "server/room_config.ts":
    "Room limits, validation and join codes: what a room request may say. The room server and both lobbies read it, and it uses no Deno API. Its game options name a mission pack, so it sits with the other room rules in games/shared/.",
  "server/room_process_manager.ts":
    "Spawns and watches room processes. Only the lobby imports it. It starts apps/room-server/game_server.ts from a new URL() string, not an import: a child process is run by path.",
  "server/session_slots.ts":
    "Per-address connection caps. It uses no Deno API, so it is not in deno/. The lobby and the game drivers both count with it, and a driver may import platform/ but not core.",
  "src/core/client/cl_host.ts":
    "Client bring-up. It builds the ClientHost the entry point passes to the host. The port it fills is server/client_port.ts, which the room server reads.",
  "src/core/client/cl_demo.ts":
    "Demo record and playback. Client net, beside parse.",
  "src/core/client/cl_reconnect.ts": "Reconnect. Client net, beside parse.",
  "src/core/client/cl_csdownload.ts":
    "Download of the server's csprogs.dat over the game connection. Client net, not the CSQC program.",
  "src/core/client/view.ts": "The client view. The review's client/view/.",
  "src/core/client/chase.ts": "The chase camera. It is view, so client/view/.",
  "src/core/client/cl_fte.ts":
    "FTE demo deltas. cl_parse reads them and only a demo carries them, so they sit with the client net code.",
  "src/core/server/pr_particles.ts":
    "QuakeC particle builtins. sv_main.ts value-imports them, so they stay on the server, in server/builtins/, not in fx/.",
  "src/core/server/pr_surfaces.ts":
    "QuakeC queries of a brush entity's faces. A world builtin, so server/builtins/, not the file system.",
  "src/core/server/pr_files.ts":
    "QuakeC file builtins (fopen and the rest). They read like file-system code and they are VM builtins, so vm/builtins/ rather than server/files.ts.",
  "src/core/server/pr_search.ts":
    "QuakeC search builtins (search_begin, whichpack). They read like file-system code and they are VM builtins, so vm/builtins/ rather than server/search.ts.",
  "src/core/server/progdefs.ts":
    "The progs ABI. It belongs to the VM, not the session.",
  "src/core/model/kex_nav.ts":
    "The rerelease .nav parser. A file format the pak search and sv_nav read, so fs/, not the agent.",
  "src/core/common/anorms.ts":
    "Alias-model normal table. Particle simulation and the renderer both read it. It lives with the model data so fx does not import render/.",
  "src/core/common/crc.ts":
    "CCITT CRC. pak_format.ts and the VM hash progs with it. In util so the file system does not import net.",
  "src/core/common/digest.ts":
    "MD5 and the SHA family for the digest_hex builtin. A hash, with crc and MD4 in util, so the VM does not import net for it.",
  "src/core/common/mdfour.ts":
    "MD4. The protocol and the progs hash use it. With the other digests in util.",
  "src/core/common/parse.ts":
    "The comParse tokenizer and the number parsers. Not simulation, so util rather than sim.",
  "src/core/common/parse_state.ts":
    "State for the tokenizer. It sits with tokenize.ts in util.",
  "src/core/common/path.ts": "Virtual paths. They belong with the file system.",
  "src/core/common/protocol_defs.ts":
    "Protocol numbers shared by the client, the room and the lobby. The review's net/protocol/.",
  "src/core/common/sizebuf.ts":
    "The packet buffer. It sits with the packet reader.",
  "src/core/common/loc.ts":
    "Localisation strings. The review puts loc in ui/, but the room server imports this file and the VM builtins read it, so ui/ would put the UI on the room server's graph. It stays with the console.",
  "src/core/common/loc_store.ts":
    "Localisation storage. It follows loc.ts to the console, because the room server reaches loc and loc imports this.",
  "src/core/common/wordwrap.ts":
    "Wrapping for console and menu text. The room server does not import it, so it is ui/.",
  "src/core/common/unicode_translit.ts":
    "Console transliteration of names the player types. loc_store uses it.",
  "src/core/common/zone.ts":
    "Not deleted. The C zone allocator is gone, but host.ts and the room server still call memoryInit, which registers the no-op flush command and prints the memory banner. The name is that job.",
  "src/core/common/con_print.ts": "The print path into the console.",
  "src/core/draw/wad.ts":
    "WAD image archive. A file format, not a picture the UI draws.",
  "src/core/draw/image.ts":
    "Decodes external textures for model loading (bsp_external.ts). The room server reaches it, so it cannot live under render/ or ui/. It sits with the model data. It imports no three.",
  "src/core/draw/r_bind.ts":
    "The scene the renderer reads after bind, and the debug hooks sv_main sets. It imports no three. The room server imports it, so it cannot live under render/frontend/. It sits with the ports both sides already share.",
  "src/core/draw/gl_fog.ts":
    "Fog state. Render front-end: it imports no three, and the room server does not import it, so render/frontend/ rather than ui/.",
  "src/core/draw/gl_refrag.ts":
    "Entity fragments. Render front-end, no three, and the room server does not import it.",
  "src/core/draw/gl_texfilter.ts":
    "Texture-filter enum the menu sets and the renderer maps. No three, and the room server does not import it, so render/frontend/.",
  "src/core/draw/scene_poly.ts":
    "Scene polygons the renderer draws. No three. render/frontend/, not the UI command list.",
  "src/core/draw/render_port.ts":
    "The renderer's port types (frame, world, textures). Model loading and the game API name them, so they sit with the ports below render/.",
  "src/core/draw/render.ts":
    "Refresh state (r_refdef and the refresh cvars). No three. render/frontend/, not the UI.",
  "src/core/draw/scr_state.ts":
    "Screen globals the screen layout owns (console height, view size, the loading plaque). ui/, beside gl_screen.",
  "src/core/console/con_draw.ts":
    "Draws the console. The review names ui/console_draw.ts, but console_host.ts imports this file and the room server runs the host, so ui/ would put the UI on the room server's graph. It is named for the console: ui/draw.ts and ui/menu/draw.ts are not it.",
  "src/render/r_part.ts":
    "The classic particle points. It imports three, so it stays in the renderer (render/particles/) rather than fx/.",
  "src/render/r_part_script.ts":
    "Draws the scripted particles. It imports three. Not fx/particle_script.ts, which simulates them.",
  "src/render/r_part_cap.ts":
    "Lowers the scripted-particle limit when frames are slow. It runs on the renderer's dynamic-resolution controller, so it stays in render/; fx/ does not import render/.",
  "src/platform/browser/intro.ts":
    "The launcher, drawn before the engine. Product UI, so apps/web/, not a browser driver.",
  "src/platform/browser/webmcp.ts":
    "The page's WebMCP hook. Product UI in apps/web/, not a browser driver.",
  "src/platform/browser/pwa_launch.ts":
    "The installed-app launch path. Product UI in apps/web/, not a browser driver.",
  "src/platform/browser/net/lobby_types.ts":
    "The lobby's frame types: the wire constants. They become net/protocol/lobby.ts, which also takes the frame codec from lobby_protocol.ts.",
  "lobby/lobby_protocol.ts":
    "The lobby core: rate limiters, stores, room names and admission, with the Turnstile check.",
  "lobby/turnstile.ts":
    "The lobby's Turnstile check. The page widget is platform/browser/turnstile.ts.",
  "src/app/headless_host.ts":
    "The headless composition root: a local server and a client with no browser. Not server/host_frame.ts, which is the engine frame the room server also runs.",
  "src/core/server/sv_nav.ts":
    "Loads the rerelease .nav graph onto the running map. Not the agent's generated walk grid.",
  "src/core/server/sv_csqc.ts":
    "The server's CSQC entity updates. The client program is client/csqc/.",
  "src/core/server/sv_move.ts":
    "Monster stepping (sv_move.c). Not player movement; that is player.ts.",
  "src/core/server/sv_user.ts":
    "Player commands and player physics (sv_user.c). Not only the client command string.",
  "src/core/client/part_script.ts":
    "The scripted-particle simulator. Not script.ts, and not render/particles/script_draw.ts, which draws this pool.",
  "src/core/client/part_type.ts":
    "The particle type the two script parsers share. Not type.ts.",
  "src/core/client/part_effectinfo.ts":
    "DarkPlaces effectinfo keys. effectinfo.ts would glue the two words.",
  "src/core/pak/pak.ts":
    "The COM_ load API (comLoadFile and the default file system). pak_format.ts is the bytes; virtual_fs.ts is the search path.",
  "src/core/pak/pak_fs.ts":
    "The search path and pak indexes. Not fs.ts: the folder is already the file system.",
  "src/core/pak/pak_format.ts":
    "The .pak bytes and the pak CRC. Not format.ts, which could be any format.",
  "src/core/common/v_roll.ts":
    "vCalcRoll: view roll from the view angles and velocity (strafe lean). Server player physics and the client view share it, so it stays in sim.",
  "src/core/model/mod_shared.ts":
    "The known-model table, leaf PVS and the uploader hook. The loaders call it so they don't cycle through load.ts.",
  "src/render/gl_rmisc.ts":
    "Renderer startup: the cvars, the particle dot texture and the calls into the other refresh modules. gl_rmisc.c, without the r prefix.",
  "src/render/gl_brush.ts":
    "Draws brush entities. Not sim/model/brush.ts, which loads them.",
  "src/render/gl_skel.ts":
    "GPU skinning for skeletal models. Not sim/model/skeleton.ts, which is the mesh data and imports no three.",
  "server/net_server_accept.ts": "Accepts an incoming room connection.",
  "server/room_status.ts":
    "The status line between a room process and the lobby that spawned it. Both ends read it, so neither app owns it.",
  "server/tests/room_process_manager_test.js":
    "The test of the lobby's room process manager.",
  "server/tests/fixtures/fake_room_server.sh":
    "The room process manager test's stand-in for a room server.",
  "src/core/progs/pr_mem.ts": "FTE's memory builtins (memalloc and the rest).",
  "src/platform/sys.ts":
    "The system port (sys.h) that both drivers fill, imported by every layer. It stays at the platform root, above browser/ and deno/.",
  "src/platform/trust.ts":
    "The trust flags of commands and cvars. It imports nothing, so every layer may use it.",
  "src/platform/vid_state.ts":
    "Video, WebXR and context-loss state and its driver port. The renderer, the client and the drivers read it, so it is no one driver's.",
  "src/platform/save_names.ts":
    "The names saved games are stored under. The host commands write them and the browser exports and imports them.",
  "src/platform/perf_marks.ts":
    "Load-phase marks. The client, the server, the renderer and the entry point set them.",
  "src/platform/pak_prefetch.ts":
    "Icaro's pak URLs and download progress. fs/, the page and the entry point read it, and fs/ may not import browser/.",
  "src/platform/librequake_release.ts":
    "The pinned LibreQuake release. The browser installer and tools/fetch_data.js on Deno share it.",
  "src/platform/zipjs.d.ts":
    "Types for the zip.js calls in librequake_release.ts. It goes with it.",
};

/** Basename replacements where dropping a prefix is the wrong job name. */
const NAME: Record<string, string> = {
  "src/core/client/pmove.ts": "pmove.ts",
  "src/core/client/client.ts": "session.ts",
  "src/core/client/cl_state.ts": "client_state.ts",
  "src/core/client/cl_shared.ts": "cvars.ts",
  "src/core/client/cl_slots.ts": "slots.ts",
  "src/core/client/cl_csqc_common.ts": "shared.ts",
  "src/core/client/cl_csqc_con.ts": "console.ts",
  "src/core/client/cl_csqc_ents.ts": "entities.ts",
  "src/core/client/cl_csqc_fx.ts": "effects.ts",
  "src/core/client/cl_csqc_hostcache.ts": "host_cache.ts",
  "src/core/client/cl_csqc_loc.ts": "location.ts",
  "src/core/client/cl_csqc_poly.ts": "polygon.ts",
  "src/core/client/cl_csqc_skel.ts": "skeleton.ts",
  "src/core/client/cl_csqc_skelobj.ts": "skeleton_object.ts",
  "src/core/client/part_effectinfo.ts": "effect_info.ts",
  "src/core/client/part_script.ts": "particle_script.ts",
  "src/core/client/part_type.ts": "particle_type.ts",
  "src/core/sound/snd_dma.ts": "output.ts",
  "src/core/sound/snd_mem.ts": "sample_cache.ts",
  "src/core/sound/sound.ts": "channels.ts",
  "src/core/server/sv_user.ts": "player.ts",
  "src/core/server/sv_move.ts": "monster_move.ts",
  "src/core/server/sv_nav.ts": "nav_graph.ts",
  "src/core/server/sv_send.ts": "messages.ts",
  "src/core/common/v_roll.ts": "view_roll.ts",
  "src/core/draw/scr_state.ts": "screen_state.ts",
  "src/core/console/con_tab.ts": "tab_complete.ts",
  "src/core/console/con_draw.ts": "console_draw.ts",
  "src/core/pak/pak.ts": "game_files.ts",
  "src/core/pak/pak_fs.ts": "virtual_fs.ts",
  "src/core/pak/pak_format.ts": "pak_format.ts",
  "src/core/model/model.ts": "load.ts",
  "src/core/model/model_cache.ts": "cache.ts",
  "src/core/model/mod_shared.ts": "known.ts",
  "src/core/model/mod_skel.ts": "skeleton.ts",
  "src/core/progs/pr_common.ts": "shared_builtins.ts",
  "src/core/progs/pr_comp.ts": "opcodes.ts",
  "src/core/progs/pr_file.ts": "progs_load.ts",
  "src/core/progs/pr_strbuf.ts": "string_buffer.ts",
  "src/core/host/server_context.ts": "services.ts",
  "src/core/host/client_host.ts": "client_port.ts",
  "src/core/host/local_client.ts": "local_player.ts",
  "src/core/net/net.ts": "socket.ts",
  "src/core/net/net_diag.ts": "diagnostics.ts",
  "src/core/net/net_loop.ts": "loopback.ts",
  "src/core/net/net_qsocket.ts": "socket_pool.ts",
  "src/core/net/net_state.ts": "globals.ts",
  "src/platform/net/net_msgport.ts": "message_port.ts",
  "src/platform/browser/net/net_rtclobby.ts": "rtc_lobby.ts",
  "src/platform/browser/net/net_rtcrelay.ts": "rtc_relay.ts",
  "src/platform/browser/sys_browser.ts": "error_display.ts",
  "src/platform/browser/vid.ts": "video.ts",
  "src/platform/browser/gl_contextloss.ts": "context_loss.ts",
  "src/platform/browser/gl_provoking.ts": "provoking_vertex.ts",
  "src/render/gl_csqcskin.ts": "csqc_skin.ts",
  "src/render/gl_entalpha.ts": "entity_alpha.ts",
  "src/render/gl_gputime.ts": "gpu_time.ts",
  "src/render/gl_mirrorchain.ts": "mirror_chain.ts",
  "src/render/gl_playerskin.ts": "player_skin.ts",
  "src/render/gl_postprocess.ts": "post_process.ts",
  "src/render/gl_screenwarp.ts": "screen_warp.ts",
  "src/render/gl_skychain.ts": "sky_chain.ts",
  "src/render/gl_softemu.ts": "software_emulation.ts",
  "src/render/gl_surf_anim.ts": "surface_anim.ts",
  "src/render/gl_surf_polys.ts": "surface_polys.ts",
  "src/render/gl_surf_state.ts": "surface_state.ts",
  "src/render/gl_viewbuffers.ts": "view_buffers.ts",
  "src/render/gl_brush.ts": "brush_draw.ts",
  "src/render/gl_skel.ts": "skeleton_draw.ts",
  "src/render/gl_rlight.ts": "dynamic_light.ts",
  "src/render/gl_rmisc.ts": "startup.ts",
  "src/render/gl_rsurf.ts": "world_surfaces.ts",
  "src/render/gl_rmirror.ts": "mirror.ts",
  "src/render/gl_rdebug.ts": "debug_view.ts",
  "src/render/gl_draw2d.ts": "draw2d_pass.ts",
  "src/render/gl_scenepoly.ts": "scene_poly_draw.ts",
  "src/render/glquake.ts": "definitions.ts",
  "src/render/r_state.ts": "render_state.ts",
  "src/render/anorm_dots.ts": "normal_dots.ts",
  "src/render/three_renderer.ts": "renderer.ts",
  "src/render/three_batched_mesh.ts": "batched_mesh.ts",
  "src/render/vid_dynres.ts": "dynamic_resolution.ts",
  "src/core/agent/agent.ts": "api.ts",
  "src/core/agent/agent_core.ts": "types.ts",
  "src/core/agent/agent_map.ts": "ascii_map.ts",
  "src/core/agent/agent_nav.ts": "macros.ts",
  "src/core/agent/agent_nav_graph.ts": "level_graph.ts",
  "src/core/agent/agent_rl.ts": "reinforcement.ts",
  "src/core/agent/nav.ts": "walk_grid.ts",
  "src/games/quake/cl_game.ts": "client.ts",
  "src/games/icaro/cl_game.ts": "client.ts",
  "src/games/shared/cl_tent.ts": "temp_entities.ts",
  "src/games/quake/quakedef.ts": "constants.ts",
  "src/games/quake/sbar.ts": "status_bar.ts",
  "src/games/quake/sbar2.ts": "status_bar_alt.ts",
  "src/games/quake/sbar_common.ts": "status_bar_common.ts",
  "src/games/quake/sbar_state.ts": "status_bar_state.ts",
  "src/games/quake/gl_screen_hud.ts": "status_hud.ts",
  "server/net_server_accept.ts": "connection_accept.ts",
  "server/net_websocket_server.ts": "websocket_server.ts",
  "server/net_webtransport_server.ts": "webtransport_server.ts",
  "src/core/keys/key_state.ts": "key_state.ts",
  "src/core/console/con_state.ts": "console_state.ts",
  "src/core/host/host_state.ts": "host_state.ts",
  "src/games/shared/menu/menu_state.ts": "menu_state.ts",
  "src/core/progs/pr_print.ts": "value_print.ts",
  "src/core/progs/pr_sprintf.ts": "qc_sprintf.ts",
};

const ROOTS = ["src", "server", "lobby", "web", "gamedata", "base"];

/** Tracked files under the mapped roots, repo-relative. `git ls-files`, not a disk walk. */
export function mappedFiles(root = "."): string[] {
  const cwd = resolve(root);
  const run = new Deno.Command("git", {
    args: ["-C", cwd, "ls-files", "-z", "--", ...ROOTS],
    stdout: "piped",
    stderr: "piped",
  });
  const done = run.outputSync();
  if (done.success === false) {
    throw new Error(
      "git ls-files failed: " + new TextDecoder().decode(done.stderr),
    );
  }
  const out = new TextDecoder().decode(done.stdout);
  const files = out.split("\0").filter((path) => path.length > 0);
  files.sort();
  return files;
}

function ruleFor(path: string): Rule {
  let best: Rule | null = null;
  for (const rule of RULES) {
    if (path.startsWith(rule.prefix) === false) continue;
    if (best === null || rule.prefix.length > best.prefix.length) best = rule;
  }
  if (best === null) throw new Error("no rule for " + path);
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
  if (base.length === 0) throw new Error("empty name for " + path);
  return base;
}

/** One row for every mapped file. Sorted by target, then by source. */
export function pathRows(root = "."): PathRow[] {
  const cwd = resolve(root);
  const rows: PathRow[] = [];
  for (const from of mappedFiles(cwd)) {
    if (
      from.startsWith("src/platform/desktop/") || from.startsWith("desktop/")
    ) {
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
    if (SPLITS.some((split) => split.from === from)) {
      row.reason += " Split in the apply step; see the README.";
    }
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
  const edges = checkEdges(rows, sourceGraph(cwd));
  const bad = edges.filter((edge) => edge.typeOnly === false);
  typeOnly = edges.filter((edge) => edge.typeOnly);
  if (bad.length > 0) {
    throw new Error(
      "the map breaks an import rule:\n" +
        bad.map((e) => `${e.rule}: ${e.from} -> ${e.to}`).join("\n"),
    );
  }
  return rows;
}

/** The type-only edges of the last pathRows(), which main() reports. */
let typeOnly: BadEdge[] = [];

function main(): void {
  const rows = pathRows();
  const json = JSON.stringify(rows, null, 2) + "\n";
  writeFileSync(new URL("./path_map.json", import.meta.url), json);
  const provisional = rows.filter((row) => row.provisional === true).length;
  const removed = rows.filter((row) => row.to === null).length;
  console.log(
    `${rows.length} rows, ${provisional} provisional, ${removed} removed`,
  );
  for (const e of typeOnly) {
    console.log(`type-only, ${e.rule}: ${e.from} -> ${e.to}`);
  }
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
