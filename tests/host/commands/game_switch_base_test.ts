// host/commands/game_switch.ts over Icaro's own base. Not in
// game_switch_test.ts: the base is the first pak a process mounts, and that
// file's shareware cases need one that isn't Icaro's.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
import { TD_MountBase } from "../../support/test_data.ts";
import { comArgsState } from "../../../src/console/args_state.ts";
import "../../support/host_commands_client.ts";
import { printed } from "../../support/host_commands.ts";

const argsModule = await import("../../../src/console/args.ts");
const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const pak = await import("../../../src/fs/game_files.ts");
const cvar_registry = await import("../../../src/console/cvar_registry.ts");
const { hostSetGameSwitcher, hostGameSwitchRefusal, hostGameSettled } =
  await import("../../../src/host/commands/game_switch.ts");

Deno.test("game switches on Icaro's base without the registered version", async () => {
  await TD_MountBase();
  const argv = comArgsState.comArgv;
  const oldRegistered = comArgsState.registered;
  const switches = [];
  const { quakeContent } = await import("../../../src/games/quake/content.ts");
  try {
    argsModule.comSetContent(quakeContent); // it has a registered version
    argsModule.comInitArgv(["quake", "-game", "mygame"]);
    comArgsState.registered = new cvar_registry.Cvar("registered", "0");
    comArgsState.registered.value = 0;
    hostSetGameSwitcher((dir) => switches.push(dir));
    assertEqual(pak.comBaseIsOwnData(), true, "not id's data");
    assertEqual(hostGameSwitchRefusal(), null, "the Mods menu");
    printed.length = 0;
    cmd.cmdExecuteString("game id1", cmd_state.srcCommand);
    await hostGameSettled();
    assertEqual(printed.join(""), '"game" changed to "id1"\n', "printed");
    assertEqual(JSON.stringify(switches), "[[]]", "switched");
  } finally {
    hostSetGameSwitcher(null);
    argsModule.comSetContent(null);
    comArgsState.registered = oldRegistered;
    argsModule.comInitArgv(argv ?? []);
  }
});
