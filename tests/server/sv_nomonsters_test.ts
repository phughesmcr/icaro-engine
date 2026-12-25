// The nomonsters cvar (Ironwail): latched into sv.nomonsters when a map
// spawns, and edLoadFromFile then frees every monster_* entity as inhibited.

import { assertEqual } from "../support/assert.ts";
import * as print from "../../src/console/print.ts";
import * as sizebuf from "../../src/net/sizebuf.ts";
import {
  DFunction,
  ev_string,
  OFS_RETURN,
  OP_DONE,
} from "../../src/vm/opcodes.ts";
import { edLoadFromFile } from "../../src/vm/edict_text.ts";
import { prAllocEdicts } from "../../src/vm/progs_init.ts";
import { prSetStringsData } from "../../src/vm/progs_strings.ts";
import { qcvm } from "../../src/vm/progs.ts";
import { sv, svs } from "../../src/server/state.ts";
import { serverState } from "../support/server_state.ts";
import { statementCode } from "../support/synthetic_progs.ts";
import { zeroedGlobals } from "../support/vm_words.ts";
import { serverRealm, spawnMap } from "../support/server_realm.ts";
import { cvarSet } from "../../src/console/cvar.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";

const dprinted: string[] = [];
print.conSetPrintFunctions(
  () => {},
  (fmt, ...args) => dprinted.push(fmt.replace("%i", String(args[0]))),
);

const ENTITIES = `
{ "classname" "worldspawn" }
{ "classname" "monster_army" }
{ "classname" "info_player_start" }
{ "classname" "monster_dog" }
`;

// Loads ENTITIES into a stub progs whose spawn functions do nothing, and
// returns the classnames of the edicts that survived
function loadEntities(nomonstersSet: boolean) {
  const saved = {
    prFielddefs: qcvm.prFielddefs,
    prFunctions: qcvm.prFunctions,
    prGlobalStruct: qcvm.prGlobalStruct,
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prCode: qcvm.prCode,
    prStringsData: qcvm.prStringsData,
    progs_sv: serverState.sv,
    progs_svs: serverState.svs,
    svFields: Object.assign({}, sv),
    maxclients: svs.maxclients,
  };

  const names = [
    "",
    "classname",
    "worldspawn",
    "monster_army",
    "info_player_start",
    "monster_dog",
  ];
  const ofs: Record<string, number> = {};
  let text = "";
  for (const name of names) {
    ofs[name] = text.length;
    text += name + "\0";
  }

  try {
    prSetStringsData(new TextEncoder().encode(text));
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.prGlobalsFloat = new Float32Array(buffer);
    qcvm.prGlobalsInt = new Int32Array(buffer);
    qcvm.prGlobalStruct = zeroedGlobals();
    qcvm.prFielddefs = [{ type: ev_string, ofs: 28, sName: ofs.classname }];
    const spawnFunctions = [
      "worldspawn",
      "monster_army",
      "info_player_start",
      "monster_dog",
    ];
    qcvm.prFunctions = [
      new DFunction(),
      ...spawnFunctions.map((name) =>
        Object.assign(new DFunction(), { sName: ofs[name] })
      ),
    ];
    qcvm.prCode = statementCode([{ op: OP_DONE, a: OFS_RETURN, b: 0, c: 0 }]);

    svs.maxclients = 1;
    sv.edicts = prAllocEdicts(16, 105, 16);
    sv.numEdicts = 2;
    sv.maxEdicts = 16;
    sv.time = 1;
    sv.nomonsters = nomonstersSet;
    // edLoadFromFile reserves signon space before each spawn function
    const signon = new sizebuf.SizeBuf();
    sizebuf.szAlloc(signon, 4000);
    sv.signon = signon;
    sv.signonBuffers = [signon];
    sv.numSignonBuffers = 1;
    serverState.sv = sv;
    serverState.svs = svs;

    dprinted.length = 0;
    edLoadFromFile(ENTITIES);

    const alive = [];
    for (let i = 0; i < sv.numEdicts; i++) {
      if (i === 1 || sv.edicts[i].free) {
        continue;
      }
      alive.push(
        new TextDecoder().decode(
          qcvm.prStringsData.subarray(sv.edicts[i].v.classname),
        ).split("\0")[0],
      );
    }

    return alive.join(" ");
  } finally {
    qcvm.prFielddefs = saved.prFielddefs;
    qcvm.prFunctions = saved.prFunctions;
    qcvm.prGlobalStruct = saved.prGlobalStruct;
    qcvm.prGlobalsFloat = saved.prGlobalsFloat;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    qcvm.prCode = saved.prCode;
    prSetStringsData(saved.prStringsData);
    Object.assign(sv, saved.svFields);
    serverState.sv = saved.progs_sv;
    serverState.svs = saved.progs_svs;
    svs.maxclients = saved.maxclients;
  }
}

Deno.test("ED_LoadFromFile spawns monsters when sv.nomonsters is off", () => {
  assertEqual(
    loadEntities(false),
    "worldspawn monster_army info_player_start monster_dog",
    "all spawned",
  );
  assertEqual(
    dprinted.some((m) => m.includes("0 entities inhibited")),
    true,
    "none inhibited",
  );
});

Deno.test("ED_LoadFromFile frees monster_* entities as inhibited when sv.nomonsters is on", () => {
  assertEqual(
    loadEntities(true),
    "worldspawn info_player_start",
    "monsters removed",
  );
  assertEqual(
    dprinted.some((m) => m.includes("2 entities inhibited")),
    true,
    "monsters counted as inhibited",
  );
});

// Ironwail sv_main.c SV_SpawnServer
Deno.test("nomonsters is read when a map spawns", async () => {
  await serverRealm();
  try {
    cvarSet("nomonsters", "1");
    spawnMap(GD_BASE_MAPS.next);
    assertEqual(sv.nomonsters, true, "set before the map");
    cvarSet("nomonsters", "0");
    assertEqual(sv.nomonsters, true, "cleared during it");
    spawnMap(GD_BASE_MAPS.next);
    assertEqual(sv.nomonsters, false, "the next map");
  } finally {
    cvarSet("nomonsters", "0");
  }
});
