import { assert, assertEqual } from "../../tests/support/assert.js";
import { checkEdges, sourceGraph } from "../migrate/graph.ts";
import { committedMap, mappedFiles, pathRows } from "../migrate/path_map.ts";

function rowTo(rows, from) {
  const row = rows.find((item) => item.from === from);
  assert(row !== undefined, from);
  return row.to;
}

Deno.test("path map covers every tracked file under the mapped roots", () => {
  const rows = pathRows();
  const files = mappedFiles();
  assertEqual(rows.length, files.length, "row count");
  const froms = rows.map((row) => row.from);
  assertEqual(froms.slice().sort().join("\n"), files.join("\n"), "the files");
  const src = files.filter((path) => path.startsWith("src/"));
  assertEqual(
    rows.filter((row) => row.from.startsWith("src/")).length,
    src.length,
    "src file count is derived",
  );
  assert(
    rows.some((row) => row.from === "src/platform/desktop/adapter.ts") ===
      false,
    "the desktop archive already removed the adapter",
  );
});

Deno.test("path map matches the committed JSON", () => {
  const fresh = JSON.stringify(pathRows());
  const committed = JSON.stringify(committedMap());
  assert(fresh === committed, "regenerate tools/migrate/path_map.json");
});

Deno.test("path map reads git, including other roots and dotfiles", () => {
  const here = pathRows(".");
  const abs = pathRows(Deno.cwd());
  assertEqual(
    abs.map((row) => row.from).join("\n"),
    here.map((row) => row.from).join("\n"),
    "an absolute root still yields repo-relative paths",
  );
  assert(
    here.every((row) => row.from.startsWith("/") === false),
    "from is repo-relative",
  );
  assertEqual(
    rowTo(here, "lobby/worker/.gitignore"),
    "apps/lobby/worker/.gitignore",
  );
  assert(
    here.some((row) => row.from.endsWith(".pem")) === false,
    "untracked certs are not rows",
  );
});

Deno.test("path map keeps the god modules provisional", () => {
  const want = [
    "src/core/client/cl_parse.ts",
    "src/core/server/sv_main.ts",
    "src/core/host/host_cmd.ts",
    "src/core/net/net_main.ts",
  ];
  const rows = pathRows();
  for (const from of want) {
    const row = rows.find((item) => item.from === from);
    assert(row !== undefined, from);
    assert(row.provisional === true, from + " provisional");
  }
  assertEqual(
    rowTo(rows, "src/core/client/cl_parse.ts"),
    "src/client/net/cl_parse.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/client/cl_pred.ts"),
    "src/client/predict/cl_pred.ts",
  );
});

Deno.test("path map keeps the room server off render and ui", () => {
  const rows = pathRows();
  assertEqual(rowTo(rows, "src/core/model/model.ts"), "src/sim/model/load.ts");
  assertEqual(rowTo(rows, "src/core/draw/image.ts"), "src/sim/model/image.ts");
  assert(
    rowTo(rows, "src/core/draw/r_bind.ts").startsWith("src/render/") === false,
  );
  assert(rowTo(rows, "src/core/common/loc.ts").startsWith("src/ui/") === false);
  assert(
    rowTo(rows, "src/core/console/con_draw.ts").startsWith("src/ui/") === false,
  );
  assertEqual(
    rowTo(rows, "src/core/server/pr_particles.ts"),
    "src/server/builtins/particles.ts",
  );
  assertEqual(
    rowTo(rows, "src/render/r_part.ts"),
    "src/render/particles/points.ts",
  );
  assertEqual(
    rowTo(rows, "src/render/r_part_script.ts"),
    "src/render/particles/script_draw.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/draw/gl_fog.ts"),
    "src/render/frontend/fog.ts",
  );
  assertEqual(rowTo(rows, "src/core/draw/gl_screen.ts"), "src/ui/gl_screen.ts");
  assertEqual(rowTo(rows, "src/core/draw/gl_draw.ts"), "src/ui/draw.ts");
  assertEqual(
    rowTo(rows, "src/core/common/zone.ts"),
    "src/console/memory_init.ts",
  );
});

Deno.test("path map follows the review's tree", () => {
  const rows = pathRows();
  assertEqual(
    rowTo(rows, "gamedata/game_data.ts"),
    "src/platform/deno/game_data.ts",
  );
  assertEqual(rowTo(rows, "gamedata/fetch_data.js"), "tools/fetch_data.js");
  assertEqual(
    rowTo(rows, "lobby/lobby_protocol.ts"),
    "apps/lobby/lobby_protocol.ts",
  );
  assertEqual(
    rowTo(rows, "src/platform/browser/net/lobby_types.ts"),
    "src/net/protocol/lobby.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/common/protocol_defs.ts"),
    "src/net/protocol/protocol_defs.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/client/view.ts"),
    "src/client/view/view.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/client/chase.ts"),
    "src/client/view/chase.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/client/cl_demo.ts"),
    "src/client/net/demo.ts",
  );
  assertEqual(
    rowTo(rows, "src/platform/browser/intro.ts"),
    "apps/web/src/intro.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/agent/agent.ts"),
    "apps/headless/agent/api.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/model/kex_nav.ts"),
    "src/fs/nav/kex_nav.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/server/sv_move.ts"),
    "src/server/monster_move.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/server/sv_user.ts"),
    "src/server/player.ts",
  );
  assertEqual(rowTo(rows, "src/core/common/crc.ts"), "src/util/crc.ts");
  assertEqual(rowTo(rows, "src/core/common/parse.ts"), "src/util/tokenize.ts");
  assertEqual(
    rowTo(rows, "src/core/server/pr_files.ts"),
    "src/vm/builtins/files.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/server/pr_search.ts"),
    "src/vm/builtins/search.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/server/pr_surfaces.ts"),
    "src/server/builtins/surfaces.ts",
  );
});

Deno.test("path map puts shared host code outside server/", () => {
  const rows = pathRows();
  assertEqual(
    rowTo(rows, "src/core/host/client_host.ts"),
    "src/host/client_port.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/host/server_context.ts"),
    "src/host/services.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/server/server.ts"),
    "src/host/server_defs.ts",
  );
  assertEqual(
    rowTo(rows, "src/core/host/host.ts"),
    "src/server/host_frame.ts",
  );
  assertEqual(rowTo(rows, "src/app/games.ts"), "src/games/registry.ts");
  assertEqual(
    rowTo(rows, "src/core/game/game_client.ts"),
    "src/host/game_client.ts",
  );
  assertEqual(rowTo(rows, "src/core/server/world.ts"), "src/server/world.ts");
});

Deno.test("path map leaves only the known type edges", () => {
  const bad = checkEdges(pathRows(), sourceGraph("."));
  assertEqual(
    bad.map((e) => `${e.typeOnly ? "type" : "value"} ${e.from} ${e.to}`)
      .join("\n"),
    [
      "type src/game-api/game_module.ts src/ui/draw.ts",
      "type src/platform/ports/render_port.ts src/ui/draw2d.ts",
      "type src/sim/world_state.ts src/vm/progs.ts",
    ].join("\n"),
  );
});

Deno.test("path map's graph check flags each rule", () => {
  const edge = (from, to, typeOnly = false) => ({ from, to, typeOnly });
  const rows = [
    { from: "server/game_server.ts", to: "apps/room-server/game_server.ts" },
    { from: "src/a.ts", to: "src/vm/a.ts" },
    { from: "src/b.ts", to: "src/server/b.ts" },
    { from: "src/c.ts", to: "apps/web/c.ts" },
    { from: "src/d.ts", to: "src/ui/d.ts" },
    { from: "src/e.ts", to: "src/sim/e.ts" },
    { from: "src/f.ts", to: "src/game-api/f.ts" },
  ];
  const bad = checkEdges(rows, [
    edge("server/game_server.ts", "src/a.ts"),
    edge("src/a.ts", "src/b.ts"),
    edge("src/b.ts", "src/c.ts"),
    edge("src/b.ts", "src/d.ts", true),
    edge("src/e.ts", "src/a.ts"),
    edge("src/e.ts", "src/f.ts"),
    edge("src/a.ts", "src/e.ts"),
  ]);
  assertEqual(
    bad.map((e) => `${e.from} ${e.to}`).join("\n"),
    [
      "src/server/b.ts apps/web/c.ts",
      "src/server/b.ts src/ui/d.ts",
      "src/sim/e.ts src/game-api/f.ts",
      "src/sim/e.ts src/vm/a.ts",
      "src/vm/a.ts src/server/b.ts",
    ].join("\n"),
  );
});
