import { assert, assertEqual } from "../../tests/support/assert.js";
import { committedMap, mappedFiles, pathRows } from "../migrate/path_map.ts";

Deno.test("path map covers every file under the mapped roots", () => {
  const rows = pathRows();
  const files = mappedFiles();
  assertEqual(rows.length, files.length, "row count");
  const froms = rows.map((row) => row.from);
  assertEqual(froms.slice().sort().join("\n"), files.join("\n"), "the files");
  const src = files.filter((path) => path.startsWith("src/"));
  assertEqual(src.length, 384, "src file count");
});

Deno.test("path map matches the committed JSON", () => {
  const fresh = JSON.stringify(pathRows());
  const committed = JSON.stringify(committedMap());
  assert(fresh === committed, "regenerate tools/migrate/path_map.json");
});

Deno.test("path map sends the desktop adapter nowhere", () => {
  const row = pathRows().find((item) =>
    item.from === "src/platform/desktop/adapter.ts"
  );
  assert(row !== undefined, "desktop adapter row");
  assert(row.to === null, "desktop adapter is removed, not moved");
});

Deno.test("path map keeps the god modules provisional", () => {
  const want = [
    "src/core/client/cl_parse.ts",
    "src/core/server/sv_main.ts",
    "src/core/host/host_cmd.ts",
    "src/core/net/net_main.ts",
  ];
  for (const from of want) {
    const row = pathRows().find((item) => item.from === from);
    assert(row !== undefined, from);
    assert(row.provisional === true, from + " provisional");
  }
});
