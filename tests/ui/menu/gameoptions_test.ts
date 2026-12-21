// A game's icaro.json in the room menu, in a file of its own: the pak stays
// mounted
import { assertEqual } from "../../support/assert.ts";
import { TC_BindClient } from "../../support/client_bind.ts";
import { comAddPack, comLoadPackFile } from "../../../src/fs/game_files.ts";
import { coop, skill, teamplay } from "../../../src/sim/rules_cvars.ts";
import { cvarRegisterVariable } from "../../../src/console/cvar.ts";
import { Pak_Write } from "../../../tools/formats/pak.js";
import * as cmd from "../../../src/console/cmd.ts";
import * as keys from "../../../src/console/keys/keys.ts";
import * as keyCodes from "../../../src/platform/key_codes.ts";
import * as dispatch from "../../../src/ui/menu/dispatch.ts";
import * as menu from "../../../src/games/quake/menu.ts";

cmd.cbufInit();
cmd.cmdInit();
keys.keyInit();
menu.mInit();
TC_BindClient();
for (const rule of [coop, skill, teamplay]) cvarRegisterVariable(rule);

const settings = {
  players: { default: 3, max: 5 },
  rooms: { type: "coop", hide: ["teamplay", "timelimit"] },
};
/** Mounts `value` as the game's icaro.json, over any mounted before. */
function mount(value: unknown): void {
  const data = new TextEncoder().encode(JSON.stringify(value));
  const pak = Pak_Write([{ name: "icaro.json", data }]);
  comAddPack(comLoadPackFile("pak0.pak", pak.buffer));
}
mount(settings);

const rows = () => dispatch.mAgentState().rows!;
const row = (id: string) => rows().find((r) => r.id === "gameoptions." + id);
const press = (key: number, times = 1) => {
  for (let i = 0; i < times; i++) dispatch.mKeydown(key);
};

Deno.test("Game Options begins with the game's type, set only then", () => {
  coop.value = 0;
  cmd.cmdExecuteString("menu_gameoptions");
  assertEqual(row("game_type")!.value, "Cooperative", "rooms.type");
  assertEqual(coop.value, 0, "opening the menu changes no rule");
  press(keyCodes.K_ENTER);
  assertEqual(coop.value, 1, "beginning does");
  coop.value = 0;
});

Deno.test("Game Options opens a game for one player at two", () => {
  mount({ players: { default: 1 } });
  cmd.cmdExecuteString("menu_gameoptions");
  assertEqual(row("maxplayers")!.value, "2", "a room has at least two");
  mount(settings);
});

Deno.test("Game Options takes its first choices and rows from icaro.json", () => {
  teamplay.value = 2;
  cmd.cmdExecuteString("menu_gameoptions");
  assertEqual(
    rows().slice(0, 7).map((r) => r.id.replace("gameoptions.", "")).join(" "),
    "begin maxplayers game_type skill fraglimit episode level",
    "teamplay and timelimit left out",
  );
  assertEqual(row("maxplayers")!.value, "3", "players.default");
  assertEqual(row("game_type")!.value, "Cooperative", "rooms.type");

  press(keyCodes.K_DOWNARROW); // Max players
  press(keyCodes.K_RIGHTARROW, 4);
  assertEqual(row("maxplayers")!.value, "5", "players.max");
  press(keyCodes.K_DOWNARROW); // Game Type
  press(keyCodes.K_RIGHTARROW);
  assertEqual(coop.value, 0, "the cursor is on Game Type");
  press(keyCodes.K_DOWNARROW); // Skill, where Teamplay was
  assertEqual(
    dispatch.mAgentState().cursor,
    rows().findIndex((r) => r.id === "gameoptions.skill"),
    "a row left out is passed over",
  );

  // the player's own choices stay when the menu opens again
  cmd.cmdExecuteString("menu_gameoptions");
  assertEqual(row("maxplayers")!.value, "5", "kept");
  assertEqual(row("game_type")!.value, "Deathmatch", "kept");

  // a rule with no row isn't set by beginning
  press(keyCodes.K_UPARROW, 3);
  press(keyCodes.K_ENTER);
  assertEqual(teamplay.value, 0, "teamplay");
});
