import { CONTENTS_EMPTY } from "../src/core/bspfile.ts";
import { PR_InitBuiltins } from "../src/core/server/pr_cmds.ts";
import { OFS_PARM0, OFS_RETURN } from "../src/core/pr_comp.ts";
import { PR_AllocEdicts } from "../src/core/pr_edict.ts";
import "../src/core/progs.ts";
import {
  MOVETYPE_PUSH,
  SOLID_BBOX,
  SOLID_BSP,
  sv,
  teamplay,
} from "../src/core/server/server.ts";
import { sv_aim } from "../src/core/server/sv_main.ts";
import { SV_ClearWorld, SV_LinkEdict } from "../src/core/server/world.ts";
import { qcvm } from "../src/core/progs_state.ts";
import { server_context } from "../src/core/server_context.ts";

function assertNear(actual, expected, epsilon, message) {
  if (
    Number.isFinite(actual) !== true || Math.abs(actual - expected) > epsilon
  ) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function configureTarget(ent, origin, team) {
  ent.v.origin.set(origin);
  ent.v.mins.set([-16, -16, -24]);
  ent.v.maxs.set([16, 16, 32]);
  ent.v.solid = SOLID_BBOX;
  ent.v.takedamage = 2;
  ent.v.team = team;
}

Deno.test("PF_aim filters teammates with the engine teamplay cvar", () => {
  const oldBuiltins = qcvm.pr_builtins;
  const oldNumBuiltins = qcvm.pr_numbuiltins;
  const oldGlobalStruct = qcvm.pr_global_struct;
  const oldGlobalsFloat = qcvm.pr_globals_float;
  const oldGlobalsInt = qcvm.pr_globals_int;
  const oldProgsSV = server_context.sv;
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.num_edicts;
  const oldMaxEdicts = sv.max_edicts;
  const oldModels = sv.models;
  const oldWorldmodel = sv.worldmodel;
  const oldTeamplayString = teamplay.string;
  const oldTeamplayValue = teamplay.value;
  const oldAimString = sv_aim.string;
  const oldAimValue = sv_aim.value;

  const globalsBuffer = new ArrayBuffer(64 * 4);
  const globalsFloat = new Float32Array(globalsBuffer);
  const globalsInt = new Int32Array(globalsBuffer);
  const qcGlobals = {
    v_forward: new Float32Array([1, 0, 0]),
    teamplay: 0,
  };
  const emptyHull = {
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clip_mins: new Float32Array(3),
  };
  const worldmodel = {
    type: 0,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  };

  try {
    sv.edicts = PR_AllocEdicts(4, 105);
    sv.num_edicts = 4;
    sv.max_edicts = 4;
    sv.models = new Array(256).fill(null);
    sv.models[1] = worldmodel;
    sv.worldmodel = worldmodel;
    server_context.sv = sv;

    const world = sv.edicts[0];
    const shooter = sv.edicts[1];
    const teammate = sv.edicts[2];
    const enemy = sv.edicts[3];
    world.v.solid = SOLID_BSP;
    world.v.movetype = MOVETYPE_PUSH;
    world.v.modelindex = 1;
    shooter.v.team = 1;
    configureTarget(teammate, [128, 0, 0], 1);
    configureTarget(enemy, [128, 16, 64], 2);

    SV_ClearWorld();
    SV_LinkEdict(teammate, false);
    SV_LinkEdict(enemy, false);

    qcvm.pr_global_struct = qcGlobals;
    qcvm.pr_globals_float = globalsFloat;
    qcvm.pr_globals_int = globalsInt;
    globalsInt[OFS_PARM0] = 1;
    PR_InitBuiltins();
    sv_aim.string = "0.9";
    sv_aim.value = 0.9;

    teamplay.string = "1";
    teamplay.value = 1;
    qcGlobals.teamplay = 0;
    qcvm.pr_builtins[44]();
    assertNear(globalsFloat[OFS_RETURN], 0.89442719, 0.000001, "team aim X");
    assertNear(globalsFloat[OFS_RETURN + 1], 0, 0.000001, "team aim Y");
    assertNear(globalsFloat[OFS_RETURN + 2], 0.4472136, 0.000001, "team aim Z");

    teamplay.string = "0";
    teamplay.value = 0;
    qcGlobals.teamplay = 1;
    globalsFloat.fill(0, OFS_RETURN, OFS_RETURN + 3);
    globalsInt[OFS_PARM0] = 1;
    qcvm.pr_builtins[44]();
    assertNear(globalsFloat[OFS_RETURN], 1, 0.000001, "free aim X");
    assertNear(globalsFloat[OFS_RETURN + 1], 0, 0.000001, "free aim Y");
    assertNear(globalsFloat[OFS_RETURN + 2], 0, 0.000001, "free aim Z");
  } finally {
    qcvm.pr_builtins = oldBuiltins;
    qcvm.pr_numbuiltins = oldNumBuiltins;
    qcvm.pr_global_struct = oldGlobalStruct;
    qcvm.pr_globals_float = oldGlobalsFloat;
    qcvm.pr_globals_int = oldGlobalsInt;
    server_context.sv = oldProgsSV;
    sv.edicts = oldEdicts;
    sv.num_edicts = oldNumEdicts;
    sv.max_edicts = oldMaxEdicts;
    sv.models = oldModels;
    sv.worldmodel = oldWorldmodel;
    SV_ClearWorld();
    teamplay.string = oldTeamplayString;
    teamplay.value = oldTeamplayValue;
    sv_aim.string = oldAimString;
    sv_aim.value = oldAimValue;
  }
});
