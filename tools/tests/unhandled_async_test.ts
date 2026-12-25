// The `icaro/unhandled-async` lint rule: which promises it reports.

import { assertEquals } from "@std/assert";
import plugin from "../lint/unhandled_async.ts";

/** The source line of each report, trimmed to its first line. */
function reported(source: string, filename = "sample.ts"): string[] {
  return Deno.lint.runPlugin(plugin, filename, source).map((d) =>
    source.slice(...d.range).split("\n")[0]
  );
}

Deno.test("a bare call of a same-file async function is reported", () => {
  assertEquals(
    reported(`
      load();
      async function load() { await read(); }
    `),
    ["load()"],
  );
  assertEquals(
    reported(`
      async function load() { await read(); }
      async function run() { await load(); }
      load().catch(report);
      const pending = load();
      void load();
      imported();
    `),
    [],
  );
});

Deno.test("only an await that lets a rejection out counts", () => {
  const calls = (body: string) =>
    reported(`async function f() { ${body} } f();`).length;
  assertEquals(calls("await a();"), 1);
  assertEquals(calls("if (x) { for (;;) await a(); }"), 1);
  assertEquals(calls("try { await a(); } finally { b(); }"), 1);
  assertEquals(calls("try { await a(); } catch { await b(); }"), 1);
  assertEquals(calls("try {} catch {} finally { await b(); }"), 1);
  assertEquals(calls("try { await a(); } catch { b(); }"), 0);
  assertEquals(calls("await a().catch(report);"), 0);
  assertEquals(calls("const g = async () => { await a(); };"), 0);
  assertEquals(calls("async function g() { await a(); }"), 0);
  assertEquals(calls("return a();"), 0);
});

Deno.test("an async callback whose call is thrown away is reported", () => {
  const arrow = "async () => { await store.remove(key); }";
  assertEquals(reported(`button("Remove", ${arrow});`), [arrow]);
  assertEquals(reported(`const b = button("Remove", ${arrow});`), []);
  assertEquals(reported(`await lock("key", ${arrow});`), []);
  for (const file of ["a_test.ts", "/repo/tests/support/helper.ts"]) {
    assertEquals(reported(`menuTest("name", ${arrow});`, file), []);
  }
});
