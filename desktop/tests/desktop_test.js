// Comprehensive unit tests for the sandboxed Electron desktop host (desktop/):
// args.js, security.js, files.js (incl. symlink escape defense & ranges),
// store.js (atomic disk persistence & traversal rejection), preload.js/cjs,
// and host.js lifecycle + IPC origin checks.

import {
  assert,
  assertJson,
  assertRejects,
  assertThrows,
} from "../../tests/support/assert.js";
import { Desktop_ParseArgs } from "../args.js";
import { Desktop_CandidateEntries, Desktop_Handler } from "../files.js";
import {
  Desktop_IsAllowedGameFile,
  Desktop_IsPathWithinRoot,
  Desktop_ListingDir,
  DESKTOP_LOOSE_LISTING,
  Desktop_ParseRange,
  Desktop_SafePath,
} from "../paths.js";
import { LOOSE_LISTING_FILE } from "../../src/core/pak/pak_format.ts";
import {
  Desktop_BuildCSP,
  Desktop_BuildWebPreferences,
  Desktop_ConstantTimeEqual,
  Desktop_CreateLaunchToken,
  Desktop_IsAllowedNavigation,
  Desktop_IsLoopbackHost,
  Desktop_SecurityHeaders,
  Desktop_StripDangerousSwitches,
  Desktop_ValidateRequest,
} from "../security.js";
import {
  Desktop_CreateStore,
  Desktop_SafeSettingKey,
  Desktop_SafeStoreKey,
} from "../store.js";
import {
  DESKTOP_BRIDGE_METHODS,
  Desktop_CreateBridge,
  Desktop_ExposeBridge,
  DESKTOP_IPC_CHANNELS,
} from "../preload.js";
import {
  DESKTOP_PRELOAD_PATH,
  Desktop_RegisterIpc,
  Desktop_StartHost,
} from "../host.js";

// desktop/args.js

Deno.test("desktop args: parses native Quake CLI flags and +commands without URL round-trip", () => {
  const parsed = Desktop_ParseArgs([
    "-hipnotic",
    "-particles",
    "8192",
    "-listen",
    "4",
    "-renderer",
    "WebGL",
    "-certhash",
    "aabbcc",
    "+map",
    "hip1m1",
    "+skill",
    "2",
    "+fov",
    "100",
    "+m_pitch",
    "-0.022",
  ]);
  assertJson(
    parsed.argv,
    ["icaro", "-hipnotic", "-particles", "8192", "-listen", "4"],
    "native argv",
  );
  assertJson(
    parsed.startupCommands,
    ["map hip1m1", "skill 2", "fov 100", "m_pitch -0.022"],
    "startupCommands",
  );
  assertJson(parsed.renderer, "webgl", "renderer");
  assertJson(parsed.trustedCertHashes, ["aabbcc"], "cert hashes");
  assertJson(
    [parsed.basedir, parsed.lqMirror, parsed.base, parsed.messages],
    [null, null, null, []],
    "rest",
  );
});

Deno.test("desktop args: reports missing values, invalid renderer, and unknown args", () => {
  const parsed = Desktop_ParseArgs([
    "-game",
    "-renderer",
    "dx12",
    "-nonsense",
    "stray",
  ]);
  assertJson(parsed.argv, ["icaro"], "argv");
  assertJson(parsed.renderer, null, "renderer");
  assertJson(parsed.messages, [
    "-game needs a value",
    'Ignoring renderer "dx12" (expected webgpu, webgl)',
    "Ignoring argument -nonsense",
    "Ignoring argument stray",
  ], "messages");
});

Deno.test("desktop args: window size, console height, and accepted video flags", () => {
  const a = Desktop_ParseArgs([
    "-window",
    "-width",
    "1024",
    "-height",
    "600",
    "-bpp",
    "32",
    "-conwidth",
    "640",
    "-conheight",
    "300",
  ]);
  assertJson([a.width, a.height], [1024, 600], "size");
  assertJson(a.startupCommands, ["scr_conheight 300"], "conheight");
  assertJson([a.argv, a.messages], [["icaro"], []], "rest");
  const b = Desktop_ParseArgs(["-width", "800"]);
  assertJson([b.width, b.height], [800, 600], "height from width");
  const c = Desktop_ParseArgs(["-height", "600"]);
  assertJson([c.width, c.height], [800, 600], "width from height");
  const d = Desktop_ParseArgs(["-width", "10", "-conheight", "100", "-bpp"]);
  assertJson([d.width, d.height], [null, null], "bad size");
  assertJson(d.startupCommands, [], "bad conheight");
  assertJson(d.messages.length, 3, "messages");
});

Deno.test("desktop args: -dedicated [n] is dropped with a pointer to the server", () => {
  const parsed = Desktop_ParseArgs(["-dedicated", "6", "-nosound"]);
  assertJson(parsed.argv, ["icaro", "-nosound"], "argv");
  assertJson(parsed.messages.length, 1, "one message");
  const bare = Desktop_ParseArgs(["-dedicated", "+map", "e1m1"]);
  assertJson(bare.startupCommands, ["map e1m1"], "no count taken");
});

Deno.test("desktop args: -basedir defaults base to id1 unless -base overrides", () => {
  const a = Desktop_ParseArgs(["-basedir", "/q"]);
  assertJson([a.basedir, a.base], ["/q", "id1"], "alone");
  const b = Desktop_ParseArgs(["-base", "rerelease", "-basedir", "/q"]);
  assertJson([b.basedir, b.base], ["/q", "rerelease"], "with -base");
});

Deno.test("desktop args: -condebug reaches the engine's argv", () => {
  const parsed = Desktop_ParseArgs(["-condebug", "+map", "start"]);
  assertJson(parsed.argv.includes("-condebug"), true, "argv");
  assertJson(parsed.messages, [], "no complaint");
});

// desktop/security.js

/** The whole BrowserWindow webPreferences policy, every key pinned. */
const DESKTOP_WEB_PREFERENCES = {
  preload: "/app/desktop/preload.cjs",
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  enableRemoteModule: false,
  spellcheck: false,
};

Deno.test("desktop security: webPreferences enforce sandbox, contextIsolation, and no nodeIntegration", () => {
  const prefs = Desktop_BuildWebPreferences("/app/desktop/preload.cjs");
  assertJson(prefs, DESKTOP_WEB_PREFERENCES, "exact policy");
  assert(Object.isFrozen(prefs), "frozen");
  assertThrows(
    () => Desktop_BuildWebPreferences(""),
    /preloadPath is required/,
    "preload required",
  );
});

Deno.test("desktop security: strips dangerous Chromium switches", () => {
  const { safeArgv, stripped } = Desktop_StripDangerousSwitches([
    "--remote-debugging-port=9222",
    "--remote-debugging-port",
    "9223",
    "--no-sandbox",
    "--disable-web-security",
    "-hipnotic",
    "+map",
    "e1m1",
  ]);
  assertJson(safeArgv, ["-hipnotic", "+map", "e1m1"], "safeArgv");
  assertJson(
    stripped,
    [
      "--remote-debugging-port=9222",
      "--remote-debugging-port",
      "9223",
      "--no-sandbox",
      "--disable-web-security",
    ],
    "stripped",
  );
});

Deno.test("desktop CSP allows the same script and frame hosts as the client Worker", async () => {
  const { Client_Headers } = await import("../../web/build/bundle.js");
  const headers = await Client_Headers("<html></html>");
  const clientCsp = headers.split("\n").find((l) =>
    l.trim().startsWith("Content-Security-Policy:")
  ).trim().slice("Content-Security-Policy:".length).trim();
  const hosts = (csp, name) => {
    const d = csp.split(";").map((x) => x.trim()).find((x) =>
      x.startsWith(name + " ")
    );
    return (d === undefined ? [] : d.split(/\s+/).slice(1))
      .filter((x) => x.startsWith("https:"));
  };
  const desktopCsp = Desktop_BuildCSP();
  for (const name of ["script-src", "frame-src"]) {
    const want = hosts(clientCsp, name);
    assert(want.length > 0, `client ${name} names a host`);
    const got = hosts(desktopCsp, name);
    for (const host of want) {
      assert(got.includes(host), `desktop ${name} allows ${host}`);
    }
  }
});

Deno.test("desktop security: CSP, launch token, host/origin/token validation, and navigation guard", () => {
  const csp = Desktop_BuildCSP();
  for (
    const directive of [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval' https://challenges.cloudflare.com",
      "frame-src https://challenges.cloudflare.com",
      "worker-src 'self'",
      "connect-src 'self' https: wss: ws://127.0.0.1:* ws://localhost:*",
      "object-src 'none'",
      "frame-ancestors 'none'",
    ]
  ) {
    assert(csp.includes(directive), `CSP contains ${directive}`);
  }
  const secHeaders = Desktop_SecurityHeaders();
  assert(
    secHeaders.some(([k, v]) => k === "Content-Security-Policy" && v === csp),
    "CSP in security headers",
  );

  const tok1 = Desktop_CreateLaunchToken();
  const tok2 = Desktop_CreateLaunchToken();
  assert(/^[0-9a-f]{64}$/.test(tok1), "64 hex chars");
  assert(tok1 !== tok2, "unique tokens");
  assert(Desktop_ConstantTimeEqual(tok1, tok1), "equal");
  assert(!Desktop_ConstantTimeEqual(tok1, tok2), "not equal");
  assert(!Desktop_ConstantTimeEqual(tok1, tok1.slice(0, 10)), "diff length");

  assert(Desktop_IsLoopbackHost("127.0.0.1:4321"), "loopback ok");
  assert(!Desktop_IsLoopbackHost("evil.com:4321"), "non-loopback rejected");
  assert(!Desktop_IsLoopbackHost("127.0.0.1:99999"), "bad port rejected");

  const host = "127.0.0.1:4321";
  const makeReq = (headers) => new Request("http://" + host + "/", { headers });

  assert(
    Desktop_ValidateRequest(
      makeReq({ host, "x-icaro-token": tok1 }),
      { host, token: tok1 },
    ).ok,
    "valid header token",
  );
  assert(
    Desktop_ValidateRequest(
      makeReq({
        host,
        origin: "http://" + host,
        authorization: "Bearer " + tok1,
      }),
      { host, token: tok1 },
    ).ok,
    "valid bearer token + matching origin",
  );
  assert(
    !Desktop_ValidateRequest(
      makeReq({ host, "x-icaro-token": "wrong" }),
      { host, token: tok1 },
    ).ok,
    "wrong token rejected",
  );
  assert(
    !Desktop_ValidateRequest(
      makeReq({ host, origin: "https://evil.example", "x-icaro-token": tok1 }),
      { host, token: tok1 },
    ).ok,
    "cross-origin rejected",
  );

  assert(
    Desktop_IsAllowedNavigation(
      "http://127.0.0.1:4321/index.html",
      "http://127.0.0.1:4321",
    ),
    "same origin allowed",
  );
  assert(
    !Desktop_IsAllowedNavigation(
      "https://evil.example/",
      "http://127.0.0.1:4321",
    ),
    "external origin blocked",
  );
  assert(
    !Desktop_IsAllowedNavigation("file:///etc/passwd", "http://127.0.0.1:4321"),
    "file URL blocked",
  );
});

// desktop/files.js

Deno.test("desktop files: paths cannot escape their folder", () => {
  assertJson(Desktop_SafePath("/"), "index.html", "root");
  assertJson(Desktop_SafePath("/static/a%20b.pak"), "static/a b.pak", "ok");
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
    assertJson(Desktop_SafePath(bad), null, bad);
  }
});

Deno.test("desktop files: candidates and extension allowlist", () => {
  assert(Desktop_IsAllowedGameFile("pak0.pak"), "pak allowed");
  assert(Desktop_IsAllowedGameFile("demos/a.dem"), "dem allowed");
  assert(!Desktop_IsAllowedGameFile("id_rsa"), "id_rsa denied");
  assert(!Desktop_IsAllowedGameFile("cert.pem"), "pem denied");

  const Desktop_Candidates = (path, roots) =>
    Desktop_CandidateEntries(path, roots).map((e) => e.filePath);
  const roots = { dist: "/d/", basedir: "/q", lqMirror: null };
  assertJson(
    Desktop_Candidates("static/pak0.pak", roots),
    ["/q/id1/pak0.pak"],
    "id1's pak",
  );
  assertJson(
    Desktop_Candidates("static/hipnotic/pak0.pak", roots),
    [
      "/d/static/hipnotic/pak0.pak",
      "/q/hipnotic/pak0.pak",
      "/q/id1/hipnotic/pak0.pak",
    ],
    "game folder",
  );
  assertJson(
    Desktop_Candidates("static/id_rsa", roots),
    ["/d/static/id_rsa"],
    "non-game file",
  );

  const lqRoots = { dist: "/d", basedir: null, lqMirror: "/m" };
  const prefix = "static/librequake/v0.09-beta/";
  assertJson(
    Desktop_Candidates(prefix + "lite.zip", lqRoots),
    ["/m/lite.zip"],
    "zip",
  );
  assertJson(Desktop_Candidates(prefix + "key.pem", lqRoots), [], "other");
  assertJson(Desktop_Candidates(prefix + "a/b.zip", lqRoots), [], "nested");
});

Deno.test("desktop files: byte ranges", () => {
  assertJson(Desktop_ParseRange(null, 10), null, "none");
  assertJson(Desktop_ParseRange("bytes=2-4", 10), { start: 2, end: 4 }, "a");
  assertJson(Desktop_ParseRange("bytes=8-", 10), { start: 8, end: 9 }, "b");
  assertJson(Desktop_ParseRange("bytes=-3", 10), { start: 7, end: 9 }, "c");
  assertJson(Desktop_ParseRange("bytes=0-99", 10), { start: 0, end: 9 }, "d");
  assertJson(Desktop_ParseRange("bytes=10-", 10), false, "past the end");
  assertJson(Desktop_ParseRange("bytes=0-1,3-4", 10), null, "two ranges");
});

Deno.test("desktop paths: containment needs a separator after the root", () => {
  assert(Desktop_IsPathWithinRoot("/q/id1/pak0.pak", "/q"), "inside");
  assert(Desktop_IsPathWithinRoot("/q/a", "/q/"), "root with slash");
  assert(Desktop_IsPathWithinRoot("/q", "/q"), "the root itself");
  assert(!Desktop_IsPathWithinRoot("/qq/a", "/q"), "sibling prefix");
  assert(!Desktop_IsPathWithinRoot("/etc/passwd", "/q"), "outside");
});

Deno.test("desktop files: handler enforces host, token, ranges, and blocks symlink escapes", async () => {
  const dir = await Deno.makeTempDir();
  const basedir = await Deno.makeTempDir();
  const outside = await Deno.makeTempDir();
  const token = Desktop_CreateLaunchToken();

  try {
    await Deno.writeTextFile(dir + "/index.html", "0123456789");
    await Deno.writeTextFile(dir + "/_headers", "/*\n");
    // client-build's paks: the engine's, and the base -base icaro reads
    await Deno.mkdir(dir + "/static/icaro/id1", { recursive: true });
    await Deno.writeTextFile(dir + "/static/icaro/id1/pak0.pak", "PACKBASE");
    await Deno.writeTextFile(dir + "/static/icaro/engine.pak", "PACKENG");
    await Deno.mkdir(basedir + "/id1", { recursive: true });
    await Deno.writeTextFile(basedir + "/id1/pak0.pak", "PACKDATA");
    await Deno.writeTextFile(outside + "/secret.pak", "TOPSECRET");
    // Symlink inside basedir pointing outside basedir must be blocked!
    await Deno.symlink(outside + "/secret.pak", basedir + "/id1/pak1.pak");
    // loose files, and a game directory with no pak0.pak
    await Deno.mkdir(basedir + "/id1/maps", { recursive: true });
    await Deno.writeTextFile(basedir + "/id1/maps/e1m1.lit", "LIT");
    await Deno.writeTextFile(basedir + "/id1/.hidden.cfg", "x");
    await Deno.writeTextFile(outside + "/secret.cfg", "TOPSECRET");
    await Deno.symlink(outside + "/secret.cfg", basedir + "/id1/link.cfg");
    await Deno.mkdir(basedir + "/bare", { recursive: true });
    await Deno.writeTextFile(basedir + "/bare/progs.dat", "PROGS");

    const handle = Desktop_Handler({
      host: "127.0.0.1:4321",
      roots: { dist: dir, basedir, lqMirror: null },
      headers: [["x-test", "yes"]],
      token,
    });
    const get = (path, headers = {}, method = "GET") =>
      handle(
        new Request("http://127.0.0.1:4321" + path, {
          method,
          headers: {
            host: "127.0.0.1:4321",
            "x-icaro-token": token,
            ...headers,
          },
        }),
      );

    const whole = await get("/");
    assertJson(
      [whole.status, whole.headers.get("x-test"), await whole.text()],
      [200, "yes", "0123456789"],
      "whole",
    );
    const part = await get("/index.html", { range: "bytes=2-4" });
    assertJson(
      [part.status, part.headers.get("content-range"), await part.text()],
      [206, "bytes 2-4/10", "234"],
      "range",
    );
    const head = await get("/", {}, "HEAD");
    assertJson(
      [head.status, head.headers.get("content-length"), head.body],
      [200, "10", null],
      "HEAD",
    );
    const pak0 = await get("/static/pak0.pak");
    assertJson([pak0.status, await pak0.text()], [200, "PACKDATA"], "pak0");
    const basePak = await get("/static/icaro/id1/pak0.pak", {
      range: "bytes=0-3",
    });
    assertJson(
      [basePak.status, await basePak.text()],
      [206, "PACK"],
      "bundled base pak",
    );
    const enginePak = await get("/static/icaro/engine.pak");
    assertJson(
      [enginePak.status, await enginePak.text()],
      [200, "PACKENG"],
      "bundled engine pak",
    );
    // Symlink escaping basedir MUST be rejected
    const escape = await get("/static/pak1.pak");
    assertJson(escape.status, 404, "symlink escape blocked");

    // A game directory's listing of loose files: its top-level paks, no
    // dotfiles or symlinks; any directory has one, a missing one none
    const id1 = await get("/static/" + DESKTOP_LOOSE_LISTING);
    assertJson(
      [id1.status, await id1.json()],
      [200, { files: [["maps/e1m1.lit", 3], ["pak0.pak", 8]] }],
      "id1 listing",
    );
    const bare = await get("/static/bare/" + DESKTOP_LOOSE_LISTING);
    assertJson(
      [bare.status, await bare.json()],
      [200, { files: [["progs.dat", 5]] }],
      "pak-less game directory listing",
    );
    assertJson(
      (await get("/static/typo/" + DESKTOP_LOOSE_LISTING)).status,
      404,
      "missing game directory",
    );
    assertJson(
      (await get("/static/maps/" + DESKTOP_LOOSE_LISTING)).status,
      404,
      "id1's maps/ is no game directory",
    );
    assertJson(
      (await get("/static/" + DESKTOP_LOOSE_LISTING, {
        "x-icaro-token": "bad",
      })).status,
      403,
      "a listing needs the token",
    );

    assertJson((await get("/", { range: "bytes=20-" })).status, 416, "416");
    assertJson((await get("/", { host: "evil:4321" })).status, 403, "host");
    assertJson(
      (await get("/", { "x-icaro-token": "bad" })).status,
      403,
      "bad token",
    );
    assertJson((await get("/", {}, "POST")).status, 405, "POST");
    assertJson((await get("/_headers")).status, 404, "_headers");
    assertJson((await get("/none")).status, 404, "missing");
  } finally {
    await Deno.remove(dir, { recursive: true });
    await Deno.remove(basedir, { recursive: true });
    await Deno.remove(outside, { recursive: true });
  }
});

// desktop/store.js

Deno.test("desktop store: qconsole.log is emptied by reset and appended in order", async () => {
  const dataDir = await Deno.makeTempDir();
  try {
    const store = Desktop_CreateStore(dataDir);
    await Deno.writeTextFile(store.logPath, "old run\n");
    store.resetConsoleLog();
    store.appendConsoleLog("LOG started\n");
    store.appendConsoleLog("Console initialized.\n");
    assertJson(
      await Deno.readTextFile(dataDir + "/qconsole.log"),
      "LOG started\nConsole initialized.\n",
      "log text",
    );
    let threw = false;
    try {
      store.appendConsoleLog(5);
    } catch {
      threw = true;
    }
    assertJson(threw, true, "non-text refused");
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("desktop ipc: the log channel writes only when -condebug was given", () => {
  const handlers = new Map();
  const ipcMain = {
    handle: (channel, fn) => handlers.set(channel, fn),
    removeHandler: () => {},
  };
  const appended = [];
  const store = {
    appendConsoleLog: (text) => appended.push(text),
    getSettingsSnapshot: () => ({}),
  };
  const event = { senderFrame: { url: "http://127.0.0.1:1/index.html" } };
  const channel = DESKTOP_IPC_CHANNELS.logAppend;

  Desktop_RegisterIpc(ipcMain, {
    allowedOrigin: "http://127.0.0.1:1",
    bootConfig: {},
    store,
  });
  let refused = false;
  try {
    handlers.get(channel)(event, "x");
  } catch {
    refused = true;
  }
  assertJson([refused, appended], [true, []], "off by default");

  Desktop_RegisterIpc(ipcMain, {
    allowedOrigin: "http://127.0.0.1:1",
    bootConfig: {},
    store,
    conDebug: true,
  });
  handlers.get(channel)(event, "x");
  assertJson(appended, ["x"], "on with -condebug");
});

Deno.test("desktop store: atomic settings.json & userdata persistence and traversal rejection", async () => {
  const dataDir = await Deno.makeTempDir();
  try {
    const store = Desktop_CreateStore(dataDir);
    assertJson(store.kind, "desktop", "kind");
    assertJson(await store.loadSettings(), {}, "empty initial settings");

    store.setSetting("quake_cvar_fov", "110");
    store.setSetting("icaro_played", "1");
    assertJson(
      store.getSettingsSnapshot(),
      { quake_cvar_fov: "110", icaro_played: "1" },
      "settings snapshot",
    );
    let fileThere = true;
    try {
      await Deno.stat(store.settingsPath);
    } catch {
      fileThere = false;
    }
    assertJson(fileThere, false, "settings.json waits for the write timer");
    store.flushSettings();

    const pakBytes = new Uint8Array([0x50, 0x41, 0x43, 0x4b, 1, 2, 3, 4]);
    await store.put("static/pak0.pak", pakBytes);
    await store.put("demos/run1.dem", new Uint8Array([9, 8, 7]));

    assertJson(
      await store.list(),
      [
        { key: "demos/run1.dem", size: 3 },
        { key: "static/pak0.pak", size: 8 },
      ],
      "listed",
    );
    assertJson(
      Array.from(await store.get("static/pak0.pak")),
      Array.from(pakBytes),
      "read back pak",
    );

    // Verify no leftover .tmp-* files in dataDir or userdataDir
    for await (const entry of Deno.readDir(dataDir)) {
      assert(!entry.name.startsWith(".tmp-"), "no temp file in dataDir");
    }
    for await (const entry of Deno.readDir(store.userdataDir)) {
      assert(!entry.name.startsWith(".tmp-"), "no temp file in userdataDir");
    }

    // Reload from disk in a fresh store instance
    const reloaded = Desktop_CreateStore(dataDir);
    assertJson(
      await reloaded.loadSettings(),
      { quake_cvar_fov: "110", icaro_played: "1" },
      "reloaded settings",
    );
    reloaded.removeSetting("icaro_played");
    assertJson(
      reloaded.getSettingsSnapshot(),
      { quake_cvar_fov: "110" },
      "setting removed",
    );
    // the quit path writes before returning
    reloaded.flushSettings();
    assertJson(
      JSON.parse(await Deno.readTextFile(reloaded.settingsPath)),
      { quake_cvar_fov: "110" },
      "removal written by flushSettings",
    );
    await reloaded.remove("demos/run1.dem");
    assertJson(await reloaded.get("demos/run1.dem"), null, "demo removed");

    // Traversal / invalid key rejection
    for (
      const badKey of [
        "",
        "../etc/passwd",
        "static/../secret",
        "/etc/passwd",
        "static/file/",
        "static\\pak0.pak",
        "c:pak0.pak",
        ".hidden",
        "static/.hidden",
        "bad\0key",
      ]
    ) {
      assertThrows(
        () => Desktop_SafeStoreKey(badKey),
        /^Invalid store key/,
        `bad store key ${badKey}`,
      );
      await assertRejects(
        () => reloaded.put(badKey, new Uint8Array([1])),
        /^Invalid store key/,
        badKey,
      );
    }

    for (
      const badSetting of ["", "__proto__", "constructor", "prototype", "a\0b"]
    ) {
      assertThrows(
        () => Desktop_SafeSettingKey(badSetting),
        /^Invalid setting key/,
        `bad setting key ${badSetting}`,
      );
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("desktop store: the write timer writes the latest settings", async () => {
  const dataDir = await Deno.makeTempDir();
  try {
    const store = Desktop_CreateStore(dataDir, 5);
    await store.loadSettings();
    store.setSetting("a", "1");
    store.setSetting("a", "2");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assertJson(
      JSON.parse(await Deno.readTextFile(store.settingsPath)),
      { a: "2" },
      "timer wrote the newest value",
    );
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("desktop store: a failed settings write is retried by the next flush", async () => {
  const dataDir = await Deno.makeTempDir();
  try {
    const store = Desktop_CreateStore(dataDir);
    await store.loadSettings();
    store.setSetting("a", "1");
    await Deno.remove(dataDir, { recursive: true });
    assertThrows(
      () => store.flushSettings(),
      /^ENOENT/,
      "write into a missing folder",
    );
    await Deno.mkdir(dataDir);
    store.flushSettings();
    assertJson(
      JSON.parse(await Deno.readTextFile(store.settingsPath)),
      { a: "1" },
      "still dirty after the failure, written by the next flush",
    );
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

// desktop/preload.js & desktop/preload.cjs

Deno.test("desktop preload: exposes only the frozen IPC methods and preload.cjs matches", async () => {
  const invoked = [];
  const fakeIpcRenderer = {
    invoke(channel, ...args) {
      invoked.push([channel, ...args]);
      return Promise.resolve("ok");
    },
  };
  let exposedName = null;
  let exposedApi = null;
  const fakeContextBridge = {
    exposeInMainWorld(name, api) {
      exposedName = name;
      exposedApi = api;
    },
  };

  assertThrows(
    () => Desktop_CreateBridge(null),
    /valid ipcRenderer is required/,
    "rejects missing ipcRenderer",
  );
  const bridge = Desktop_ExposeBridge(fakeContextBridge, fakeIpcRenderer);
  assertJson(exposedName, "__icaroDesktop", "global name");
  assertJson(
    Object.keys(exposedApi).sort(),
    [...DESKTOP_BRIDGE_METHODS].sort(),
    "exact 8 methods",
  );
  assert(Object.isFrozen(bridge), "bridge is frozen");

  // Every method, with keys and values that need String() and both byte
  // types; the log is each invoke's channel and arguments.
  const exercise = async (api, log) => {
    await api.getBootConfig();
    await api.settingsSet(7, 1.5);
    await api.settingsRemove(7);
    await api.storeList();
    await api.storeGet(8);
    await api.storePut(9, new Uint8Array([1, 2]));
    await api.storePut("static/b.dat", new Uint8Array([3, 4]).buffer);
    await api.storeRemove(10);
    await api.logAppend(11);
    await assertRejects(
      () => api.storePut("static/pak0.pak", "not-bytes"),
      /expects Uint8Array/,
      "storePut rejects strings",
    );
    return log.map((call) =>
      call.map((arg) =>
        arg instanceof Uint8Array ? { u8: Array.from(arg) } : [typeof arg, arg]
      )
    );
  };
  const esmLog = await exercise(bridge, invoked);
  const C = DESKTOP_IPC_CHANNELS;
  assertJson(
    esmLog,
    [
      [["string", C.bootConfig]],
      [["string", C.settingsSet], ["string", "7"], ["string", "1.5"]],
      [["string", C.settingsRemove], ["string", "7"]],
      [["string", C.storeList]],
      [["string", C.storeGet], ["string", "8"]],
      [["string", C.storePut], ["string", "9"], { u8: [1, 2] }],
      [["string", C.storePut], ["string", "static/b.dat"], { u8: [3, 4] }],
      [["string", C.storeRemove], ["string", "10"]],
      [["string", C.logAppend], ["string", "11"]],
    ],
    "ESM bridge invokes",
  );

  // Verify desktop/preload.cjs mirrors desktop/preload.js identically
  const cjsCode = await Deno.readTextFile(
    new URL("../preload.cjs", import.meta.url),
  );
  let cjsExposed = null;
  const cjsInvoked = [];
  const fakeRequire = (mod) => {
    assertJson(mod, "electron", "preload.cjs requires only electron");
    return {
      contextBridge: {
        exposeInMainWorld(name, api) {
          assertJson(name, "__icaroDesktop", "cjs global name");
          cjsExposed = api;
        },
      },
      ipcRenderer: {
        invoke(channel, ...args) {
          cjsInvoked.push([channel, ...args]);
          return Promise.resolve("ok");
        },
      },
    };
  };
  new Function("require", cjsCode)(fakeRequire);
  assert(cjsExposed !== null && Object.isFrozen(cjsExposed), "cjs frozen api");
  assertJson(
    Object.keys(cjsExposed).sort(),
    [...DESKTOP_BRIDGE_METHODS].sort(),
    "cjs exposes exactly the same methods",
  );
  assertJson(
    await exercise(cjsExposed, cjsInvoked),
    esmLog,
    "cjs invokes the same channels with the same arguments",
  );
});

// desktop/host.js end-to-end with injected Electron primitives

Deno.test("desktop host: a window without the popup or navigation hook fails to start", async () => {
  const dataDir = await Deno.makeTempDir();
  const fullContents = () => ({
    session: { webRequest: { onBeforeSendHeaders() {} } },
    on() {},
    setWindowOpenHandler() {},
  });
  try {
    for (const missing of ["on", "setWindowOpenHandler"]) {
      let loaded = false;
      await assertRejects(
        () =>
          Desktop_StartHost({
            argv: [],
            distDir: dataDir,
            dataDir,
            electron: {
              ipcMain: { handle() {}, removeHandler() {} },
              BrowserWindow: class {
                constructor() {
                  this.webContents = fullContents();
                  delete this.webContents[missing];
                }
                on() {}
                loadURL() {
                  loaded = true;
                  return Promise.resolve();
                }
              },
            },
            createServer: () =>
              Promise.resolve({
                host: "127.0.0.1:41337",
                url: "http://127.0.0.1:41337/",
                close: () => Promise.resolve(),
              }),
          }),
        // the TypeError of calling the missing method
        new RegExp("\\b" + missing + " is not a function"),
        "no webContents." + missing,
      );
      assertJson(loaded, false, "page not loaded without " + missing);
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("desktop host: boots loopback server, validates webPreferences, and enforces IPC origin", async () => {
  const distDir = await Deno.makeTempDir();
  const dataDir = await Deno.makeTempDir();
  await Deno.writeTextFile(distDir + "/index.html", "<!doctype html>ok");

  const handlers = new Map();
  let createdOpts = null;
  let loadedUrl = null;
  let beforeSendHook = null;
  let willNavigateHook = null;
  let windowOpenHandler = null;

  const fakeElectron = {
    ipcMain: {
      handle(channel, fn) {
        handlers.set(channel, fn);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
    BrowserWindow: class {
      constructor(opts) {
        createdOpts = opts;
        this.webContents = {
          session: {
            webRequest: {
              onBeforeSendHeaders(_filter, fn) {
                beforeSendHook = fn;
              },
            },
          },
          on(event, fn) {
            if (event === "will-navigate") willNavigateHook = fn;
          },
          setWindowOpenHandler(fn) {
            windowOpenHandler = fn;
          },
        };
      }
      on() {}
      loadURL(url) {
        loadedUrl = url;
        return Promise.resolve();
      }
    },
  };

  let host = null;
  let handleReq = null;
  try {
    host = await Desktop_StartHost({
      argv: ["--no-sandbox", "-hipnotic", "+map", "hip1m1"],
      distDir,
      dataDir,
      electron: fakeElectron,
      createServer: ({ roots, headers, token }) => {
        const fakeHost = "127.0.0.1:41337";
        handleReq = Desktop_Handler({ host: fakeHost, roots, headers, token });
        return Promise.resolve({
          host: fakeHost,
          port: 41337,
          url: "http://" + fakeHost + "/",
          close: () => Promise.resolve(),
        });
      },
    });

    assert(loadedUrl === host.url, "window loaded loopback URL");
    assertJson(
      createdOpts.webPreferences,
      { ...DESKTOP_WEB_PREFERENCES, preload: DESKTOP_PRELOAD_PATH },
      "hardened webPreferences used",
    );
    assertJson(
      [createdOpts.width, createdOpts.height],
      [1280, 800],
      "default window size",
    );
    assert(beforeSendHook !== null, "token injector registered");
    assertJson(windowOpenHandler(), { action: "deny" }, "popups denied");

    // Verify will-navigate blocks external URLs
    let prevented = false;
    willNavigateHook(
      { preventDefault: () => (prevented = true) },
      "https://evil.example/",
    );
    assertJson(prevented, true, "external navigation blocked");

    // Verify IPC accepts trusted loopback origin and rejects untrusted origins
    const trustedEvent = { senderFrame: { url: host.url } };
    const untrustedEvent = { senderFrame: { url: "https://evil.example/" } };

    assertThrows(
      () => handlers.get(DESKTOP_IPC_CHANNELS.bootConfig)(untrustedEvent),
      /untrusted origin/,
      "untrusted IPC rejected",
    );

    const boot = handlers.get(DESKTOP_IPC_CHANNELS.bootConfig)(trustedEvent);
    assertJson(boot.argv, ["icaro", "-hipnotic"], "boot argv");
    assertJson(boot.startupCommands, ["map hip1m1"], "boot startupCommands");

    await handlers.get(DESKTOP_IPC_CHANNELS.settingsSet)(
      trustedEvent,
      "quake_cvar_fov",
      "100",
    );
    const boot2 = handlers.get(DESKTOP_IPC_CHANNELS.bootConfig)(trustedEvent);
    assertJson(
      boot2.initialSettings.quake_cvar_fov,
      "100",
      "setting persisted",
    );

    // settings.json is written on a timer, or by shutdown / quit
    host.store.flushSettings();
    const onDisk = JSON.parse(
      await Deno.readTextFile(dataDir + "/settings.json"),
    );
    assertJson(onDisk.quake_cvar_fov, "100", "setting written to disk");

    // Verify request token validation via the wired handler
    const noTok = await handleReq(
      new Request(host.url, { headers: { host: host.host } }),
    );
    assertJson(noTok.status, 403, "missing token rejected");

    let injectedHeaders = null;
    beforeSendHook({ requestHeaders: {} }, ({ requestHeaders }) => {
      injectedHeaders = requestHeaders;
    });
    const withTok = await handleReq(
      new Request(host.url, {
        headers: { host: host.host, ...injectedHeaders },
      }),
    );
    assertJson(withTok.status, 200, "injected token accepted");
    assertJson(await withTok.text(), "<!doctype html>ok", "body matches");
  } finally {
    if (host !== null) await host.shutdown();
    await Deno.remove(distDir, { recursive: true });
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("desktop paths: the listing's name is the engine's, and names its directory", () => {
  assertJson(DESKTOP_LOOSE_LISTING, LOOSE_LISTING_FILE, "same file name");
  assertJson(
    [
      Desktop_ListingDir("static/" + LOOSE_LISTING_FILE),
      Desktop_ListingDir("static/copper/" + LOOSE_LISTING_FILE),
      Desktop_ListingDir("static/icaro/id1/" + LOOSE_LISTING_FILE),
      Desktop_ListingDir("static/copper/progs.dat"),
      Desktop_ListingDir("index.html"),
    ],
    ["", "copper/", "icaro/id1/", null, null],
    "listing directories",
  );
});

Deno.test("desktop args: -safe and -nojoy reach the engine, memory-pool flags are dropped", () => {
  const parsed = Desktop_ParseArgs([
    "-safe",
    "-nojoy",
    "-heapsize",
    "32000",
    "-zone",
    "512",
    "-minmemory",
    "-nolan",
    "+map",
    "e1m1",
  ]);
  assertJson(parsed.argv, ["icaro", "-safe", "-nojoy"], "argv");
  assertJson(parsed.startupCommands, ["map e1m1"], "startupCommands");
  assertJson(parsed.messages, [], "messages");
});
