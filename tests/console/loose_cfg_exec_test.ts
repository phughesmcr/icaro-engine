// exec runs loose .cfg files (LibreQuake's style_*.cfg, zoom90.cfg, dev.cfg
// beside its paks), as Ironwail does from id1/. Cmd_Exec_f reads synchronously,
// so hostInit loads the loose *.cfg files first (game_files.ts
// comPreloadLooseConfigs), and the file's commands still run before the rest
// of the command buffer, as in cmd.c.

// Bootstrap the client graph in its established safe import order.
import { assertEqual } from "../support/assert.ts";
await import("../../src/render/world_surfaces.ts");

const common = await import("../../src/console/print.ts");
const cmd = await import("../../src/console/cmd.ts");
const sprintf_ns = await import("../../src/console/sprintf.ts");
const {
  comFindFile,
  comPreloadLooseConfigs,
  comSetLooseFileBasePaths,
  comSetUserFiles,
} = await import("../../src/fs/game_files.ts");
const { GD_ID1_DIR } = await import("../../src/platform/deno/game_data.ts");

const printed: string[] = [];
function capture() {
  common.conSetPrintFunctions(
    (fmt, ...args) =>
      printed.push(
        args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
      ),
    () => {},
  );
}

cmd.cbufInit();
cmd.cmdInit();

function exec(text: string): string {
  printed.length = 0;
  cmd.cbufAddText(text);
  cmd.cbufExecute();
  return printed.join("");
}

function text(s: string): Blob {
  return new Blob([s]);
}

function fileText(name: string): string | null {
  const found = comFindFile(name);
  return found === null ? null : new TextDecoder().decode(found.data);
}

// Runs first, while the console's print functions are unset
Deno.test("Con_Printf before the console starts formats its arguments", () => {
  const log = console.log;
  const lines: unknown[][] = [];
  console.log = (...args) => lines.push(args);
  try {
    common.conPrintf("LibreQuake in %s\n", "OPFS");
  } finally {
    console.log = log;
  }
  assertEqual(lines.length, 1, "lines logged");
  assertEqual(lines[0].length, 1, "arguments to console.log");
  assertEqual(lines[0][0], "LibreQuake in OPFS", "line");
});

Deno.test("loose *.cfg files in the browser's storage load before exec", async () => {
  capture();
  comSetUserFiles(
    new Map([
      ["lqtest_mod/one.cfg", text("echo mod-one")],
      ["lqtest_id1/one.cfg", text("echo id1-one")],
      ["lqtest_id1/two.cfg", text("echo id1-two")],
      ["lqtest_id1/maps/three.cfg", text("echo three")],
      ["lqtest_id1/four.txt", text("echo four")],
    ]),
  );
  comSetLooseFileBasePaths(["lqtest_mod/", "lqtest_id1/"]);
  try {
    assertEqual(fileText("two.cfg"), null, "two.cfg before the preload");
    assertEqual(await comPreloadLooseConfigs(), 2, "files loaded");
    assertEqual(fileText("one.cfg"), "echo mod-one", "game directory first");
    assertEqual(fileText("two.cfg"), "echo id1-two", "id1's");
    assertEqual(fileText("maps/three.cfg"), null, "subdirectories skipped");
    assertEqual(fileText("four.txt"), null, "only .cfg");
    assertEqual(await comPreloadLooseConfigs(), 0, "loaded only once");
  } finally {
    comSetUserFiles(new Map());
    comSetLooseFileBasePaths(["static/"]);
  }
});

Deno.test("exec of a loose .cfg runs it before the rest of the buffer", async () => {
  capture();
  comSetUserFiles(
    new Map([["lqtest_order/order.cfg", text("echo inside\necho inside2")]]),
  );
  comSetLooseFileBasePaths(["lqtest_order/"]);
  try {
    await comPreloadLooseConfigs();
    assertEqual(
      exec("exec order.cfg; echo after\n"),
      "execing order.cfg\ninside \ninside2 \nafter \n",
      "exec then echo",
    );
    exec('alias lqtest_order "exec order.cfg"\n');
    assertEqual(
      exec("lqtest_order; echo after\n"),
      "execing order.cfg\ninside \ninside2 \nafter \n",
      "alias that execs",
    );
    assertEqual(
      exec("exec lqtest_missing.cfg\n"),
      "couldn't exec lqtest_missing.cfg\n",
      "missing file",
    );
  } finally {
    exec("unalias lqtest_order\n");
    comSetUserFiles(new Map());
    comSetLooseFileBasePaths(["static/"]);
  }
});

Deno.test("Deno loads loose *.cfg files from disk", async () => {
  capture();
  const dir = await Deno.makeTempDir({ prefix: "icaro_loose_cfg_" });
  try {
    await Deno.writeTextFile(dir + "/LQTest_Disk.cfg", "echo disk");
    await Deno.writeTextFile(dir + "/lqtest_disk.txt", "echo no");
    comSetLooseFileBasePaths([dir + "/"]);
    assertEqual(await comPreloadLooseConfigs(), 1, "files loaded");
    assertEqual(
      exec("exec lqtest_disk.cfg\n"),
      "execing lqtest_disk.cfg\ndisk \n",
      "exec, any case",
    );
  } finally {
    comSetLooseFileBasePaths(["static/"]);
    await Deno.remove(dir, { recursive: true });
  }
});

const LQ_ID1 = GD_ID1_DIR;
const haveLibreQuake = (() => {
  try {
    return Deno.statSync(LQ_ID1 + "style_ironwail_modern.cfg").isFile;
  } catch {
    return false;
  }
})();

Deno.test({
  name: "LibreQuake's style, zoom and dev cfgs exec",
  ignore: !haveLibreQuake,
  async fn() {
    capture();
    comSetLooseFileBasePaths([LQ_ID1]);
    try {
      await comPreloadLooseConfigs();
      for (
        const name of [
          "style_ironwail_modern.cfg",
          "style_ironwail_retro.cfg",
          "zoom90.cfg",
          "zoom120.cfg",
          "dev.cfg",
        ]
      ) {
        if (comFindFile(name) === null) {
          throw new Error(name + " was not loaded");
        }
      }
      const out = exec("exec style_ironwail_modern.cfg\n");
      if (!out.startsWith("execing style_ironwail_modern.cfg\nModern Style")) {
        throw new Error("style_ironwail_modern.cfg did not run: " + out);
      }
    } finally {
      comSetLooseFileBasePaths(["static/"]);
    }
  },
});
