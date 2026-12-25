// host/commands/game_switch.ts: game, against QuakeSpasm and Ironwail
// host_cmd.c and common.c, over synthetic game directories.

import { assertEqual } from "../../support/assert.ts";
import { printed } from "../../support/host_commands.ts";
import { run } from "../../support/game_dirs.ts";

const argsModule = await import("../../../src/console/args.ts");
const { quakeContent } = await import("../../../src/games/quake/content.ts");
const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const cvar_registry = await import("../../../src/console/cvar_registry.ts");
const { comArgsState } = await import("../../../src/console/args_state.ts");
const { hostSetGameSwitcher, hostGameSwitchRefusal, hostGameSettled } =
  await import("../../../src/host/commands/game_switch.ts");

/** Runs fn with `-game mymod` on the command line and `registered` set */
async function withGame(
  registered: string,
  fn: (switches: (readonly string[])[]) => void | Promise<void>,
): Promise<void> {
  const argv = comArgsState.comArgv;
  const oldRegistered = comArgsState.registered;
  const switches: (readonly string[])[] = [];
  argsModule.comInitArgv(["quake", "-game", "mymod"]);
  comArgsState.registered = new cvar_registry.Cvar("registered", registered);
  comArgsState.registered.value = Number(registered);
  hostSetGameSwitcher((dirs) => switches.push(dirs));
  try {
    await fn(switches);
  } finally {
    hostSetGameSwitcher(null);
    comArgsState.registered = oldRegistered;
    argsModule.comInitArgv(argv ?? []);
  }
}

Deno.test("game with no argument prints the current game (COM_Game_f)", async () => {
  await withGame("1", () => {
    assertEqual(run("game"), '"game" is "mymod"\n', "-game");
    argsModule.comInitArgv(["quake"]);
    assertEqual(run("game"), '"game" is "id1"\n', "no game directory");
  });
});

Deno.test("game needs no registered version when the content has none", async () => {
  await withGame("0", () => {
    const shareware = "Mods need the registered version.";
    assertEqual(hostGameSwitchRefusal(), shareware, "Quake's");
    try {
      argsModule.comSetContent({ ...quakeContent, registeredPic: null });
      assertEqual(hostGameSwitchRefusal(), null, "no picture");
    } finally {
      argsModule.comSetContent(quakeContent);
    }
  });
});

Deno.test("game refuses shareware, paths, missing directories and the current game, not a directory without paks", async () => {
  await withGame("0", (switches) => {
    assertEqual(
      run("game other"),
      "You must have the registered version to use modified games\n",
      "shareware",
    );
    assertEqual(switches.length, 0, "no switch");
  });

  await withGame("1", async (switches) => {
    const refused = async (command: string, message: string) => {
      printed.length = 0;
      cmd.cmdExecuteString(command, cmd_state.srcCommand);
      await hostGameSettled();
      assertEqual(printed.join(""), message, command);
      assertEqual(switches.length, 0, command + ": no switch");
    };
    const path = "gamedir should be a single directory name, not a path\n";
    await refused("game ../other", path);
    await refused("game a/b", path);
    await refused('game ""', path);
    await refused("game nosuch", 'No such game directory "nosuch"\n');
    await refused("game music", 'No such game directory "music"\n');
    await refused("game a;b", 'No such game directory "a;b"\n');
    await refused("game MyMod", '"game" is already "mymod"\n');
    await refused("game other -nope", 'No such game directory "nope"\n');
    await refused("gamedir mymod", '"game" is already "mymod"\n');

    // Quakespasm-Spiked comAddGameDirectory: a directory needs no pak
    cmd.cmdExecuteString("game empty", cmd_state.srcCommand);
    await hostGameSettled();
    assertEqual(switches.length, 1, "game empty switches");
  });
});

Deno.test("game switches to a directory with a pak0.pak, and back to id1", async () => {
  await withGame("1", async (switches) => {
    for (const dir of ["other", "id1"]) {
      printed.length = 0;
      cmd.cmdExecuteString("game " + dir, cmd_state.srcCommand);
      await hostGameSettled();
      assertEqual(printed.join(""), `"game" changed to "${dir}"\n`, dir);
    }
    assertEqual(
      JSON.stringify(switches),
      '[["other"],[]]',
      "id1 is no game directory",
    );
  });
});

Deno.test("a client or a remote server's stuffcmd can't run game", async () => {
  await withGame("1", async (switches) => {
    cmd.cbufAddServerText("game other\ngame id1;randmap\n");
    cmd.cbufExecute();
    cmd.cmdExecuteString("game other", cmd_state.srcClient);
    await hostGameSettled();
    assertEqual(switches.length, 0, "refused");
    for (
      const name of [
        "game",
        "games",
        "mods",
        "maps",
        "mapname",
        "randmap",
        "path",
      ]
    ) {
      assertEqual(cmd.cmdExists(name), true, name + " registered");
      assertEqual(cmd.cmdServerMayRun(name), false, name + " not SERVER_OK");
    }

    // the same line from the player's own command buffer does run
    cmd.cbufAddText("game other\n");
    cmd.cbufExecute();
    await hostGameSettled();
    assertEqual(JSON.stringify(switches), '[["other"]]', "the player's own");
  });
});

Deno.test("game takes mission packs first, then directories in order (QSS)", async () => {
  await withGame("1", async (switches) => {
    printed.length = 0;
    cmd.cmdExecuteString("game other empty -mymod id1", cmd_state.srcCommand);
    await hostGameSettled();
    assertEqual(printed.join(""), '"game" changed to "mymod;other;empty"\n');
    assertEqual(
      JSON.stringify(switches),
      '[["mymod","other","empty"]]',
      "dirs",
    );
  });
});
