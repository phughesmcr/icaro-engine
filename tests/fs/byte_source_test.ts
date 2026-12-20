// ByteSource: reads from the player's storage, the disk and a web server, and
// the fallback-page rule for probes.

import { assert, assertEquals, assertRejects } from "@std/assert";
import { ByteSource, isFallbackPage } from "../../src/fs/byte_source.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

function source(
  fetchFn: (url: string) => Promise<Response>,
  stored: Record<string, Blob> = {},
): ByteSource {
  return new ByteSource((url) => fetchFn(url), (url) => stored[url]);
}

Deno.test("isFallbackPage: html, empty and '<' bodies are fallback pages, game files are not", () => {
  assert(isFallbackPage("text/html; charset=utf-8", bytes("x")));
  assert(isFallbackPage(null, new Uint8Array(0)));
  assert(isFallbackPage(null, bytes("<html>")));
  assert(isFallbackPage("text/plain", bytes("<html>")));
  assert(!isFallbackPage("application/octet-stream", bytes("<")));
  assert(!isFallbackPage(null, bytes("PACK")));
});

Deno.test("ByteSource.read: stored copy first, then the web server; a probe rejects fallback pages", async () => {
  const asked: string[] = [];
  const web = source((url) => {
    asked.push(url);
    if (url === "https://x/missing") {
      return Promise.resolve(new Response("", { status: 404 }));
    }
    return Promise.resolve(
      new Response("<html>", { headers: { "content-type": "text/html" } }),
    );
  }, { "https://x/stored": new Blob(["mine"]) });

  assertEquals(await web.read("https://X/Stored"), bytes("mine"));
  assertEquals(asked, []);
  assertEquals(await web.read("https://x/missing"), null);
  assertEquals(await web.read("https://x/page"), bytes("<html>"));
  assertEquals(await web.read("https://x/page", true), null);
  assertEquals(await web.readText("https://x/page"), "<html>");
});

Deno.test("ByteSource.readWhole: an HTTP error names its status", async () => {
  const web = source(() => Promise.resolve(new Response("", { status: 404 })));
  await assertRejects(
    () => web.readWhole("https://x/a.pak"),
    Error,
    "HTTP 404",
  );
});

Deno.test("ByteSource: http(s) paths are not disk paths and have nothing to list or stat", () => {
  const web = source(() => Promise.reject(new Error("no request")));
  assert(!web.isDisk("https://x/"));
  assert(web.isDisk("static/"));
  assertEquals(web.list("https://x/", "file"), []);
  assertEquals(web.stat("https://x/a"), null);
});

Deno.test("ByteSource: lists, stats and reads the disk", async () => {
  const dir = await Deno.makeTempDir({ prefix: "byte_source_" });
  try {
    await Deno.mkdir(dir + "/sub");
    await Deno.writeTextFile(dir + "/a.cfg", "x");
    const disk = source(() => Promise.reject(new Error("no request")));
    assertEquals(disk.list(dir, "file"), ["a.cfg"]);
    assertEquals(disk.list(dir, "notdir"), ["a.cfg"]);
    assertEquals(disk.list(dir, "dir"), ["sub"]);
    assertEquals(disk.list(dir + "/none", "file"), []);
    assertEquals(disk.stat(dir + "/a.cfg")?.isFile, true);
    assertEquals(disk.stat(dir + "/sub")?.isDirectory, true);
    assertEquals(disk.stat(dir + "/none"), null);
    assertEquals(disk.diskSize(dir + "/a.cfg"), 1);
    assertEquals(disk.readDiskSync(dir + "/a.cfg"), bytes("x"));
    assertEquals(disk.readDiskSync(dir + "/none"), null);
    assertEquals(await disk.read(dir + "/a.cfg"), bytes("x"));
    assertEquals(await disk.read(dir + "/none"), null);
    assertEquals(await disk.readText(dir + "/a.cfg"), "x");
    // as Deno.readTextFile leaves it, a byte order mark stays
    await Deno.writeFile(
      dir + "/bom.lst",
      new Uint8Array([0xef, 0xbb, 0xbf, 0x61]),
    );
    assertEquals(await disk.readText(dir + "/bom.lst"), "\ufeffa");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
