// topcolor, bottomcolor and _cl_color (Quakespasm-Spiked's player colours),
// with the server in its Worker as on the page.
import { assert, assertEqual } from "../support/assert.ts";
import {
  headlessFrame,
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../apps/headless/host.ts";
import { contentGame } from "../../src/games/client_registry.ts";
import { cl, cls } from "../../src/client/session.ts";
import { clSendPlayerColors } from "../../src/client/player_colors.ts";
import { cmdExecuteString } from "../../src/console/cmd.ts";
import { cvarSet, cvarVariableString } from "../../src/console/cvar.ts";
import { conSetAgentHook } from "../../src/console/console.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../support/test_data.ts";
import { srcCommand } from "../../src/console/cmd_state.ts";

await TD_WithBasePak((pak: string) =>
  headlessInit(contentGame, { pak, serverWorker: true, menuPorts: null })
);
const serverWorker = headlessServerWorker();
assert(serverWorker !== null, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker!.stop());

function run(text: string) {
  const lines: string[] = [];
  conSetAgentHook((txt: string) => lines.push(txt));
  try {
    cmdExecuteString(text, srcCommand);
  } finally {
    conSetAgentHook(null);
  }
  return lines.join("");
}

// The colours the server sent back for the player (svc_updatecolors)
async function serverColors(want: number) {
  const slot = cl.viewentity - 1;
  for (let i = 0; i < 400; i++) {
    if (cl.scores[slot].colors === want) break;
    headlessFrame();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return cl.scores[slot].colors;
}

// The text of each clc_stringcmd waiting in cls.message
function pendingCommands() {
  const text = new TextDecoder().decode(
    cls.message.data.subarray(0, cls.message.cursize),
  );
  return text.split("\0").filter((s) => s.includes("color"));
}

Deno.test("player colours: topcolor and bottomcolor reach the server", async () => {
  try {
    assertEqual(cvarVariableString("topcolor"), "", "unset by default");
    assert(
      run("color").includes('"color" is "0 0"'),
      "an unset colour reads as 0",
    );

    run("color 4 5");
    assertEqual(cvarVariableString("topcolor"), "4", "top");
    assertEqual(cvarVariableString("bottomcolor"), "5", "bottom");
    await headlessMap(GD_BASE_MAPS.hub);
    assertEqual(await serverColors(0x45), 0x45, "the signon sent them");

    // one change while connected is sent once, not once per cvar
    run("color 7 8");
    clSendPlayerColors();
    const sent = pendingCommands();
    assertEqual(sent.length, 1, JSON.stringify(sent));
    assert(sent[0].endsWith('color "7" "8"\n'), JSON.stringify(sent));
    assertEqual(await serverColors(0x78), 0x78, "color");

    // `color` sends them even unchanged, as QSS's forwards itself
    run("color 7 8");
    clSendPlayerColors();
    assertEqual(pendingCommands().length, 1, "an unchanged color");

    // one value sets both; the server clamps what the cvar keeps as typed
    run("color 15");
    assertEqual(cvarVariableString("topcolor"), "15", "kept as typed");
    assertEqual(await serverColors(0xdd), 0xdd, "clamped to 13");

    run("bottomcolor 3");
    assertEqual(await serverColors(0xd3), 0xd3, "a cvar set alone");

    // both cvars set in one frame go as one color
    run("topcolor 5");
    run("bottomcolor 6");
    clSendPlayerColors();
    const both = pendingCommands();
    assertEqual(both.length, 1, JSON.stringify(both));
    assert(both[0].endsWith('color "5" "6"\n'), JSON.stringify(both));
    assertEqual(await serverColors(0x56), 0x56, "topcolor and bottomcolor");

    // a vanilla config's _cl_color
    run("_cl_color 146");
    assertEqual(cvarVariableString("topcolor"), "9", "_cl_color top");
    assertEqual(cvarVariableString("bottomcolor"), "2", "_cl_color bottom");
    assertEqual(await serverColors(0x92), 0x92, "_cl_color");
    assert(run("color").includes('"color" is "9 2"'), "color prints them");

    // an unset top colour goes as "", which the server reads as 0
    run('topcolor ""');
    run("bottomcolor 3");
    assertEqual(await serverColors(0x03), 0x03, "an empty colour");
  } finally {
    cvarSet("topcolor", "");
    cvarSet("bottomcolor", "");
  }
});
