// The dev server's request-path policy and loose-file listing
// (src/platform/deno/serve_files.ts), moved out of the archived Electron host.

import { assert, assertExists, assertJson } from "../../support/assert.ts";
import { LOOSE_LISTING_FILE } from "../../../src/fs/pak_format.ts";
import { cdAudioDetectMusicExtensions } from "../../../src/platform/browser/audio/cd_audio.ts";
import {
  Serve_IsAllowedGameFile,
  Serve_ListingDir,
  Serve_ListLooseFiles,
  SERVE_LOOSE_LISTING,
  Serve_ParseRange,
  Serve_SafePath,
} from "../../../src/platform/deno/serve_files.ts";

Deno.test("serve files: paths cannot escape their folder", () => {
  assertJson(Serve_SafePath("/"), "index.html", "root");
  assertJson(Serve_SafePath("/static/a%20b.pak"), "static/a b.pak", "ok");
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
    assertJson(Serve_SafePath(bad), null, bad);
  }
});

Deno.test("serve files: extension allowlist", () => {
  assert(Serve_IsAllowedGameFile("pak0.pak"), "pak allowed");
  assert(Serve_IsAllowedGameFile("demos/a.dem"), "dem allowed");
  // every music format cd_audio.ts looks for must be listed, or it isn't asked for
  for (const ext of cdAudioDetectMusicExtensions(null, true)) {
    assert(Serve_IsAllowedGameFile("music/track02." + ext), ext + " allowed");
  }
  // a loose CSQC font (loadfont) and IQM model are served and listed
  for (const name of ["fonts/a.ttf", "fonts/A.OTF", "models/a.iqm"]) {
    assert(Serve_IsAllowedGameFile(name), name + " allowed");
  }
  // MD3 models are not planned (docs/wiki/model.md)
  assert(Serve_IsAllowedGameFile("models/a.md3") === false, "md3 denied");
  assert(Serve_IsAllowedGameFile("id_rsa") === false, "id_rsa denied");
  assert(Serve_IsAllowedGameFile("cert.pem") === false, "pem denied");
});

Deno.test("serve files: byte ranges", () => {
  assertJson(Serve_ParseRange(null, 10), null, "none");
  assertJson(Serve_ParseRange("bytes=2-4", 10), { start: 2, end: 4 }, "a");
  assertJson(Serve_ParseRange("bytes=8-", 10), { start: 8, end: 9 }, "b");
  assertJson(Serve_ParseRange("bytes=-3", 10), { start: 7, end: 9 }, "c");
  assertJson(Serve_ParseRange("bytes=0-99", 10), { start: 0, end: 9 }, "d");
  assertJson(Serve_ParseRange("bytes=10-", 10), false, "past the end");
  assertJson(Serve_ParseRange("bytes=0-1,3-4", 10), null, "two ranges");
});

Deno.test("serve files: the listing's name is the engine's, and names its directory", () => {
  assertJson(SERVE_LOOSE_LISTING, LOOSE_LISTING_FILE, "same file name");
  assertJson(
    [
      Serve_ListingDir("static/" + LOOSE_LISTING_FILE),
      Serve_ListingDir("static/copper/" + LOOSE_LISTING_FILE),
      Serve_ListingDir("static/icaro/icaro/" + LOOSE_LISTING_FILE),
      Serve_ListingDir("static/copper/progs.dat"),
      Serve_ListingDir("index.html"),
    ],
    ["", "copper/", "icaro/icaro/", null, null],
    "listing directories",
  );
});

Deno.test("serve files: a listing skips dot files, nested paks and the listing itself", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(dir + "/a.pak", "pak");
    await Deno.writeTextFile(dir + "/note.txt", "hi");
    await Deno.writeTextFile(dir + "/.hidden.txt", "no");
    await Deno.writeTextFile(dir + "/" + SERVE_LOOSE_LISTING, "{}");
    await Deno.mkdir(dir + "/maps");
    await Deno.writeTextFile(dir + "/maps/e1m1.bsp", "bsp");
    await Deno.writeTextFile(dir + "/maps/nested.pak", "no");
    const body = await Serve_ListLooseFiles(dir);
    assertExists(body, "a directory lists");
    const { allPaks, files }: {
      allPaks: boolean;
      files: [name: string, ...rest: unknown[]][];
    } = JSON.parse(body);
    const listed = files.map(([name]) => name).sort();
    assertJson(listed, ["a.pak", "maps/e1m1.bsp", "note.txt"], "names");
    assert(allPaks === true, "names every pak");
    await Deno.symlink(dir + "/a.pak", dir + "/pak0.pak");
    const linked = await Serve_ListLooseFiles(dir);
    assertExists(linked, "lists with a link");
    assert(JSON.parse(linked).allPaks === false, "a linked pak isn't named");
    assert(await Serve_ListLooseFiles(dir + "/note.txt") === null, "a file");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
