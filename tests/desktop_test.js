/** The desktop spike's argument parsing and file server (desktop/). */

import { Desktop_ParseArgs } from "../desktop/args.js";
import {
  Desktop_Candidates,
  Desktop_Handler,
  Desktop_ParseHeaders,
  Desktop_ParseRange,
  Desktop_SafePath,
} from "../desktop/files.js";

function assertEquals(actual, expected, what) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
}

Deno.test("desktop args become the page's URL parameters", () => {
  const { query, basedir, lqmirror, messages } = Desktop_ParseArgs(
    ["-hipnotic", "+map", "e1m1", "+skill", "2", "+FOV", "100", "-listen"],
  );
  assertEquals(
    query.toString(),
    "game=hipnotic&map=e1m1&skill=2&cfg.fov=100&listen=",
    "query",
  );
  assertEquals([basedir, lqmirror, messages], [null, null, []], "rest");
});

Deno.test("desktop args: a negative value, a missing one, an unknown", () => {
  const { query, messages } = Desktop_ParseArgs(
    ["+m_pitch", "-0.022", "-game", "-window", "stray"],
  );
  assertEquals(query.toString(), "cfg.m_pitch=-0.022", "query");
  assertEquals(messages, [
    "-game needs a value",
    "Ignoring argument -window",
    "Ignoring argument stray",
  ], "messages");
});

Deno.test("desktop args: -basedir asks for id1 unless -base names one", () => {
  const a = Desktop_ParseArgs(["-basedir", "/q"]);
  assertEquals([a.basedir, a.query.toString()], ["/q", "base=id1"], "alone");
  const b = Desktop_ParseArgs(["-base", "rerelease", "-basedir", "/q"]);
  assertEquals(b.query.toString(), "base=rerelease", "with -base");
});

Deno.test("desktop paths can't leave their folder", () => {
  assertEquals(Desktop_SafePath("/"), "index.html", "root");
  assertEquals(Desktop_SafePath("/static/a%20b.pak"), "static/a b.pak", "ok");
  for (
    const bad of [
      "/..",
      "/a/../b",
      "/%2e%2e/etc/passwd",
      "/a%2f..%2fb",
      "/a%5c..%5cb",
      "/c%3a/windows",
      "//etc/passwd",
      "/.ssh/id",
      "/a%00.pak",
      "/%zz",
    ]
  ) {
    assertEquals(Desktop_SafePath(bad), null, bad);
  }
});

Deno.test("desktop candidates: dist, then the Quake folder", () => {
  const roots = { dist: "/d/", basedir: "/q", lqmirror: null };
  assertEquals(
    Desktop_Candidates("static/pak0.pak", roots),
    ["/q/id1/pak0.pak"],
    "id1's pak",
  );
  assertEquals(
    Desktop_Candidates("static/hipnotic/pak0.pak", roots),
    [
      "/d/static/hipnotic/pak0.pak",
      "/q/hipnotic/pak0.pak",
      "/q/id1/hipnotic/pak0.pak",
    ],
    "a game folder",
  );
  assertEquals(
    Desktop_Candidates("static/id_rsa", roots),
    ["/d/static/id_rsa"],
    "not a game file",
  );
  assertEquals(
    Desktop_Candidates("main.js", roots),
    ["/d/main.js"],
    "outside static/",
  );
});

Deno.test("desktop candidates: the LibreQuake mirror serves only zips", () => {
  const roots = { dist: "/d", basedir: null, lqmirror: "/m" };
  const prefix = "static/librequake/v0.09-beta/";
  assertEquals(
    Desktop_Candidates(prefix + "lite.zip", roots),
    ["/m/lite.zip"],
    "zip",
  );
  assertEquals(
    Desktop_Candidates(prefix + "key.pem", roots),
    [],
    "other file",
  );
  assertEquals(Desktop_Candidates(prefix + "a/b.zip", roots), [], "nested");
});

Deno.test("desktop ranges", () => {
  assertEquals(Desktop_ParseRange(null, 10), null, "none");
  assertEquals(Desktop_ParseRange("bytes=2-4", 10), { start: 2, end: 4 }, "a");
  assertEquals(Desktop_ParseRange("bytes=8-", 10), { start: 8, end: 9 }, "b");
  assertEquals(Desktop_ParseRange("bytes=-3", 10), { start: 7, end: 9 }, "c");
  assertEquals(Desktop_ParseRange("bytes=0-99", 10), { start: 0, end: 9 }, "d");
  assertEquals(Desktop_ParseRange("bytes=10-", 10), false, "past the end");
  assertEquals(Desktop_ParseRange("bytes=0-1,3-4", 10), null, "two ranges");
});

Deno.test("desktop headers: only the /* block", () => {
  const text = "# c\n/*\n  X-A: 1\n  CSP: a: b\n/x.js\n  X-B: 2\n";
  assertEquals(
    Desktop_ParseHeaders(text),
    [["X-A", "1"], ["CSP", "a: b"]],
    "headers",
  );
});

Deno.test("desktop handler answers one host with files and ranges", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(dir + "/index.html", "0123456789");
    await Deno.writeTextFile(dir + "/_headers", "/*\n");
    const handle = Desktop_Handler({
      host: "127.0.0.1:1",
      roots: { dist: dir, basedir: null, lqmirror: null },
      headers: [["x-test", "yes"]],
    });
    const get = (path, headers = {}, method = "GET") =>
      handle(
        new Request("http://127.0.0.1:1" + path, {
          method,
          headers: { host: "127.0.0.1:1", ...headers },
        }),
      );

    const whole = await get("/");
    assertEquals(
      [whole.status, whole.headers.get("x-test"), await whole.text()],
      [200, "yes", "0123456789"],
      "whole",
    );
    const part = await get("/index.html", { range: "bytes=2-4" });
    assertEquals(
      [part.status, part.headers.get("content-range"), await part.text()],
      [206, "bytes 2-4/10", "234"],
      "range",
    );
    const head = await get("/", {}, "HEAD");
    assertEquals(
      [head.status, head.headers.get("content-length"), head.body],
      [200, "10", null],
      "HEAD",
    );
    assertEquals((await get("/", { range: "bytes=20-" })).status, 416, "416");
    assertEquals((await get("/", { host: "evil:1" })).status, 403, "host");
    assertEquals((await get("/", {}, "POST")).status, 405, "POST");
    assertEquals((await get("/_headers")).status, 404, "_headers");
    assertEquals((await get("/none")).status, 404, "missing");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
