// host/commands/model_viewer.ts: vibrate and the view* commands.

import { assertEqual } from "../../support/assert.ts";
import { serverState } from "../../support/server_state.ts";
import { qcvm } from "../../../src/vm/progs.ts";
import { exec, output } from "../../support/host_commands.ts";

const cmd = await import("../../../src/console/cmd.ts");
const pr_strings = await import("../../../src/vm/progs_strings.ts");
const server = await import("../../../src/server/state.ts");
const client = await import("../../../src/client/session.ts");
await import("../../../src/client/view/view.ts");
const types_mod = await import("../../../src/sim/model/types.ts");
const { AliasHdr, MAliasFrameDesc } = await import(
  "../../../src/sim/model/types_alias.ts"
);
const { Edict } = await import("../../../src/vm/edict_mem.ts");
const shared_mod = await import("../../../src/sim/model/known.ts");
const { TC_BindClientHost } = await import("../../support/client_host_bind.ts");

/** An alias model's header, with frames of these names */
function aliasHeader(...names: string[]) {
  return Object.assign(new AliasHdr(), {
    frames: names.map((name) => Object.assign(new MAliasFrameDesc(), { name })),
  });
}

Deno.test("vibrate with or without arguments prints nothing", () => {
  // Control: the capture sees an unregistered command's error (Ironwail's
  // suggestions, as typed)
  assertEqual(
    exec("vibrate_not_a_command\n"),
    "no cvars/commands contain 'vibrate_not_a_command'\n",
    "control",
  );

  // The form the re-release QuakeC uses (commented out in weapons.qc)
  assertEqual(
    exec("vibrate tactile/weapons/guncock.bnvib\n"),
    "",
    "with a .bnvib path",
  );
  assertEqual(exec("vibrate\n"), "", "without arguments");
  assertEqual(exec("vibrate 0.5 0.5 200\n"), "", "with numeric arguments");
});

Deno.test("the view* commands step a viewthing through its model frames", () => {
  const oldProgsSV = serverState.sv;
  const oldStrings = qcvm.prStringsData;
  const oldNumEdicts = server.sv.numEdicts;
  const oldPrecache = client.cl.modelPrecache[3];
  // the commands read cl.modelPrecache through the ClientHost
  const unbind = TC_BindClientHost();
  try {
    // no edicts: C prints a message and does nothing
    server.sv.numEdicts = 0;
    assertEqual(
      output(() => cmd.cmdExecuteString("viewnext")),
      "No viewthing on map\n",
      "no viewthing",
    );

    pr_strings.prSetStringsData(
      new TextEncoder().encode("\0player\0viewthing\0"),
    );
    const player = new Edict(0, 105);
    player.v.classname = 1;
    const thing = new Edict(1, 105);
    thing.v.classname = 8;
    thing.v.modelindex = 3;
    serverState.sv = Object.assign(new server.Server(), {
      edicts: [player, thing],
      maxEdicts: 2,
    });
    server.sv.numEdicts = 2;
    client.cl.modelPrecache[3] = Object.assign(new types_mod.Model(), {
      type: types_mod.mod_alias,
      numframes: 3,
      cache: { data: aliasHeader("stand1", "stand2", "run1") },
    });

    assertEqual(
      output(() => cmd.cmdExecuteString("viewnext")),
      "frame 1: stand2\n",
      "viewnext",
    );
    output(() => cmd.cmdExecuteString("viewnext"));
    assertEqual(
      output(() => cmd.cmdExecuteString("viewnext")),
      "frame 2: run1\n",
      "viewnext stops at the last frame",
    );
    cmd.cmdExecuteString("viewframe 0");
    assertEqual(thing.v.frame, 0, "viewframe sets the frame");
    cmd.cmdExecuteString("viewframe 9");
    assertEqual(thing.v.frame, 2, "viewframe clamps to numframes - 1");
    cmd.cmdExecuteString("viewframe 0");
    assertEqual(
      output(() => cmd.cmdExecuteString("viewprev")),
      "frame 0: stand1\n",
      "viewprev stops at frame 0",
    );

    // viewmodel: an unknown model leaves the viewthing alone
    thing.v.frame = 1;
    assertEqual(
      output(() => cmd.cmdExecuteString("viewmodel progs/nosuch.mdl")),
      "Can't load progs/nosuch.mdl\n",
      "viewmodel with a missing model",
    );
    assertEqual(thing.v.frame, 1, "frame unchanged on failure");

    // viewmodel: swaps the viewthing's precache slot and resets its frame
    const mdl = shared_mod.modFindName("progs/viewtest.mdl");
    mdl.needload = false;
    mdl.type = types_mod.mod_alias;
    mdl.numframes = 2;
    mdl.cache.data = aliasHeader("pose1", "pose2");
    cmd.cmdExecuteString("viewmodel progs/viewtest.mdl");
    assertEqual(
      client.cl.modelPrecache[3],
      mdl,
      "model_precache[ modelindex ] is the new model",
    );
    assertEqual(thing.v.frame, 0, "frame reset to 0");
    assertEqual(
      output(() => cmd.cmdExecuteString("viewnext")),
      "frame 1: pose2\n",
      "steps the new model",
    );
    // only viewprev holds the frame at 0, so this one is below the model's
    cmd.cmdExecuteString("viewframe -5");
    assertEqual(
      output(() => cmd.cmdExecuteString("viewnext")),
      "No frame -4\n",
      "a frame the model lacks is reported",
    );
    cmd.cmdExecuteString("viewframe 0");

    // a brush model has no alias frames: the frame moves, no name is printed
    client.cl.modelPrecache[3] = Object.assign(new types_mod.Model(), {
      type: 0,
      numframes: 2,
      cache: { data: null },
    });
    assertEqual(
      output(() => cmd.cmdExecuteString("viewnext")),
      "",
      "no frame name for a brush model",
    );
    assertEqual(thing.v.frame, 1, "frame still steps");
  } finally {
    serverState.sv = oldProgsSV;
    pr_strings.prSetStringsData(oldStrings);
    server.sv.numEdicts = oldNumEdicts;
    client.cl.modelPrecache[3] = oldPrecache;
    unbind();
  }
});
