// Synthetic game data for the command tests that list and switch game
// directories: <dir>/id1, two mod directories and one without a pak0.pak.
// @ts-nocheck: converted from JavaScript, not typed yet

import { output } from "./host_commands.ts";

const argsModule = await import("../../src/console/args.ts");
const { quakeContent } = await import("../../src/games/quake/content.ts");
argsModule.comSetContent(quakeContent);
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const pak = await import("../../src/fs/game_files.ts");
const { comArgsState } = await import(
  "../../src/console/args_state.ts"
);

// A pak of [name, length] entries, all zeros
function makePak(entries) {
  const dirofs = 12 + entries.reduce((sum, [, len]) => sum + len, 0);
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let filepos = 12;
  entries.forEach(([name, len], i) => {
    const entry = dirofs + 64 * i;
    bytes.set(new TextEncoder().encode(name), entry);
    view.setInt32(entry + 56, filepos, true);
    view.setInt32(entry + 60, len, true);
    filepos += len;
  });
  return bytes;
}

const MAP = 40000; // over ExtraMaps_Init's 32k
const modified = comArgsState.comModified;
export const gamedata = await Deno.makeTempDir();
for (const dir of ["id1", "mymod/maps", "other", "empty", "music"]) {
  await Deno.mkdir(gamedata + "/" + dir, { recursive: true });
}
await Deno.writeFile(
  gamedata + "/id1/pak0.pak",
  makePak([["maps/start.bsp", MAP], ["maps/e1m1.bsp", MAP]]),
);
await Deno.writeFile(
  gamedata + "/mymod/pak0.pak",
  makePak([
    ["maps/zeta.bsp", MAP],
    ["maps/alpha.bsp", MAP],
    ["maps/b_box.bsp", 100],
    ["maps/test/hidden.bsp", MAP],
  ]),
);
await Deno.writeFile(gamedata + "/other/PAK0.PAK", makePak([["a.txt", 1]]));
await Deno.writeFile(gamedata + "/music/pak0.pak", makePak([["a.txt", 1]]));
await Deno.writeFile(gamedata + "/mymod/maps/loose.bsp", new Uint8Array(8));
await pak.comAddPakSequence(gamedata + "/id1/pak0.pak");
await pak.comAddPakSequence(gamedata + "/mymod/pak0.pak");
pak.comSetLooseFileBasePaths([gamedata + "/mymod/", gamedata + "/id1/"]);
comArgsState.comModified = modified; // test paks are not id's pak0

/** What running `text` from the console prints. */
export const run = (text) =>
  output(() => cmd.cmdExecuteString(text, cmd_state.srcCommand));
