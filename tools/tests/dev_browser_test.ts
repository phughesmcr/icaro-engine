// The developer tools' browser backend (tools/dev/browser_backend.ts), the
// parts that need no browser: what ICARO_URL and open() it refuses, where
// shot writes, and the runner's flags. One test starts the session's Vite
// server, and with Chromium installed three drive a session (the network
// block, a session ended in open, and screenshot's image).

import { fileURLToPath } from "node:url";

import {
  assert,
  assertJson,
  assertRejects,
  assertThrows,
} from "../../tests/support/assert.ts";
import { dev_backend } from "../../apps/headless/mcp/sessions.ts";
import {
  Dev_BrowserOptions,
  Dev_CheckMounted,
  Dev_ContentFiles,
  Dev_LoopbackOrigin,
  Dev_ObserveArgs,
  Dev_OffLoopback,
  Dev_RequirePaks,
  Dev_ShotPath,
  Dev_StepArgs,
} from "../dev/browser_backend.ts";
import { dev_args, dev_options } from "../dev/run.ts";
import { required } from "../../tests/support/required.ts";
import { stubGlobal } from "../../tests/support/stub_global.ts";
import type { BrowserEndProbe } from "./fixtures/browser_end_probe.ts";
import type { LoopbackBlockProbe } from "./fixtures/loopback_block_probe.ts";
import type { OpArgsProbe } from "./fixtures/op_args_probe.ts";
import type { ScreenshotProbe, Shot } from "./fixtures/screenshot_probe.ts";

/** What a probe prints when there is no Chromium */
interface Skipped {
  skip: string;
}

Deno.test("dev browser: ICARO_URL names this machine or is refused", () => {
  for (
    const [url, origin] of [
      ["http://127.0.0.1:8137/", "http://127.0.0.1:8137"],
      ["http://localhost:5173/?map=start", "http://localhost:5173"],
      ["https://[::1]:8000", "https://[::1]:8000"],
    ]
  ) {
    assertJson(Dev_LoopbackOrigin(url), origin, url);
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
  assertJson(
    Dev_BrowserOptions({ backend: "browser" }),
    {
      base: "librequake",
      game: null,
      renderer: null,
      size: [1280, 720],
      ref: null,
      checkout: null,
      headed: false,
    },
    "the defaults",
  );
  assertJson(
    Dev_BrowserOptions({ base: "id1", game: ["ad"] }).game,
    "ad",
    "a list of one game",
  );
  const refused: [options: Record<string, unknown>, pattern: RegExp][] = [
    [{ bogus: 1 }, /no option bogus/],
    [{ base: "ctf" }, /base is one of/],
    [{ args: ["-nomonsters"] }, /no engine args/],
    [{ game: ["a", "b"] }, /one game directory/],
    [{ game: "../id1" }, /bad game directory/],
    [{ game: "-hipnotic" }, /bad game directory/],
    [{ game: "music" }, /bad game directory/],
    [{ renderer: "webgl2" }, /renderer is one of/],
    [{ size: [640] }, /size is/],
    [{ ref: "HEAD", checkout: "/tmp" }, /not both/],
    [{ ref: 5 }, /bad ref 5/],
    [{ checkout: "other" }, /absolute path/],
    [{ headed: "yes" }, /headed is true or false/],
  ];
  for (const [options, pattern] of refused) {
    assertThrows(
      () => Dev_BrowserOptions(options),
      pattern,
      JSON.stringify(options),
    );
  }
});

Deno.test("dev browser: open takes one object, not a list", async () => {
  const root = new URL("../../", import.meta.url);
  const dir = await Deno.makeTempDir({ prefix: "icaro-dev-browser-" });
  try {
    const { command, args } = dev_backend("browser", dir, root);
    await using child = new Deno.Command(command, {
      args,
      cwd: fileURLToPath(root),
      stdin: "piped",
      stdout: "piped",
      stderr: "null",
    }).spawn();
    const input = child.stdin.getWriter();
    const requests = [
      { id: 1, op: "open", args: [["icaro"]] },
      { id: 2, op: "close", args: [] },
    ];
    for (const request of requests) {
      await input.write(
        new TextEncoder().encode(JSON.stringify(request) + "\n"),
      );
    }
    await input.close();
    const replies = (await new Response(child.stdout).text()).trim().split("\n")
      .map((line) => JSON.parse(line));
    assertJson(
      replies.find((r) => r.id === 1),
      { id: 1, ok: false, error: "open: the arguments are one object" },
      "refused",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("dev browser: step refuses a field of another type", () => {
  const step = {
    tics: 36,
    buttons: ["forward", "attack"],
    yaw: 10,
    pitch: -5,
    face: 90,
    impulse: 2,
    hold: true,
    format: "json",
    ents: 5,
    map: 21,
  };
  assertJson(Dev_StepArgs(step), step, "every field");
  assertJson(Dev_StepArgs({}), {}, "none");
  assertJson(Dev_StepArgs({ buttons: null }), { buttons: null }, "released");
  assertJson(Dev_StepArgs({ buttons: "jump" }), { buttons: "jump" }, "one");
  for (const map of [true, false]) {
    assertJson(Dev_StepArgs({ map }), { map }, "a map of the default size");
  }
  const left_out = ["map", "ents", "yaw", "pitch", "face", "impulse", "hold"];
  for (const name of left_out) {
    assertJson(Dev_StepArgs({ [name]: null }), {}, name + ": null");
  }
  const refused: [args: Record<string, unknown>, pattern: RegExp][] = [
    [{ yaw: "10" }, /yaw is a number/],
    [{ tics: null }, /tics is a number/],
    [{ map: "21" }, /map is a number/],
    [{ ents: "5" }, /ents is a number/],
    [{ buttons: 1 }, /buttons is a string or a list/],
    [{ buttons: ["jump", 1] }, /buttons is a string or a list/],
    [{ hold: "yes" }, /hold is true or false/],
    [{ format: "xml" }, /format is text or json/],
  ];
  for (const [args, pattern] of refused) {
    assertThrows(() => Dev_StepArgs(args), pattern, JSON.stringify(args));
  }
});

Deno.test("dev browser: observe refuses a field of another type", () => {
  const taken = [
    {},
    { ents: 5, map: 21, since: 0 },
    { map: true },
    { map: false },
  ];
  for (const args of taken) {
    assertJson(Dev_ObserveArgs(args), args, "taken");
  }
  assertJson(Dev_ObserveArgs({ map: null, ents: null }), {}, "left out");
  const refused: [args: Record<string, unknown>, pattern: RegExp][] = [
    [{ map: "21" }, /observe: map is a number/],
    [{ ents: "5" }, /observe: ents is a number/],
    [{ since: "0" }, /since is a whole number from 0/],
    [{ since: 1.5 }, /since is a whole number from 0/],
    [{ since: -1 }, /since is a whole number from 0/],
  ];
  for (const [args, pattern] of refused) {
    assertThrows(() => Dev_ObserveArgs(args), pattern, JSON.stringify(args));
  }
});

Deno.test("dev browser: the files a base and game need", () => {
  const game = (dir: string) => [
    dir + "pak0.pak",
    dir + "icaro-files.json",
    dir + "progs.dat",
  ];
  assertJson(
    Dev_ContentFiles("id1", "hipnotic"),
    [["static/pak0.pak"], game("static/hipnotic/")],
    "id's data is static/ itself",
  );
  assertJson(
    Dev_ContentFiles("librequake", null),
    [["static/librequake/id1/pak0.pak"]],
    "a base's id1",
  );
  assertJson(
    Dev_ContentFiles("icaro", "mygame"),
    [["static/icaro/icaro/pak0.pak"], game("static/icaro/mygame/")],
    "a game beside Icaro's base",
  );
  assertJson(
    Dev_BrowserOptions({ base: "icaro", game: "mygame" }).game,
    "mygame",
    "a game on Icaro's base",
  );
});

Deno.test("dev browser: a relative shot stays in tools/dev/out/", () => {
  const path = Dev_ShotPath("e1m1/door.png").replaceAll("\\", "/");
  assert(path.endsWith("/tools/dev/out/e1m1/door.png"), path);
  assertThrows(() => Dev_ShotPath("../door.png"), /leaves/, "parent");
  assertThrows(() => Dev_ShotPath("door.jpg"), /\.png/, "not a png");
});

Deno.test("dev browser: what leaves this machine", () => {
  for (
    const url of [
      "http://example.com/",
      "https://lobby.example.org/rooms",
      "ws://192.168.1.2:8137/",
      "wss://[2001:db8::1]/",
      "http://127.0.0.2/",
      "http://localhost.example.com/",
    ]
  ) {
    assert(Dev_OffLoopback(url) === true, url + " is off this machine");
  }
  for (
    const url of [
      "http://127.0.0.1:5173/src/main.ts",
      "ws://localhost:5173/",
      "https://[::1]:8000/",
      "data:text/plain,a",
      "blob:http://127.0.0.1:5173/0",
    ]
  ) {
    assert(Dev_OffLoopback(url) === false, url + " stays here");
  }
});

// A page and its Worker reach a host that resolves here, until the block is
// on: then only loopback. In its own process, as Chromium needs -A; CI has no
// Chromium, so there it is skipped.
Deno.test("dev browser: a session's page can't reach a host off this machine", async () => {
  const out = await new Deno.Command("deno", {
    args: [
      "run",
      "-A",
      fileURLToPath(
        new URL("fixtures/loopback_block_probe.ts", import.meta.url),
      ),
    ],
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  assert(out.success, decoder.decode(out.stderr));
  const result: Skipped | LoopbackBlockProbe = JSON.parse(
    decoder.decode(out.stdout),
  );
  if ("skip" in result) {
    console.log("skipped: " + result.skip);
    return;
  }
  const reached = { fetched: "reached", socket: "reached" };
  const both = { page: reached, worker: reached };
  assertJson(result.open, { outside: both, loopback: both }, "without it");
  assertJson(result.blocked.loopback, both, "loopback, with it");
  for (const where of ["page", "worker"] as const) {
    const { fetched, socket } = result.blocked.outside[where];
    assert(fetched !== "reached", where + "'s fetch got out");
    assert(socket !== "reached", where + "'s WebSocket got out");
  }
});

// A browser session's screenshot, over agent-mcp's real protocol: an image of
// the view's size times scale after the text, and a file only when asked for.
// In its own process, as Chromium needs -A; CI has no Chromium, so there it is
// skipped.
Deno.test("dev browser: screenshot returns the view as an image, scaled", async () => {
  const out = await new Deno.Command("deno", {
    args: [
      "run",
      "-A",
      fileURLToPath(new URL("fixtures/screenshot_probe.ts", import.meta.url)),
    ],
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  assert(out.success, decoder.decode(out.stderr));
  const result: Skipped | ScreenshotProbe = JSON.parse(
    decoder.decode(out.stdout),
  );
  if ("skip" in result) {
    console.log("skipped: " + result.skip);
    return;
  }
  const size = (r: Shot) => [r.image?.width, r.image?.height];
  for (
    const [name, wh] of [
      ["default", [640, 360]],
      ["full", [1280, 720]],
      ["small", [320, 180]],
      ["file", [320, 180]],
    ] as const
  ) {
    const r = result[name];
    assert(r.isError === false, name + ": " + r.text);
    assertJson(r.kinds, ["text", "image"], name + ": text first");
    assert(r.image?.magic === true, name + ": a PNG");
    assertJson(size(r), wh, name + ": the image's size");
    const data = required(r.data, name + ": its facts");
    assertJson([data.width, data.height], wh, name + ": its facts");
    assert(data.luminance > 0, name + ": a black view");
    assert(JSON.parse(r.text.split("\n")[0]).width === wh[0], name + ": text");
    assert(
      (data.path !== undefined) === (name === "file"),
      name + ": a path only with a file",
    );
  }
  assert(result.written === true, "file wrote its PNG");
  assert(/is there: pick another name/.test(result.again.text), "no overwrite");
  assert(result.bad.isError === true, "scale 0");
});

// The ops themselves check their arguments, through a real session. In its own
// process, as Chromium needs -A; CI has no Chromium, so there it is skipped.
Deno.test("dev browser: a session's step and observe check their arguments", async () => {
  const out = await new Deno.Command("deno", {
    args: [
      "run",
      "-A",
      fileURLToPath(new URL("fixtures/op_args_probe.ts", import.meta.url)),
    ],
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  assert(out.success, decoder.decode(out.stderr));
  const result: Skipped | OpArgsProbe[] = JSON.parse(
    decoder.decode(out.stdout),
  );
  if ("skip" in result) {
    console.log("skipped: " + result.skip);
    return;
  }
  assertJson(result.map((r) => r.answer), [
    "ok",
    "ok",
    "ok",
    "ok",
    "ok",
    "step: yaw is a number",
    "observe: ents is a number",
    "observe: since is a whole number from 0",
  ], JSON.stringify(result));
});

// The probe opens a browser session and ends it once Vite runs: by the
// open's signal (a cancelled MCP open, which kills the child) and by SIGKILL
// to the child (a crash). Neither may leave Vite, Chromium or its folder.
Deno.test("dev browser: a session ended in open leaves no process or folder", async () => {
  for (const mode of ["abort", "kill"]) {
    const out = await new Deno.Command("deno", {
      args: [
        "run",
        "-A",
        fileURLToPath(
          new URL("fixtures/browser_end_probe.ts", import.meta.url),
        ),
        mode,
      ],
      stdout: "piped",
      stderr: "piped",
    }).output();
    const decoder = new TextDecoder();
    assert(out.success, decoder.decode(out.stderr));
    const result: Skipped | BrowserEndProbe = JSON.parse(
      decoder.decode(out.stdout),
    );
    if ("skip" in result) {
      console.log("skipped: " + result.skip);
      return;
    }
    assert(result.left !== null, mode + ": Vite never ran: " + result.open);
    assert(result.open.startsWith("failed"), mode + ": " + result.open);
    assertJson(result.left, [], mode + ": processes left");
    assert(result.folder === false, mode + ": its folder is left");
  }
});

Deno.test("dev-run: flags are open's defaults", () => {
  const parsed = dev_args([
    "--backend",
    "browser",
    "--renderer=webgl",
    "s.js",
  ]);
  assertJson(
    parsed,
    { script: "s.js", defaults: { backend: "browser", renderer: "webgl" } },
    "parsed",
  );
  assertJson(dev_args(["--size", "1", "s.js"]), null, "an unknown flag");
  assertJson(dev_args(["a.js", "b.js"]), null, "two scripts");
  assertJson(dev_args(["--backend"]), null, "a flag with no value");

  const { defaults } = required(parsed);
  assertJson(
    dev_options({ base: "icaro" }, defaults),
    { backend: "browser", base: "icaro", renderer: "webgl" },
    "filled in",
  );
  assertJson(
    dev_options({ backend: "headless" }, defaults),
    { backend: "headless" },
    "the script's backend wins, and takes no renderer",
  );
  assertJson(
    dev_options({ renderer: "webgpu" }, defaults),
    { backend: "browser", renderer: "webgpu" },
    "the script's renderer wins",
  );
});

Deno.test("dev browser: a game directory needs no pak0.pak", async () => {
  const have = new Set(["/static/icaro/icaro/pak0.pak"]);
  using _fetch = stubGlobal("fetch", (url: string) => {
    const ok = have.has(new URL(url).pathname);
    return Promise.resolve({ ok });
  });
  const open = () => Dev_RequirePaks("http://127.0.0.1:1", "icaro", "mygame");
  await assertRejects(
    open,
    /static\/icaro\/mygame\/progs\.dat/,
    "no directory",
  );
  have.add("/static/icaro/mygame/icaro-files.json");
  await open();
});

Deno.test("dev browser: the page must mount the base's pak and the game", () => {
  const base = "static/icaro/icaro/pak0.pak";
  Dev_CheckMounted([base, "static/icaro/Mygame"], "icaro", "mygame");
  Dev_CheckMounted(
    [base, "static/icaro/mygame/pak0.pak"],
    "icaro",
    "mygame",
  );
  assertThrows(
    () => Dev_CheckMounted([base], "icaro", "mygame"),
    /did not mount static\/icaro\/mygame/,
  );
  assertThrows(
    () => Dev_CheckMounted(["static/icaro/icaro"], "icaro", null),
    /did not mount static\/icaro\/icaro\/pak0\.pak/,
  );
});

/** Runs the backend's --server mode, which starts a session's Vite, on ref */
async function startsServer(
  ref: string | null,
  timeout: number,
): Promise<void> {
  const root = new URL("../../", import.meta.url);
  const dir = await Deno.makeTempDir({ prefix: "icaro-dev-browser-" });
  try {
    const { command, args } = dev_backend("browser", dir, root);
    assert(command === "deno", command);
    assert(args[0] === "run" && args[1] === "-A", args.join(" "));
    assert(
      args[2].replaceAll("\\", "/").endsWith("/tools/dev/browser_backend.ts"),
      args[2],
    );
    const out = await new Deno.Command(command, {
      args: [...args, "--server", ...(ref === null ? [] : [ref])],
      cwd: fileURLToPath(root),
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(timeout),
    }).output();
    const stdout = new TextDecoder().decode(out.stdout);
    const stderr = new TextDecoder().decode(out.stderr);
    assert(out.success === true, stderr + stdout);
    const line = stdout.trim().split("\n").at(-1) ?? "";
    const reply = JSON.parse(line);
    assert(reply.ok === true, line);
    assert(reply.result.status === 200, line);
    assert(
      reply.result.origin.startsWith("http://127.0.0.1:"),
      reply.result.origin,
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("dev browser: a session starts its server", async () => {
  await startsServer(null, 90_000);
});

// HEAD, which a shallow CI checkout has; the export installs its own modules
Deno.test("dev browser: a session with a ref starts its server", async () => {
  await startsServer("HEAD", 300_000);
});
