// r_lerpmodels and r_lerpmove: FitzQuake/QuakeSpasm interpolation of
// alias-model animation (aliasSetupFrame, render/frontend/instances.ts) and
// MOVETYPE_STEP movement (aliasSetupTransform), and the lerpflags the client sets for them.

import { assertEqual, assertNear } from "../support/assert.ts";
import { makeAliasHdr, makeModel } from "../support/render_fakes.ts";
import { snapshotFields } from "../support/sv_client_fixtures.ts";
import type { CvarDesc } from "../../src/platform/cvar_desc.ts";
import {
  Entity,
  EntityState,
  entSyncBaseForModel,
} from "../../src/sim/entity_types.ts";
import type { Model } from "../../src/sim/model/types.ts";
import {
  type AliasHdr,
  MAliasFrameDesc,
} from "../../src/sim/model/types_alias.ts";
import {
  MSprite,
  MSpriteFrame,
  MSpriteGroup,
  SPR_GROUP,
} from "../../src/sim/model/types_sprite.ts";

// Bootstrap the client renderer graph in its established safe import order.
await import("../../src/render/world_surfaces.ts");

const { aliasSetupFrame, aliasSetupTransform, LerpData, spriteFrame } =
  await import(
    "../../src/render/frontend/instances.ts"
  );
const { clRelinkEntities } = await import("../../src/client/connection.ts");
const { cl, cls, clEntities } = await import("../../src/client/session.ts");
type LerpData = InstanceType<typeof LerpData>;
// The front-end's lerp takes cl.time and whether e is the gun
const rSetupAliasFrame = (
  e: Entity,
  hdr: AliasHdr,
  f: number,
  ld: LerpData,
) => aliasSetupFrame(e, hdr, f, cl.time, ld);
const rSetupEntityTransform = (e: Entity, ld: LerpData) =>
  aliasSetupTransform(e, cl.time, e === cl.viewent, ld);
const { sv } = await import("../../src/server/state.ts");
const { PS_NOLERP, PS_BOX } = await import(
  "../../src/games/shared/protocol.ts"
);
const {
  clResetPrediction,
  clSetValidSequence,
  clSetServerSequence,
  clGetEntityFrame,
} = await import("../../src/client/predict/prediction.ts");
const { r_lerpmodels, r_lerpmove, r_nolerp_list } = await import(
  "../../src/render/frontend/refdef.ts"
);
const {
  LERP_EXPLICIT,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  LERP_RESETANIM2,
  LERP_RESETMOVE,
} = await import("../../src/sim/limits.ts");
const { MOD_NOLERP, mod_alias } = await import("../../src/sim/model/types.ts");
const { modSetAllExtraFlags, modSetExtraFlags, nameInList } = await import(
  "../../src/sim/model/alias.ts"
);
const { modFindName } = await import("../../src/sim/model/known.ts");
const { gameClientState, NO_CLIENT_ASSETS } = await import(
  "../../src/host/game_client.ts"
);
const { quakeClientAssets } = await import("../../src/games/quake/assets.ts");
const { TR_BindClient } = await import("../support/render_bind.ts");
await import("../support/client_calls.ts");
TR_BindClient();

function setCvar(cvar: CvarDesc, value: number): void {
  cvar.value = value;
  cvar.string = String(value);
}

// Runs fn with the lerp cvars and cl.time set, and restores them after.
function withLerp(models: number, move: number, fn: () => void): void {
  const old = {
    models: r_lerpmodels.value,
    move: r_lerpmove.value,
    time: cl.time,
  };
  try {
    setCvar(r_lerpmodels, models);
    setCvar(r_lerpmove, move);
    fn();
  } finally {
    setCvar(r_lerpmodels, old.models);
    setCvar(r_lerpmove, old.move);
    cl.time = old.time;
  }
}

// frames 0 and 1: one pose each; frame 2: a two-pose group, 0.2 s per pose
function makeHdr(): AliasHdr {
  const desc = (fields: Partial<MAliasFrameDesc>) =>
    Object.assign(new MAliasFrameDesc(), fields);
  return makeAliasHdr({
    numframes: 3,
    numposes: 4,
    frames: [
      desc({ firstpose: 0, numposes: 1, interval: 0 }),
      desc({ firstpose: 1, numposes: 1, interval: 0 }),
      desc({ firstpose: 2, numposes: 2, interval: 0.2 }),
    ],
  });
}

function makeEntity(name = "progs/ogre.mdl"): Entity & { model: Model } {
  // a known model, as the callback of the list cvars reaches
  const model = modFindName(name);
  model.type = mod_alias;
  model.flags = 0;
  return Object.assign(new Entity(), { model });
}

/** What a model precache holds for an ogre */
const ogreModel = () => makeModel({ name: "progs/ogre.mdl", type: mod_alias });

function frame(
  e: Entity,
  hdr: AliasHdr,
  f: number,
  time: number,
  ld: LerpData,
): void {
  cl.time = time;
  e.frame = f;
  rSetupAliasFrame(e, hdr, f, ld);
}

Deno.test("R_SetupAliasFrame blends to a new pose over 0.1 s", () =>
  withLerp(1, 0, () => {
    const hdr = makeHdr();
    const e = makeEntity();
    const ld = new LerpData();

    // a new entity starts with LERP_RESETANIM: nothing to lerp from
    frame(e, hdr, 0, 10.0, ld);
    assertEqual(ld.pose1, 0, "first pose1");
    assertEqual(ld.pose2, 0, "first pose2");
    assertEqual(ld.blend, 1, "first blend");
    assertEqual(e.lerpflags & LERP_RESETANIM, 0, "reset flag cleared");

    frame(e, hdr, 1, 10.0, ld);
    assertEqual(ld.pose1, 0, "start pose1");
    assertEqual(ld.pose2, 1, "start pose2");
    assertNear(ld.blend, 0, 1e-4, "start blend");

    frame(e, hdr, 1, 10.05, ld);
    assertNear(ld.blend, 0.5, 1e-4, "halfway blend");

    frame(e, hdr, 1, 10.2, ld);
    assertEqual(ld.blend, 1, "finished blend");
    assertEqual(ld.pose1, 1, "finished lerp drops the old pose");

    // a pose group lerps over its own interval
    frame(e, hdr, 2, 10.0, ld); // pose 2 + ( 10.0 / 0.2 | 0 ) % 2 = 2
    assertEqual(ld.pose2, 2, "group pose");
    assertNear(e.lerptime, 0.2, 1e-4, "group lerptime");
    frame(e, hdr, 2, 10.1, ld);
    assertNear(ld.blend, 0.5, 1e-4, "group halfway");
  }));

Deno.test("an ST_FRAMETIME model's animation counts from syncbase", () =>
  withLerp(0, 0, () => {
    const hdr = makeHdr();
    const ld = new LerpData();
    // frame 2: two poses, 0.2 s each. A .mdl's animation runs from time 0.
    const mdl = makeEntity();
    mdl.syncbase = -10.1; // not used by an alias model that isn't ST_FRAMETIME
    frame(mdl, hdr, 2, 10.25, ld);
    assertEqual(ld.pose1, 3, "mdl: 10.25 / 0.2 = 51, odd, the second pose");
    const iqm = makeEntity("progs/a.iqm");
    iqm.model.synctype = 2;
    iqm.syncbase = -10.1;
    frame(iqm, hdr, 2, 10.25, ld);
    assertEqual(ld.pose1, 2, "iqm: 0.15 s after it started, the first pose");
    frame(iqm, hdr, 2, 10.35, ld);
    assertEqual(ld.pose1, 3, "iqm: 0.25 s after it started, the second pose");
    frame(iqm, hdr, 2, 9.0, ld);
    assertEqual(ld.pose1, 2, "before syncbase is the first pose");
  }));

Deno.test("an ST_FRAMETIME sprite group plays from its first frame when it appears", () => {
  const frames = Array.from({ length: 4 }, () => new MSpriteFrame());
  const group = new MSpriteGroup();
  group.numframes = 4;
  group.intervals = new Float32Array([0.1, 0.2, 0.3, 0.4]);
  group.frames = frames;
  const sprite = new MSprite();
  sprite.numframes = 1;
  sprite.frames = [{ type: SPR_GROUP, frameptr: group }];
  const model = makeModel({ synctype: 2, cache: { data: sprite } });
  const e = new Entity();
  e.model = model;
  e.frame = 0;
  for (const start of [10.1, 10.25]) {
    e.syncbase = entSyncBaseForModel(model, start);
    assertEqual(
      spriteFrame(e, start + 0.01),
      frames[0],
      "first frame at " + start,
    );
  }
});

Deno.test("R_SetupAliasFrame with r_lerpmodels 0 draws id's pose", () =>
  withLerp(0, 0, () => {
    const hdr = makeHdr();
    const e = makeEntity();
    const ld = new LerpData();
    frame(e, hdr, 0, 10.0, ld);
    frame(e, hdr, 1, 10.01, ld);
    assertEqual(ld.pose1, 1, "pose1");
    assertEqual(ld.pose2, 1, "pose2");
    assertEqual(ld.blend, 1, "blend");
    frame(e, hdr, 2, 10.3, ld); // 2 + ( 10.3 / 0.2 | 0 ) % 2 = 3
    assertEqual(ld.pose2, 3, "group pose");
    assertEqual(ld.pose1, 3, "group pose1");
  }));

Deno.test("LERP_RESETANIM, LERP_RESETANIM2 and model changes stop the blend", () =>
  withLerp(1, 0, () => {
    const hdr = makeHdr();
    const e = makeEntity();
    const ld = new LerpData();
    frame(e, hdr, 0, 10.0, ld);

    e.lerpflags |= LERP_RESETANIM;
    frame(e, hdr, 1, 10.0, ld);
    assertEqual(ld.pose1, 1, "RESETANIM pose1");
    assertEqual(ld.blend, 1, "RESETANIM blend");

    // muzzle flash: no lerping for two frames
    e.lerpflags |= LERP_RESETANIM | LERP_RESETANIM2;
    frame(e, hdr, 0, 10.5, ld);
    assertEqual(ld.blend, 1, "first frame after flash");
    frame(e, hdr, 1, 10.5, ld);
    assertEqual(ld.pose1, 1, "second frame after flash pose1");
    assertEqual(ld.blend, 1, "second frame after flash");
    frame(e, hdr, 0, 11.0, ld);
    assertEqual(ld.pose1, 1, "third frame lerps from pose1");
    assertNear(ld.blend, 0, 1e-4, "third frame lerps");

    // a new model under the entity (view.ts, temp_entities.ts set e.model directly)
    const hdr2 = makeHdr();
    frame(e, hdr2, 1, 11.0, ld);
    assertEqual(ld.pose1, 1, "new model pose1");
    assertEqual(ld.blend, 1, "new model blend");
  }));

Deno.test("Mod_SetExtraFlags marks the game's double size and full light models", () => {
  const oldAssets = gameClientState.assets;
  const flags = (name: string) => {
    const mod = makeEntity(name).model;
    modSetExtraFlags(mod);
    return [mod.doublesize, mod.fulllight].join();
  };
  try {
    gameClientState.assets = quakeClientAssets;
    assertEqual(flags("progs/eyes.mdl"), "true,false", "eyes");
    assertEqual(flags("progs/flame.mdl"), "false,true", "flame");
    assertEqual(flags("progs/flame2.mdl"), "false,true", "flame2");
    assertEqual(flags("progs/ogre.mdl"), "false,false", "ogre");
    gameClientState.assets = NO_CLIENT_ASSETS;
    assertEqual(flags("progs/eyes.mdl"), "false,false", "eyes, no game");
  } finally {
    gameClientState.assets = oldAssets;
  }
});

Deno.test("r_nolerp_list models (MOD_NOLERP) lerp only with r_lerpmodels 2", () => {
  const oldList = r_nolerp_list.string;
  try {
    r_nolerp_list.string = quakeClientAssets.noLerpModels.join(",");
    withLerp(1, 0, () => {
      const hdr = makeHdr();
      const e = makeEntity("progs/flame2.mdl");
      modSetAllExtraFlags();
      const ld = new LerpData();
      frame(e, hdr, 0, 10.0, ld);
      frame(e, hdr, 1, 10.05, ld);
      if ((e.model.flags & MOD_NOLERP) === 0) {
        throw new Error("flame2 should get MOD_NOLERP");
      }
      assertEqual(ld.blend, 1, "nolerp model at 1");
      assertEqual(ld.pose1, 1, "nolerp model pose1");

      setCvar(r_lerpmodels, 2);
      frame(e, hdr, 0, 10.1, ld);
      assertEqual(ld.pose1, 1, "nolerp model at 2 pose1");
      assertNear(ld.blend, 0, 1e-4, "nolerp model at 2 lerps");

      // a changed list takes effect without a reload: its callback reflags
      setCvar(r_lerpmodels, 1);
      r_nolerp_list.string = "progs/flame.mdl";
      modSetAllExtraFlags();
      frame(e, hdr, 1, 10.3, ld);
      assertEqual(
        e.model.flags & MOD_NOLERP,
        0,
        "flag cleared when list changes",
      );
      assertNear(ld.blend, 0, 1e-4, "lerps once off the list");
    });
  } finally {
    r_nolerp_list.string = oldList;
  }
});

Deno.test("r_noshadow_list models get MOD_NOSHADOW, and a changed list takes effect without a reload", async () => {
  const { r_noshadow_list } = await import(
    "../../src/render/frontend/refdef.ts"
  );
  const { MOD_NOSHADOW } = await import("../../src/sim/model/types.ts");
  const oldList = r_noshadow_list.string;
  try {
    r_noshadow_list.string = quakeClientAssets.noShadowModels.join(",");
    const hdr = makeHdr();
    const laser = makeEntity("progs/laser.mdl");
    const soldier = makeEntity("progs/soldier.mdl");
    const ld = new LerpData();
    modSetAllExtraFlags();
    frame(laser, hdr, 0, 10.0, ld);
    frame(soldier, hdr, 0, 10.0, ld);
    assertEqual(
      (laser.model.flags & MOD_NOSHADOW) !== 0,
      true,
      "laser casts no shadow",
    );
    assertEqual(
      soldier.model.flags & MOD_NOSHADOW,
      0,
      "soldier is not on the list",
    );

    r_noshadow_list.string = "progs/soldier.mdl";
    modSetAllExtraFlags();
    frame(laser, hdr, 0, 10.1, ld);
    frame(soldier, hdr, 0, 10.1, ld);
    assertEqual(laser.model.flags & MOD_NOSHADOW, 0, "laser off the list");
    assertEqual(
      (soldier.model.flags & MOD_NOSHADOW) !== 0,
      true,
      "soldier on the list",
    );
  } finally {
    r_noshadow_list.string = oldList;
  }
});

Deno.test("nameInList matches whole comma-separated entries", () => {
  assertEqual(
    nameInList("progs/flame.mdl,progs/flame2.mdl", "progs/flame2.mdl"),
    true,
    "second entry",
  );
  assertEqual(
    nameInList("progs/flame.mdl,progs/flame2.mdl", "progs/flame.mdl"),
    true,
    "first entry",
  );
  assertEqual(
    nameInList("progs/flame2.mdl", "progs/flame.mdl"),
    false,
    "prefix",
  );
  assertEqual(
    nameInList("progs/flame.mdl,,progs/x.mdl", "progs/x.mdl"),
    true,
    "double comma",
  );
  assertEqual(nameInList("", "progs/x.mdl"), false, "empty list");
});

Deno.test("R_SetupEntityTransform slides MOVETYPE_STEP entities over 0.1 s", () =>
  withLerp(0, 1, () => {
    const e = makeEntity();
    const ld = new LerpData();
    e.lerpflags |= LERP_MOVESTEP;
    e.origin[0] = 100;
    e.angles[1] = 350;
    cl.time = 5.0;
    rSetupEntityTransform(e, ld); // LERP_RESETMOVE from the constructor
    assertEqual(e.lerpflags & LERP_RESETMOVE, 0, "reset flag cleared");
    assertNear(ld.origin[0], 100, 1e-4, "first origin");

    // the server moves it a step
    e.origin[0] = 108;
    e.angles[1] = 10;
    rSetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 100, 1e-4, "start origin");
    cl.time = 5.05;
    rSetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 104, 1e-4, "halfway origin");
    assertNear(ld.angles[1], 360, 1e-4, "halfway angle turns through 0");
    cl.time = 5.5;
    rSetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 108, 1e-4, "finished origin");

    // a teleport (LERP_RESETMOVE) snaps
    e.origin[0] = 900;
    e.lerpflags |= LERP_RESETMOVE;
    rSetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 900, 1e-4, "teleport snaps");
    assertNear(
      e.previousorigin[0],
      900,
      1e-4,
      "teleport resets previousorigin",
    );

    // r_lerpmove 0 draws the entity where it is
    e.origin[0] = 908;
    setCvar(r_lerpmove, 0);
    rSetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 908, 1e-4, "r_lerpmove 0");

    // only MOVETYPE_STEP entities lerp, and never the gun
    setCvar(r_lerpmove, 1);
    e.lerpflags &= ~LERP_MOVESTEP;
    cl.time = 6.0;
    e.origin[0] = 916;
    rSetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 916, 1e-4, "not MOVESTEP");

    const oldViewent = cl.viewent;
    try {
      cl.viewent = e;
      e.lerpflags |= LERP_MOVESTEP;
      e.origin[0] = 924;
      rSetupEntityTransform(e, ld);
      assertNear(ld.origin[0], 924, 1e-4, "viewent");
    } finally {
      cl.viewent = oldViewent;
    }
  }));

function sendPacket(seq: number, x: number, effects: number): void {
  clSetServerSequence(seq);
  clSetValidSequence(seq);
  const pak = clGetEntityFrame(seq).packetEntities;
  pak.numEntities = 2;
  for (let i = 0; i < 2; i++) {
    const s = new EntityState();
    s.number = 2 + i;
    s.modelindex = 1;
    s.origin[0] = x;
    s.angles[1] = 0;
    s.effects = effects;
    // entity 2 is a walking monster, entity 3 isn't
    s.solid = i === 0 ? PS_BOX | PS_NOLERP : PS_BOX;
    pak.store(i, s);
  }
}

function saveClient() {
  return {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.numEntities,
    view: cl.viewentity,
    model: cl.modelPrecache[1],
    time: cl.time,
    m0: cl.mtime[0],
    m1: cl.mtime[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
  };
}

function restoreClient(old: ReturnType<typeof saveClient>): void {
  clResetPrediction();
  sv.active = old.active;
  cl.maxclients = old.maxclients;
  cl.numEntities = old.num;
  cl.viewentity = old.view;
  cl.modelPrecache[1] = old.model;
  cl.time = old.time;
  cl.mtime[0] = old.m0;
  cl.mtime[1] = old.m1;
  cls.demoplayback = old.demo;
  cls.timedemo = old.timedemo;
  for (let i = 2; i <= 3; i++) {
    clEntities[i].model = null;
    clEntities[i]._lastPESeq = 0;
    clEntities[i].lerpflags = LERP_RESETMOVE | LERP_RESETANIM;
  }
}

Deno.test("CL_LinkPacketEntities sets lerpflags from the packet", () =>
  withLerp(1, 1, () => {
    const old = saveClient();
    try {
      clResetPrediction();
      sv.active = false;
      cls.demoplayback = false;
      cls.timedemo = false;
      cl.maxclients = 1;
      cl.viewentity = 1;
      cl.numEntities = 4;
      cl.modelPrecache[1] = ogreModel();
      clEntities[2]._lastPESeq = 0;
      clEntities[3]._lastPESeq = 0;

      cl.mtime[1] = 0.9;
      cl.mtime[0] = 1.0;
      cl.time = 1.0;
      sendPacket(1, 0, 0);
      clEntities[2].lerpflags = 0;
      clEntities[3].lerpflags = 0;
      clRelinkEntities();

      // first appearance: nothing to lerp from
      assertEqual(
        clEntities[2].lerpflags & (LERP_RESETMOVE | LERP_RESETANIM),
        LERP_RESETMOVE | LERP_RESETANIM,
        "new entity resets",
      );
      assertEqual(
        clEntities[2].lerpflags & LERP_MOVESTEP,
        LERP_MOVESTEP,
        "PS_NOLERP sets LERP_MOVESTEP",
      );
      assertEqual(
        clEntities[3].lerpflags & LERP_MOVESTEP,
        0,
        "no PS_NOLERP, no LERP_MOVESTEP",
      );

      // a step, then a muzzle flash
      clEntities[2].lerpflags &= ~(LERP_RESETMOVE | LERP_RESETANIM);
      cl.mtime[1] = 1.0;
      cl.mtime[0] = 1.1;
      cl.time = 1.1;
      sendPacket(2, 8, 0x0002); // EF_MUZZLEFLASH
      clRelinkEntities();
      assertEqual(
        clEntities[2].lerpflags & LERP_RESETMOVE,
        0,
        "a step is not a teleport",
      );
      assertEqual(
        clEntities[2].lerpflags & (LERP_RESETANIM | LERP_RESETANIM2),
        LERP_RESETANIM | LERP_RESETANIM2,
        "muzzle flash stops the anim lerp",
      );
      assertNear(
        clEntities[2].origin[0],
        8,
        1e-4,
        "MOVESTEP still snaps for r_lerpmove",
      );

      // with r_lerpmodels 2 the flash doesn't
      setCvar(r_lerpmodels, 2);
      clEntities[2].lerpflags &= ~(LERP_RESETANIM | LERP_RESETANIM2);
      cl.mtime[1] = 1.1;
      cl.mtime[0] = 1.2;
      cl.time = 1.2;
      sendPacket(3, 16, 0x0002);
      clRelinkEntities();
      assertEqual(
        clEntities[2].lerpflags & LERP_RESETANIM2,
        0,
        "r_lerpmodels 2 ignores the flash",
      );
      // clRelinkEntities's NQ loop clears ent.model at every packet on
      // this path; that mustn't count as a model change or a removal
      assertEqual(
        clEntities[2].lerpflags & (LERP_RESETANIM | LERP_RESETMOVE),
        0,
        "a new packet keeps the lerps",
      );

      // a jump of more than 100 units is a teleport
      cl.mtime[1] = 1.2;
      cl.mtime[0] = 1.3;
      cl.time = 1.3;
      sendPacket(4, 500, 0);
      clRelinkEntities();
      assertEqual(
        clEntities[2].lerpflags & LERP_RESETMOVE,
        LERP_RESETMOVE,
        "teleport resets the move lerp",
      );
      assertEqual(
        clEntities[3].lerpflags & LERP_RESETMOVE,
        LERP_RESETMOVE,
        "teleport (not MOVESTEP)",
      );
    } finally {
      restoreClient(old);
    }
  }));

Deno.test("CL_RelinkEntities (NQ) resets the lerp on teleport and removal", () =>
  withLerp(1, 1, () => {
    const old = saveClient();
    try {
      clResetPrediction();
      clSetValidSequence(0); // NetQuake path
      sv.active = false;
      cls.demoplayback = false;
      cls.timedemo = false;
      cl.maxclients = 1;
      cl.viewentity = 1;
      cl.numEntities = 4;
      cl.mtime[1] = 1.0;
      cl.mtime[0] = 1.1;
      cl.time = 1.05;
      const e = clEntities[2];
      e.model = ogreModel();
      e.msgtime = 1.1;
      e.forcelink = false;
      e.lerpflags = 0;
      e.msgOrigins[1][0] = 0;
      e.msgOrigins[0][0] = 500;
      clRelinkEntities();
      assertEqual(e.lerpflags & LERP_RESETMOVE, LERP_RESETMOVE, "teleport");
      assertNear(e.origin[0], 500, 1e-4, "teleport snaps");

      // a MOVETYPE_STEP entity isn't cl_lerped when r_lerpmove will lerp it
      e.lerpflags = LERP_MOVESTEP;
      e.msgOrigins[1][0] = 0;
      e.msgOrigins[0][0] = 8;
      clRelinkEntities();
      assertNear(e.origin[0], 8, 1e-4, "MOVESTEP not cl_lerped");
      e.lerpflags = 0;
      clRelinkEntities();
      assertNear(e.origin[0], 4, 1e-4, "others are cl_lerped");

      // left out of the last message: removed, and reset for the next user
      e.msgtime = 1.0;
      clRelinkEntities();
      assertEqual(e.model, null, "removed");
      assertEqual(
        e.lerpflags & (LERP_RESETMOVE | LERP_RESETANIM),
        LERP_RESETMOVE | LERP_RESETANIM,
        "removal resets",
      );
    } finally {
      restoreClient(old);
    }
  }));

Deno.test("CL_EntityNum and CL_NoLerpMuzzleFlash set the reset flags", async () => {
  const { clEntityNum } = await import("../../src/client/slots.ts");
  const { clNoLerpMuzzleFlash } = await import(
    "../../src/client/connection.ts"
  );
  const old = saveClient();
  const oldView = cl.viewent.lerpflags;
  try {
    // A new slot starts with its lerps reset (clEntityNum, johnfitz).
    cl.numEntities = 2;
    clEntities[2].lerpflags = 0;
    clEntities[3].lerpflags = 0;
    clEntityNum(3);
    assertEqual(cl.numEntities, 4, "slots grow to the number");
    assertEqual(
      clEntities[2].lerpflags,
      LERP_RESETMOVE | LERP_RESETANIM,
      "skipped slot reset",
    );
    assertEqual(
      clEntities[3].lerpflags,
      LERP_RESETMOVE | LERP_RESETANIM,
      "new slot reset",
    );

    // An existing slot keeps its flags.
    clEntities[3].lerpflags = LERP_MOVESTEP;
    clEntityNum(3);
    assertEqual(
      clEntities[3].lerpflags,
      LERP_MOVESTEP,
      "existing slot untouched",
    );

    // The muzzle flash stops the lerp for two pose changes, on the gun
    // for the view entity and on the entity itself otherwise.
    cl.viewentity = 2;
    cl.viewent.lerpflags = 0;
    clNoLerpMuzzleFlash(2);
    assertEqual(
      cl.viewent.lerpflags,
      LERP_RESETANIM | LERP_RESETANIM2,
      "gun reset",
    );
    assertEqual(
      clEntities[2].lerpflags & LERP_RESETANIM2,
      0,
      "view entity itself untouched",
    );
    clNoLerpMuzzleFlash(3);
    assertEqual(
      clEntities[3].lerpflags,
      LERP_MOVESTEP | LERP_RESETANIM | LERP_RESETANIM2,
      "other entity reset",
    );
  } finally {
    cl.viewent.lerpflags = oldView;
    restoreClient(old);
  }
});

// U_LERPFINISH under PROTOCOL_ICARO (PE_LERPFINISH, PF_LERPFINISH): the real server
// physics and datagram writers, then the client parser and relink.

interface ThinkPlan {
  interval: number;
  /** MOVETYPE_NONE when absent */
  movetype?: number;
}

// Runs one svPhysics frame over thinking entities, writes the datagram the
// server would send, and has the client parse and link it. plans[num] is
// that entity's think. Calls check(bytes) with the client state. staleFlags is
// the lerpflags the entities start with.
async function lerpFinishRoundTrip(
  plans: Record<number, ThinkPlan>,
  check: (bytes: Uint8Array) => void,
  staleFlags = 0,
): Promise<void> {
  const { DFunction, OFS_RETURN, OP_CALL0, OP_DONE } = await import(
    "../../src/vm/opcodes.ts"
  );
  const { prAllocEdicts } = await import("../../src/vm/progs_init.ts");
  const { statementCode } = await import("../support/synthetic_progs.ts");
  const { qcvm } = await import("../../src/vm/progs.ts");
  const { serverState } = await import("../support/server_state.ts");
  const { Client, svs } = await import("../../src/server/state.ts");
  const { svPhysics } = await import("../../src/server/physics.ts");
  const { svWriteEntitiesToClient, svWritePlayersToClient } = await import(
    "../../src/server/entity_send.ts"
  );
  const { SV_TestState } = await import("../support/sv_test_state.ts");
  const { clParseServerMessage, clSetProtocol } = await import(
    "../../src/client/net/parse/message.ts"
  );
  const { clState } = await import("../../src/client/client_state.ts");
  const sizebuf = await import("../../src/net/sizebuf.ts");
  const msgIo = await import("../../src/net/msg_write.ts");
  const { msgState } = await import("../../src/net/msg_read.ts");
  const net_framing = await import("../../src/net/framing.ts");
  const protocol = await import("../../src/games/shared/protocol.ts");

  const G_THINK = 30; // global holding the think builtin's function number
  const count = Math.max(...Object.keys(plans).map(Number)) + 1;
  const saved = {
    builtins: qcvm.prBuiltins,
    numbuiltins: qcvm.prNumbuiltins,
    functions: qcvm.prFunctions,
    floats: qcvm.prGlobalsFloat,
    ints: qcvm.prGlobalsInt,
    strings: qcvm.prStringsData,
    stringsSize: qcvm.prStringsSize,
    code: qcvm.prCode,
    ctxSv: serverState.sv,
    ctxSvs: serverState.svs,
    msgData: net_framing.netMessage.data,
    msgMax: net_framing.netMessage.maxsize,
    msgSize: net_framing.netMessage.cursize,
    common: msgState.netMessage,
    protocol: cl.protocol,
    signon: cls.signon,
    viewent: cl.viewent.lerpflags,
    playerindex: clState.clPlayerindex,
  };
  const old = saveClient();
  const edicts = prAllocEdicts(count, 105);
  const gs = {
    self: 0,
    other: 0,
    time: 0,
    StartFrame: 3,
    PlayerPreThink: 3,
    PlayerPostThink: 3,
    force_retouch: 0,
  };
  const restore = SV_TestState({
    sv: {
      edicts,
      numEdicts: count,
      maxEdicts: count,
      time: 10,
      modelPrecache: ["", "progs/player.mdl"],
    },
    svs: {
      maxclients: 1,
      clients: [{
        ...snapshotFields(),
        csqc: {},
        teleport: {},
        active: true,
        spawned: true,
        edict: edicts[1],
        localtime: 0,
        hold: {},
        pmove: {},
        move: {
          last: {
            forwardmove: 0,
            sidemove: 0,
            upmove: 0,
            buttons: 0,
            impulse: 0,
          },
        },
      }],
    },
    globals: gs,
    phys: { svLinkEdict: () => {}, svPointContents: () => -1 },
    frametime: 0.0125,
  });

  try {
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.prGlobalsFloat = new Float32Array(buffer);
    qcvm.prGlobalsInt = new Int32Array(buffer);
    qcvm.prGlobalsInt[G_THINK] = 2;
    qcvm.prBuiltins = [() => {}, () => {
      const e = edicts[gs.self];
      e.v.frame = e.v.frame + 1;
      e.v.nextthink = gs.time + plans[gs.self].interval;
    }];
    qcvm.prNumbuiltins = 2;
    const fn = (firstStatement: number) =>
      Object.assign(new DFunction(), { firstStatement });
    // 1: the think; 2: its builtin; 3: does nothing
    qcvm.prFunctions = [new DFunction(), fn(0), fn(-1), fn(1)];
    qcvm.prCode = statementCode([
      { op: OP_CALL0, a: G_THINK, b: 0, c: 0 },
      { op: OP_DONE, a: OFS_RETURN, b: 0, c: 0 },
    ]);
    qcvm.prStringsData = new Uint8Array([0, 97, 0]); // v.model = 1: "a"
    qcvm.prStringsSize = 3;
    serverState.sv = sv;
    serverState.svs = svs;

    for (let num = 0; num < count; num++) {
      const e = edicts[num];
      const plan = plans[num];
      e.v.movetype = plan?.movetype ?? 0; // MOVETYPE_NONE
      if (plan === undefined) continue;
      e.v.model = 1;
      e.v.modelindex = 1;
      e.v.health = 100;
      e.v.flags = 512; // FL_ONGROUND
      e.v.watertype = -1; // CONTENTS_EMPTY
      e.v.think = 1;
      e.v.nextthink = sv.time;
      e.numLeafs = 1;
      e.leafnums[0] = 0;
    }

    svPhysics();

    const msg = new sizebuf.SizeBuf();
    msg.data = new Uint8Array(4096);
    msg.maxsize = 4096;
    msgIo.msgWriteByte(msg, protocol.svc_time);
    msgIo.msgWriteFloat(msg, sv.time);
    msgIo.msgWriteByte(msg, protocol.svc_serversequence);
    msgIo.msgWriteLong(msg, 1);
    msgIo.msgWriteByte(msg, 0); // no base
    const client = new Client();
    client.outgoingSequence = 1;
    const pvs = new Uint8Array([1]);
    svWritePlayersToClient(client, edicts[1], pvs, msg);
    svWriteEntitiesToClient(client, edicts[1], pvs, msg);
    const bytes = msg.data.slice(0, msg.cursize);

    sv.active = false;
    cls.demoplayback = false;
    cls.timedemo = false;
    cls.signon = 4; // SIGNONS: no reply to the server
    cl.maxclients = 1;
    cl.viewentity = 1;
    cl.modelPrecache[1] = ogreModel();
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(4096);
    net_framing.netMessage.maxsize = 4096;
    clSetProtocol(protocol.PROTOCOL_ICARO, 0);
    clState.clPlayerindex = 1; // progs/player.mdl, as the model list sets

    {
      clResetPrediction();
      cl.numEntities = count;
      for (let num = 1; num < count; num++) {
        clEntities[num].lerpflags = staleFlags;
        clEntities[num].lerpfinish = 0;
        clEntities[num]._lastPESeq = 0;
      }
      cl.mtime[0] = sv.time - 0.0125;
      sizebuf.szClear(net_framing.netMessage);
      sizebuf.szWrite(net_framing.netMessage, bytes, bytes.length);
      clParseServerMessage();
      assertEqual(
        msgState.msgReadCount,
        bytes.length,
        "the client read the whole message",
      );
      cl.time = cl.mtime[0];
      clRelinkEntities();
      check(bytes);
    }
  } finally {
    qcvm.prBuiltins = saved.builtins;
    qcvm.prNumbuiltins = saved.numbuiltins;
    qcvm.prFunctions = saved.functions;
    qcvm.prGlobalsFloat = saved.floats;
    qcvm.prGlobalsInt = saved.ints;
    qcvm.prStringsData = saved.strings;
    qcvm.prStringsSize = saved.stringsSize;
    qcvm.prCode = saved.code;
    serverState.sv = saved.ctxSv;
    serverState.svs = saved.ctxSvs;
    restore();
    net_framing.netMessage.data = saved.msgData;
    net_framing.netMessage.maxsize = saved.msgMax;
    net_framing.netMessage.cursize = saved.msgSize;
    msgState.netMessage = saved.common;
    cl.protocol = saved.protocol;
    cls.signon = saved.signon;
    cl.viewent.lerpflags = saved.viewent;
    clState.clPlayerindex = saved.playerindex;
    restoreClient(old);
    for (let num = 1; num < count; num++) clEntities[num].model = null;
  }
}

const MOVETYPE_STEP = 4;

Deno.test("a 0.2 s think reaches the client as lerpfinish", async () => {
  // 1: the player; 2: a walking monster; 3: an animating MOVETYPE_NONE
  const plans: Record<number, ThinkPlan> = {
    1: { interval: 0.2 },
    2: { interval: 0.2, movetype: MOVETYPE_STEP },
    3: { interval: 0.5 },
  };
  let runs = 0;
  await lerpFinishRoundTrip(plans, () => {
    runs++;
    for (const num of [1, 2, 3]) {
      const ent = clEntities[num];
      assertEqual(
        (ent.lerpflags & LERP_FINISH) !== 0,
        true,
        `entity ${num} LERP_FINISH`,
      );
      // thought at time 10, so the next one is due at 10 + interval; the
      // moment is in milliseconds
      const error = Math.abs(ent.lerpfinish - (10 + plans[num].interval));
      assertEqual(error <= 0.5e-3 + 1e-4, true, `entity ${num} time`);
    }
  });
  assertEqual(runs, 1, "checked");
});

Deno.test("a 0.1 s think sends nothing", async () => {
  await lerpFinishRoundTrip(
    {
      1: { interval: 0.1 },
      2: { interval: 0.1, movetype: MOVETYPE_STEP },
      3: { interval: 0.1 },
      4: { interval: 2 }, // too long to send
    },
    () => {
      for (const num of [1, 2, 3, 4]) {
        assertEqual(
          clEntities[num].lerpflags & LERP_FINISH,
          0,
          `entity ${num} LERP_FINISH`,
        );
      }
    },
  );
});

Deno.test("an entity whose think interval returns to 0.1 s loses LERP_FINISH", async () => {
  await lerpFinishRoundTrip(
    { 1: { interval: 0.1 }, 2: { interval: 0.2 } },
    () => {
      assertEqual(clEntities[2].lerpflags & LERP_FINISH, LERP_FINISH, "set");
    },
  );
  await lerpFinishRoundTrip(
    { 1: { interval: 0.1 }, 2: { interval: 0.1 } },
    () => {
      assertEqual(clEntities[2].lerpflags & LERP_FINISH, 0, "cleared");
    },
    LERP_FINISH,
  );
});

Deno.test("R_SetupAliasFrame blends over the time to lerpfinish", () =>
  withLerp(1, 1, () => {
    const e = makeEntity();
    const hdr = makeHdr();
    const ld = new LerpData();
    frame(e, hdr, 0, 1.0, ld);
    e.lerpflags |= LERP_FINISH;
    e.lerpfinish = 1.2;
    frame(e, hdr, 1, 1.0, ld);
    frame(e, hdr, 1, 1.1, ld);
    assertNear(ld.blend, 0.5, 1e-4, "half way through a 0.2 s interval");
  }));

// QuakeSpasm view.c V_CalcRefdef: the gun takes the player's LERP_FINISH and
// lerpfinish, so its frames blend over the player's think interval.
Deno.test("the view weapon blends over the time to the player's lerpfinish", async () => {
  const { vCalcRefdef } = await import("../../src/client/view/view.ts");
  const { rRefdef } = await import("../../src/render/frontend/refdef.ts");
  const { STAT_WEAPON, STAT_WEAPONFRAME } = await import(
    "../../src/games/quake/constants.ts"
  );

  let runs = 0;
  await lerpFinishRoundTrip(
    { 1: { interval: 0.2 } },
    () =>
      withLerp(1, 1, () => {
        runs++;
        const old = {
          viewent: cl.viewent,
          weapon: cl.stats[STAT_WEAPON],
          weaponframe: cl.stats[STAT_WEAPONFRAME],
          vieworg: Float32Array.from(rRefdef.vieworg),
          viewangles: Float32Array.from(rRefdef.viewangles),
        };
        try {
          const view = cl.viewent = new Entity();
          // a stale flag, and the reset flags the gun must keep
          view.lerpflags = LERP_FINISH | LERP_RESETANIM2;
          const hdr = makeHdr();
          const ld = new LerpData();
          const t0 = cl.time;
          cl.stats[STAT_WEAPON] = 1;
          cl.stats[STAT_WEAPONFRAME] = 0;
          vCalcRefdef();
          assertEqual(
            view.lerpflags,
            LERP_FINISH | LERP_RESETANIM2,
            "gun lerpflags",
          );
          assertEqual(
            view.lerpfinish,
            clEntities[1].lerpfinish,
            "lerpfinish",
          );

          view.lerpflags &= ~LERP_RESETANIM2;
          view.lerpflags |= LERP_RESETANIM;
          rSetupAliasFrame(view, hdr, view.frame, ld);
          cl.stats[STAT_WEAPONFRAME] = 1;
          vCalcRefdef();
          rSetupAliasFrame(view, hdr, view.frame, ld); // the blend starts
          cl.time = t0 + 0.1;
          rSetupAliasFrame(view, hdr, view.frame, ld);
          // The player thought one server frame before this datagram, so
          // 0.19 s of the 0.2 s are left; without lerpfinish it is 0.1 s.
          assertNear(
            ld.blend,
            0.1 / (clEntities[1].lerpfinish - t0),
            1e-4,
            "gun blend 0.1 s after the frame change",
          );
          assertEqual(
            ld.blend > 0.6,
            false,
            "slower than 0.1 s frames",
          );
        } finally {
          cl.viewent = old.viewent;
          cl.stats[STAT_WEAPON] = old.weapon;
          cl.stats[STAT_WEAPONFRAME] = old.weaponframe;
          rRefdef.vieworg.set(old.vieworg);
          rRefdef.viewangles.set(old.viewangles);
        }
      }),
  );
  assertEqual(runs, 1, "checked");
});

Deno.test("R_SetupAliasFrame with LERP_EXPLICIT takes its poses and blend from the entity", () =>
  withLerp(1, 0, () => {
    const hdr = makeHdr();
    const e = makeEntity();
    const ld = new LerpData();
    e.lerpflags = LERP_EXPLICIT | LERP_RESETANIM | LERP_RESETMOVE;
    e.frame2 = 2; // the group of two poses, 0.2 s each
    e.lerpfrac = 0.25;
    e.frame1time = 0;
    e.frame2time = 0.25; // the second pose of the group
    frame(e, hdr, 1, 10.0, ld);
    assertEqual(ld.pose1, 1, "frame 1's pose");
    assertEqual(ld.pose2, 3, "the group's second pose at 0.25 s");
    assertEqual(ld.blend, 0.25, "lerpfrac");
    assertEqual(
      e.lerpflags & LERP_RESETANIM,
      LERP_RESETANIM,
      "left to the program",
    );

    e.frame2 = 9; // out of range is frame 0
    e.frame2time = 0;
    frame(e, hdr, 7, 10.0, ld);
    assertEqual(ld.pose1, 0, "an out-of-range frame is 0");
    assertEqual(ld.pose2, 0);
  }));

Deno.test("an attached entity slides over its parent's finish time, not its own lerpfinish", () =>
  withLerp(0, 1, () => {
    const e = makeEntity();
    const ld = new LerpData();
    e.lerpflags |= LERP_MOVESTEP | LERP_FINISH;
    e.lerpfinish = 1000; // its own animation timing
    e.tagEntity = 2;
    e.slideInherit = true;
    e.slideFinish = 0; // the parent thinks every 0.1 s
    e.origin[0] = 100;
    cl.time = 5.0;
    rSetupEntityTransform(e, ld);
    e.origin[0] = 108;
    rSetupEntityTransform(e, ld);
    cl.time = 5.05;
    rSetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 104, 1e-4, "halfway over 0.1 s");
  }));
