// The developer tools' browser backend (tools/dev/browser_backend.js), the
// parts that need no browser: what ICARO_URL and open() it refuses, where
// shot writes, and the runner's flags. Sessions in a browser are checked by
// hand (tools/dev/README.md).

import {
  Dev_BrowserOptions,
  Dev_ContentPaks,
  Dev_LoopbackOrigin,
  Dev_ShotPath,
} from "../tools/dev/browser_backend.js";
import { dev_args, dev_options } from "../tools/dev/run.ts";

function assert(cond, message) {
  if (cond !== true) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${message}: expected ${b}, got ${a}`);
}

function assertThrows(fn, pattern, message) {
  try {
    fn();
  } catch (err) {
    assert(
      pattern.test(err.message),
      `${message}: wrong error: ${err.message}`,
    );
    return;
  }
  throw new Error(message + ": did not throw");
}

Deno.test("dev browser: ICARO_URL names this machine or is refused", () => {
  for (
    const [url, origin] of [
      ["http://127.0.0.1:8137/", "http://127.0.0.1:8137"],
      ["http://localhost:5173/?map=start", "http://localhost:5173"],
      ["https://[::1]:8000", "https://[::1]:8000"],
    ]
  ) {
    assertEqual(Dev_LoopbackOrigin(url), origin, url);
  }
  for (
    const url of [
      "http://example.com",
      "http://192.168.1.2:8137",
      "http://0.0.0.0:8137",
      "http://127.0.0.1.nip.io:8137",
      "http://localhost.example.com",
      "http://127.0.0.1@example.com/",
      "ftp://127.0.0.1/",
      "file:///tmp/index.html",
    ]
  ) {
    assertThrows(() => Dev_LoopbackOrigin(url), /on this machine/, url);
  }
});

Deno.test("dev browser: open refuses what the page can't be given", () => {
  assertEqual(
    Dev_BrowserOptions({ backend: "browser" }),
    {
      base: "librequake",
      game: null,
      renderer: null,
      size: [1280, 720],
      ref: null,
      checkout: null,
    },
    "the defaults",
  );
  assertEqual(
    Dev_BrowserOptions({ base: "id1", game: ["ad"] }).game,
    "ad",
    "a list of one game",
  );
  for (
    const [options, pattern] of [
      [{ bogus: 1 }, /no option bogus/],
      [{ base: "ctf" }, /base is one of/],
      [{ args: ["-nomonsters"] }, /no engine args/],
      [{ game: ["a", "b"] }, /one game directory/],
      [{ game: "../id1" }, /bad game directory/],
      [{ base: "icaro", game: "ad" }, /with base "icaro"/],
      [{ renderer: "webgl2" }, /renderer is one of/],
      [{ size: [640] }, /size is/],
      [{ ref: "HEAD", checkout: "/tmp" }, /not both/],
      [{ checkout: "other" }, /absolute path/],
    ]
  ) {
    assertThrows(
      () => Dev_BrowserOptions(options),
      pattern,
      JSON.stringify(options),
    );
  }
});

Deno.test("dev browser: the paks a base and game need", () => {
  assertEqual(
    Dev_ContentPaks("id1", "hipnotic"),
    ["static/pak0.pak", "static/hipnotic/pak0.pak"],
    "id's data is static/ itself",
  );
  assertEqual(
    Dev_ContentPaks("librequake", null),
    ["static/librequake/id1/pak0.pak"],
    "a base's id1",
  );
});

Deno.test("dev browser: a relative shot stays in tools/dev/out/", () => {
  const path = Dev_ShotPath("e1m1/door.png").replaceAll("\\", "/");
  assert(path.endsWith("/tools/dev/out/e1m1/door.png"), path);
  assertThrows(() => Dev_ShotPath("../door.png"), /leaves/, "parent");
  assertThrows(() => Dev_ShotPath("door.jpg"), /\.png/, "not a png");
});

Deno.test("dev-run: flags are open's defaults", () => {
  const parsed = dev_args([
    "--backend",
    "browser",
    "--renderer=webgl",
    "s.js",
  ]);
  assertEqual(
    parsed,
    { script: "s.js", defaults: { backend: "browser", renderer: "webgl" } },
    "parsed",
  );
  assertEqual(dev_args(["--size", "1", "s.js"]), null, "an unknown flag");
  assertEqual(dev_args(["a.js", "b.js"]), null, "two scripts");
  assertEqual(dev_args(["--backend"]), null, "a flag with no value");

  const { defaults } = parsed;
  assertEqual(
    dev_options({ base: "icaro" }, defaults),
    { backend: "browser", base: "icaro", renderer: "webgl" },
    "filled in",
  );
  assertEqual(
    dev_options({ backend: "headless" }, defaults),
    { backend: "headless" },
    "the script's backend wins, and takes no renderer",
  );
  assertEqual(
    dev_options({ renderer: "webgpu" }, defaults),
    { backend: "browser", renderer: "webgpu" },
    "the script's renderer wins",
  );
});
