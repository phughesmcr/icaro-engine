// The nomonsters cvar (Ironwail): latched into sv.nomonsters when a map
// spawns, and edLoadFromFile then frees every monster_* entity as inhibited.

import { assertEqual } from "../../support/assert.js";
import * as common from "../../../src/core/common/common.ts";
import {
  ev_string,
  OFS_RETURN,
  OP_DONE,
} from "../../../src/core/progs/pr_comp.ts";
import {
  edLoadFromFile,
  nomonsters,
  prAllocEdicts,
} from "../../../src/core/progs/pr_edict.ts";
import {
  prSetStatements,
  prSetStringsData,
} from "../../../src/core/progs/progs.ts";
import { sv, svs } from "../../../src/core/server/server.ts";
import { qcvm } from "../../../src/core/progs/progs_state.ts";
import { server_context } from "../../../src/core/host/server_context.ts";

const dprinted = [];
common.conSetPrintFunctions(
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
function loadEntities(nomonstersSet) {
  const saved = {
    prFielddefs: qcvm.prFielddefs,
    prFunctions: qcvm.prFunctions,
    prGlobalStruct: qcvm.prGlobalStruct,
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prStatements: qcvm.prStatements,
    prStringsData: qcvm.prStringsData,
    progs_sv: server_context.sv,
    progs_svs: server_context.svs,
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
  const ofs = {};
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
    qcvm.prGlobalStruct = { self: 0, other: 0, time: 0 };
    qcvm.prFielddefs = [{ type: ev_string, ofs: 28, sName: ofs.classname }];
    const spawnFunctions = [
      "worldspawn",
      "monster_army",
      "info_player_start",
      "monster_dog",
    ];
    qcvm.prFunctions = [{ firstStatement: 0, sName: 0 }].concat(
      spawnFunctions.map((name) => ({
        firstStatement: 0,
        parmStart: 0,
        locals: 0,
        profile: 0,
        sName: ofs[name],
        numparms: 0,
        parmSize: [],
      })),
    );
    prSetStatements([{ op: OP_DONE, a: OFS_RETURN, b: 0, c: 0 }]);

    svs.maxclients = 1;
    sv.edicts = prAllocEdicts(16, 105);
    sv.num_edicts = 2;
    sv.max_edicts = 16;
    sv.time = 1;
    sv.nomonsters = nomonstersSet;
    // edLoadFromFile reserves signon space before each spawn function
    const signon = new common.SizeBuf();
    common.szAlloc(signon, 4000);
    sv.signon = signon;
    sv.signon_buffers = [signon];
    sv.num_signon_buffers = 1;
    server_context.sv = sv;
    server_context.svs = svs;

    dprinted.length = 0;
    edLoadFromFile(ENTITIES);

    const alive = [];
    for (let i = 0; i < sv.num_edicts; i++) {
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
    prSetStatements(saved.prStatements);
    prSetStringsData(saved.prStringsData);
    Object.assign(sv, saved.svFields);
    server_context.sv = saved.progs_sv;
    server_context.svs = saved.progs_svs;
    svs.maxclients = saved.maxclients;
  }
}

Deno.test("nomonsters is registered and defaults to 0 (id behaviour)", () => {
  assertEqual(nomonsters.name, "nomonsters", "cvar name");
  assertEqual(nomonsters.string, "0", "default");
});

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
