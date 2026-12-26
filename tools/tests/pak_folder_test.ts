// deno task pak (tools/formats/pak_folder.ts): a folder packed into a pak the
// engine reads, the same bytes each time, and never a pak in the repository.

import {
  assert,
  assertEqual,
  assertThrows,
} from "../../tests/support/assert.ts";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { comArgsState } from "../../src/console/args_state.ts";
import { comLoadPackFile } from "../../src/fs/game_files.ts";
import {
  PakFolder_Entries,
  PakFolder_IsInside,
  PakFolder_Write,
} from "../formats/pak_folder.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

async function withFolder<T>(
  fn: (dir: string) => T | Promise<T>,
): Promise<T> {
  const dir = await Deno.makeTempDir({ prefix: "icaro-pak-folder-test-" });
  try {
    await Deno.mkdir(dir + "/game/maps", { recursive: true });
    await Deno.mkdir(dir + "/game/.git");
    await Deno.writeTextFile(dir + "/game/progs.dat", "progs");
    await Deno.writeTextFile(dir + "/game/maps/start.bsp", "bsp");
    await Deno.writeTextFile(dir + "/game/.DS_Store", "finder");
    await Deno.writeTextFile(dir + "/game/.git/HEAD", "git");
    await Deno.writeTextFile(dir + "/game/old.PAK", "a pak");
    return await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("pak folder: every file but dot files and paks, by forward-slash path", async () => {
  await withFolder((dir) => {
    const entries = PakFolder_Entries(dir + "/game");
    assertEqual(
      entries.map((e) => e.name).join(),
      "maps/start.bsp,progs.dat",
      "names",
    );
    assertEqual(new TextDecoder().decode(entries[1].data), "progs", "data");
  });
  await withFolder(async (dir) => {
    await Deno.mkdir(dir + "/empty/.git", { recursive: true });
    assertThrows(
      () => PakFolder_Entries(dir + "/empty"),
      /no files to pack/,
      "nothing to pack",
    );
  });
});

Deno.test("pak folder: the engine reads it, and packing in place twice gives the same bytes", async () => {
  await withFolder((dir) => {
    const out = dir + "/game/pak0.pak";
    assertEqual(PakFolder_Write(dir + "/game", out), 2, "files packed");
    const first = Deno.readFileSync(out);
    // the pak is in the folder it packs, and is left out of the second
    PakFolder_Write(dir + "/game", out);
    assertEqual(Deno.readFileSync(out).join(), first.join(), "same bytes");

    const modified = comArgsState.comModified;
    try {
      const pack = comLoadPackFile("pak0.pak", first.slice().buffer);
      assert(pack !== null, "a pak");
      assertEqual(
        pack.files.map((f) => f.name + ":" + f.filelen).join(),
        "maps/start.bsp:3,progs.dat:5",
        "its directory",
      );
    } finally {
      comArgsState.comModified = modified;
    }

    // a folder that doesn't exist yet is made
    PakFolder_Write(dir + "/game", dir + "/data/icaro/mygame/pak0.pak");
    assert(existsSync(dir + "/data/icaro/mygame/pak0.pak"), "made");
  });
});

Deno.test("pak folder: never into the repository, a path through a link included", async () => {
  await withFolder(async (dir) => {
    assert(PakFolder_IsInside(ROOT + "content/x.pak", ROOT), "below it");
    assert(PakFolder_IsInside(ROOT, ROOT), "the root itself");
    assert(!PakFolder_IsInside(dir + "/x.pak", ROOT), "a temporary folder");
    assert(!PakFolder_IsInside(ROOT + "../x.pak", ROOT), "beside it");

    await Deno.symlink(ROOT, dir + "/repo");
    const out = dir + "/repo/base/gen/out-" + crypto.randomUUID() + ".pak";
    assertThrows(
      () => PakFolder_Write(dir + "/game", out),
      /is in the repository/,
      "through a link",
    );
    assert(!existsSync(out), "nothing written");
    assertThrows(
      () => PakFolder_Write(dir + "/game", dir + "/pak0.zip"),
      /a \.pak file/,
      "not a pak name",
    );
  });
});

Deno.test("deno task pak: paths from where it was typed, and a refusal exits 1", async () => {
  const task = JSON.parse(await Deno.readTextFile(ROOT + "deno.json"))
    .tasks.pak.command.split(" ");
  assertEqual(task.slice(0, 2).join(" "), "deno run", "the task");
  await withFolder(async (dir) => {
    const run = (...args: string[]) =>
      new Deno.Command(Deno.execPath(), {
        args: [...task.slice(1), ...args],
        cwd: ROOT,
        env: { INIT_CWD: dir },
      }).output();
    const decoder = new TextDecoder();

    const ok = await run("game", "out/pak0.pak");
    assert(ok.success, decoder.decode(ok.stderr));
    assert(existsSync(dir + "/out/pak0.pak"), "relative to INIT_CWD");
    assert(
      decoder.decode(ok.stdout).includes("(2 files)"),
      decoder.decode(ok.stdout),
    );

    const refused = await run("game", ROOT + "refused.pak");
    assertEqual(refused.code, 1, "exit status");
    assert(
      decoder.decode(refused.stderr).includes("is in the repository"),
      decoder.decode(refused.stderr),
    );
    assert(!existsSync(ROOT + "refused.pak"), "nothing written");

    assertEqual((await run("game")).code, 2, "usage");
  });
});
