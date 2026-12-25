// The instance table's producer (src/render/frontend/instances.ts): which
// entities a pass draws and in what order, the columns of each row, the
// render keys, and the sprite axes (moved from scene_passes_test.ts).
// deno-lint-ignore-file no-explicit-any

import { assertEquals } from "@std/assert";
import { assertEqual, assertNear } from "../../support/assert.ts";
import { makeBrushModel } from "../../support/brush_model.ts";
import {
  INSTANCE_ALIAS,
  INSTANCE_BRUSH,
  INSTANCE_DECAL,
  INSTANCE_DOUBLESIZE,
  INSTANCE_GUN,
  INSTANCE_HOLEY,
  INSTANCE_MIRROR_ONLY,
  INSTANCE_SHADOW,
  INSTANCE_SKELETAL,
  INSTANCE_SPRITE,
  INSTANCE_VIEWMODEL,
  type InstanceTable,
  type SceneResources,
  type SceneTables,
} from "../../../src/platform/ports/scene_port.ts";
import {
  instanceEntity,
  instanceKey,
  instanceOwners,
  instancesAddMirrorBody,
  instancesAddViewModels,
  instancesFillEntities as fillEntities,
  instancesNewMap,
  spriteAxes,
} from "../../../src/render/frontend/instances.ts";
import {
  newInstanceTable,
  newViewRecord,
} from "../../../src/render/shared/tables.ts";
import {
  gl_flashblend,
  r_drawentities,
  r_drawviewmodel,
  r_lerpmodels,
  r_lerpmove,
  r_shadows,
  rOrigin,
  vpn,
  vright,
  vup,
} from "../../../src/render/frontend/refdef.ts";
import { Entity } from "../../../src/sim/entity_types.ts";
import {
  EFLAGS_EXTERIORMODEL,
  EFLAGS_VIEWMODEL,
  ENTALPHA_ZERO,
  LERP_MOVESTEP,
} from "../../../src/sim/limits.ts";
import {
  AliasHdr,
  MAliasFrameDesc,
} from "../../../src/sim/model/types_alias.ts";
import {
  MF_HOLEY,
  mod_alias,
  mod_brush,
  mod_ext_invalid,
  MOD_NOSHADOW,
  mod_sprite,
  Model,
} from "../../../src/sim/model/types.ts";
import {
  MSprite,
  SPR_FACING_UPRIGHT,
  SPR_ORIENTED,
  SPR_SINGLE,
  SPR_VP_PARALLEL,
  SPR_VP_PARALLEL_ORIENTED,
  SPR_VP_PARALLEL_UPRIGHT,
} from "../../../src/sim/model/types_sprite.ts";
import { SURF_DRAWTURB } from "../../../src/sim/model/types_brush.ts";
import { worldDescBuild } from "../../../src/render/frontend/world_desc.ts";
import { brushModelsLoad } from "../../../src/render/frontend/brush_models.ts";
import { r_enhancedmodels } from "../../../src/sim/model/alias.ts";
import { playerSkinsBind } from "../../../src/render/frontend/player_skin.ts";

// ---------------------------------------------------------------------------
// Fixtures

/** An .mdl header of `numframes` single-pose frames, at mesh handle `mesh`. */
function aliasHeader(numframes = 4, mesh = 7): AliasHdr {
  const hdr = new AliasHdr();
  hdr.numframes = numframes;
  hdr.numposes = numframes;
  hdr.posedata = [];
  hdr.mesh = mesh;
  hdr.frames = [];
  for (let i = 0; i < numframes; i++) {
    const f = new MAliasFrameDesc();
    f.firstpose = i;
    f.numposes = 1;
    hdr.frames.push(f);
  }
  return hdr;
}

function aliasModel(hdr: AliasHdr | null = aliasHeader(), name = "a.mdl") {
  const m = new Model();
  m.name = name;
  m.type = mod_alias;
  m.cache.data = hdr;
  return m;
}

function brushModel(first: number, count: number): Model {
  const m = new Model();
  m.name = "*1";
  m.type = mod_brush;
  m.firstmodelsurface = first;
  m.nummodelsurfaces = count;
  return m;
}

function spriteModel(type: number, glTextureNum = 5): Model {
  const sprite = new MSprite();
  sprite.type = type;
  sprite.numframes = 1;
  sprite.frames = [{
    type: SPR_SINGLE,
    frameptr: { glTextureNum, left: -8, right: 8, up: 16, down: -16 },
  }] as any;
  const m = new Model();
  m.name = "s.spr";
  m.type = mod_sprite;
  m.cache.data = sprite;
  return m;
}

function ent(model: Model | null, origin = [0, 0, 0]): Entity {
  const e = new Entity();
  e.model = model;
  e.origin.set(origin);
  return e;
}

/** A RenderFrame with these visedicts. */
function frame(visedicts: (Entity | null)[], extra: any = {}): any {
  return {
    time: 10,
    viewent: new Entity(),
    viewentity: 1,
    drawviewmodel: true,
    visedicts,
    numvisedicts: visedicts.length,
    ...extra,
  };
}

const state = { rFrameCount: 1, cBrushPolys: 0 };

/** The fill, without a world. */
function instancesFillEntities(t: InstanceTable, f: any): boolean {
  return fillEntities(t, f, null, state);
}

/** Runs fn with the cvars set, then restores them. */
function withCvars(values: [any, number][], fn: () => void): void {
  const old = values.map(([c]) => c.value);
  const oldEnhanced = r_enhancedmodels.value;
  const oldFlashblend = gl_flashblend.value;
  r_enhancedmodels.value = 0;
  gl_flashblend.value = 1; // the brush models have no nodes to light
  for (const [c, v] of values) c.value = v;
  try {
    fn();
  } finally {
    values.forEach(([c], i) => c.value = old[i]);
    r_enhancedmodels.value = oldEnhanced;
    gl_flashblend.value = oldFlashblend;
    instancesNewMap(newInstanceTable(1));
  }
}

function kinds(t: InstanceTable): number[] {
  return Array.from(t.kind.subarray(0, t.count));
}

// ---------------------------------------------------------------------------
// Which entities, in what order

Deno.test("the fill writes alias and brush rows in visedict order, then sprites", () =>
  withCvars([[r_drawentities, 1]], () => {
    const t = newInstanceTable(16);
    const s = ent(spriteModel(SPR_VP_PARALLEL));
    const a = ent(aliasModel());
    const b = ent(brushModel(3, 4));
    const a2 = ent(aliasModel());
    instancesFillEntities(t, frame([s, a, null, b, ent(null), a2]));
    assertEquals(kinds(t), [
      INSTANCE_ALIAS,
      INSTANCE_BRUSH,
      INSTANCE_ALIAS,
      INSTANCE_SPRITE,
    ]);
    assertEqual(instanceEntity(0), a, "row 0");
    assertEqual(instanceEntity(1), b, "row 1");
    assertEqual(instanceEntity(2), a2, "row 2");
    assertEqual(instanceEntity(3), s, "the sprite last");
  }));

Deno.test("a row of every kind holds the entity's alpha byte and frame", () =>
  withCvars([[r_drawentities, 1]], () => {
    const t = newInstanceTable(3);
    const list = [
      ent(aliasModel()),
      ent(brushModel(3, 4)),
      ent(spriteModel(SPR_VP_PARALLEL)),
    ];
    list.forEach((e, i) => {
      e.alpha = 253 + i;
      e.frame = i;
    });
    instancesFillEntities(t, frame(list));
    assertEquals([...t.alpha], [253, 254, 255]);
    assertEquals([...t.frame], [0, 1, 2]);
  }));

Deno.test("the fill skips viewmodel, exterior and invisible entities, and draws nothing without r_drawentities", () =>
  withCvars([[r_drawentities, 1]], () => {
    const t = newInstanceTable(16);
    const vm = ent(aliasModel());
    vm.eflags = EFLAGS_VIEWMODEL;
    const ext = ent(aliasModel());
    ext.eflags = EFLAGS_EXTERIORMODEL;
    const zero = ent(aliasModel());
    zero.alpha = ENTALPHA_ZERO;
    const zeroSprite = ent(spriteModel(SPR_VP_PARALLEL));
    zeroSprite.alpha = ENTALPHA_ZERO;
    const vmSprite = ent(spriteModel(SPR_VP_PARALLEL));
    vmSprite.eflags = EFLAGS_VIEWMODEL;
    const extSprite = ent(spriteModel(SPR_VP_PARALLEL));
    extSprite.eflags = EFLAGS_EXTERIORMODEL;
    const plain = ent(aliasModel());
    const f = frame([vm, ext, zero, zeroSprite, vmSprite, extSprite, plain]);
    instancesFillEntities(t, f);
    assertEqual(t.count, 2, "the plain entity and the viewmodel sprite");
    assertEqual(instanceEntity(0), plain, "plain");
    assertEqual(instanceEntity(1), vmSprite, "viewmodel sprite");

    r_drawentities.value = 0;
    instancesFillEntities(t, f);
    assertEqual(t.count, 0, "r_drawentities 0");
    r_drawentities.value = 1;
    instancesFillEntities(t, null);
    assertEqual(t.count, 0, "no frame");
  }));

Deno.test("an alias header with nothing to draw writes no row and keeps its lerp state", () =>
  withCvars([[r_drawentities, 1]], () => {
    const t = newInstanceTable(4);
    const hdr = aliasHeader();
    hdr.posedata = null;
    const e = ent(aliasModel(hdr));
    instancesFillEntities(t, frame([e, ent(aliasModel(null))]));
    assertEqual(t.count, 0, "no rows");
    assertEqual(e._lerphdr, null, "lerp not set up");
  }));

Deno.test("a full table drops the rest, without moving their lerp state", () =>
  withCvars([[r_drawentities, 1]], () => {
    const t = newInstanceTable(2);
    const es = [0, 1, 2].map(() => ent(aliasModel()));
    const s = ent(spriteModel(SPR_VP_PARALLEL));
    instancesFillEntities(t, frame([...es, s]));
    assertEqual(t.count, 2, "capacity");
    assertEqual(instanceEntity(1), es[1], "the first two");
    assertEqual(es[2]._lerphdr, null, "the third's lerp untouched");
    assertEqual(es[2].renderKey, 0, "and it has no key");
    assertEqual(
      instancesAddViewModels(t, frame([])),
      2,
      "viewmodels start at the count",
    );
    assertEqual(t.count, 2, "no room for the gun");
  }));

// ---------------------------------------------------------------------------
// The columns

Deno.test("an alias row holds the kind, mesh, transform, scale and poses", () =>
  withCvars([[r_drawentities, 1], [r_lerpmodels, 0], [r_shadows, 0]], () => {
    const t = newInstanceTable(4);
    const e = ent(aliasModel(aliasHeader(4, 11)), [1, 2, 3]);
    e.angles.set([10, 20, 30]);
    e.frame = 2;
    e.scale = 32; // ENTSCALE_DEFAULT 16: twice the size
    e._entityIndex = 5;
    instancesFillEntities(t, frame([e]));
    assertEqual(t.kind[0], INSTANCE_ALIAS, "kind");
    assertEqual(t.flags[0], 0, "flags");
    assertEqual(t.mesh[0], 11, "mesh handle");
    assertEqual(t.label[0], 5, "label");
    assertEquals(Array.from(t.origin.subarray(0, 3)), [1, 2, 3]);
    assertEquals(Array.from(t.angles.subarray(0, 3)), [10, 20, 30]);
    assertEqual(t.scale[0], 2, "scale");
    assertEqual(t.pose1[0], 2, "pose1");
    assertEqual(t.pose2[0], 2, "pose2");
    assertEqual(t.blend[0], 1, "blend");

    const md5 = aliasHeader();
    md5.posedata = null;
    md5.md5 = {} as any;
    instancesFillEntities(t, frame([ent(aliasModel(md5))]));
    assertEqual(t.kind[0], INSTANCE_SKELETAL, "a skeletal header");
  }));

Deno.test("an alias row's skin is its colormap's player skin handle, -1 for the model's", () =>
  withCvars([[r_drawentities, 1], [r_shadows, 0]], () => {
    let next = 500;
    const made: number[] = [];
    playerSkinsBind({
      createTexture: () => (made.push(next), next++),
      replaceTexture: () => {},
    } as any);
    try {
      const hdr = aliasHeader();
      hdr.numskins = 1;
      hdr.skinwidth = 1;
      hdr.skinheight = 1;
      hdr.texels = [new Uint8Array(1)];
      const plain = ent(aliasModel(hdr));
      const player = ent(aliasModel(hdr));
      player.colormap = 2;
      const t = newInstanceTable(4);
      instancesFillEntities(t, frame([plain, player], { maxclients: 2 }));
      assertEqual(t.skin[0], -1, "no colormap: the model's skin");
      assertEquals(made.length, 1);
      assertEqual(t.skin[1], made[0], "player 2's skin");
    } finally {
      playerSkinsBind(null);
    }
  }));

Deno.test("an alias row's model skin cycles its group with the time, with its first frame beside it", () =>
  withCvars([[r_drawentities, 1], [r_shadows, 0]], () => {
    const hdr = aliasHeader();
    hdr.glTextureNum = [[20, 21, 22, 23], [30, 31, -1, 33]];
    const list = [0, 1, 7].map((skinnum) => {
      const e = ent(aliasModel(hdr));
      e.skinnum = skinnum;
      return e;
    });
    const t = newInstanceTable(4);
    const skins = (time: number) => {
      instancesFillEntities(t, frame(list, { time }));
      return [...t.modelSkin.subarray(0, 3)];
    };
    assertEquals(skins(10.05), [20, 30, 20], "skin 7 isn't there: skin 0");
    assertEquals(skins(10.15), [21, 31, 21]);
    assertEquals(skins(10.25), [22, -1, 22], "a frame with no texture");
    assertEquals(skins(10.35), [23, 33, 23]);
    assertEquals([...t.modelSkinFirst.subarray(0, 3)], [20, 30, 20]);

    // rows 0 and 1 written again, for a header with no skins and a brush
    const brush = ent(brushModel(0, 1));
    instancesFillEntities(t, frame([ent(aliasModel()), brush]));
    assertEquals([...t.modelSkin.subarray(0, 2)], [-1, -1], "none");
    assertEquals([...t.modelSkinFirst.subarray(0, 2)], [-1, -1], "none");
  }));

Deno.test("an alias row holds a CSQC program's skin image and pose, until the row is written again", () =>
  withCvars([[r_drawentities, 1], [r_shadows, 0]], () => {
    const t = newInstanceTable(4);
    const posed = ent(aliasModel());
    const bones = new Float32Array(12);
    posed.customSkin = { image: "skins/a.tga" } as any;
    posed.skelBones = bones;
    instancesFillEntities(t, frame([posed, ent(aliasModel())]));
    assertEquals(t.skinImage.slice(0, 2), ["skins/a.tga", ""]);
    assertEquals(t.bones[0] === bones, true, "the pose itself, not a copy");
    assertEquals(t.bones[1], null, "no pose");

    instancesFillEntities(t, frame([ent(brushModel(0, 1))]));
    assertEquals([t.skinImage[0], t.bones[0]], ["", null], "a brush's row");

    // a row past the next fill's count keeps its pose until the new map
    instancesFillEntities(t, frame([posed]));
    instancesFillEntities(t, frame([]));
    instancesNewMap(t);
    assertEquals(t.bones[0], null, "let go");
  }));

Deno.test("an alias row has the entity's own height beside the slid origin", () =>
  withCvars([[r_drawentities, 1], [r_lerpmove, 1], [r_shadows, 0]], () => {
    const t = newInstanceTable(2);
    const e = ent(aliasModel(), [0, 0, 0]);
    e.lerpflags |= LERP_MOVESTEP;
    instancesFillEntities(t, frame([e]));
    e.origin[2] = 10;
    instancesFillEntities(t, frame([e])); // the step starts
    instancesFillEntities(t, frame([e], { time: 10.05 }));
    assertEqual(t.origin[2] < 10, true, "sliding up");
    assertEqual(t.originZ[0], 10, "the step's end");
    instancesFillEntities(t, frame([ent(brushModel(0, 1), [0, 0, 9])]));
    assertEqual(t.originZ[0], 0, "an alias row's only");
  }));

Deno.test("the eyes' rows have the double size flag", () =>
  withCvars([[r_drawentities, 1]], () => {
    const t = newInstanceTable(2);
    const eyes = ent(aliasModel());
    eyes.model!.doublesize = true;
    instancesFillEntities(t, frame([eyes, ent(aliasModel())]));
    assertEquals([...t.flags], [INSTANCE_DOUBLESIZE, 0]);
  }));

Deno.test("r_lerpmodels blends from the last pose; 0 writes blend 1", () =>
  withCvars([[r_drawentities, 1], [r_lerpmodels, 1]], () => {
    const t = newInstanceTable(4);
    const e = ent(aliasModel());
    instancesFillEntities(t, frame([e], { time: 10 }));
    e.frame = 1;
    instancesFillEntities(t, frame([e], { time: 10.05 }));
    assertEqual(t.pose1[0], 0, "from pose 0");
    assertEqual(t.pose2[0], 1, "to pose 1");
    assertNear(t.blend[0], 0, 1e-9, "the lerp starts");
    instancesFillEntities(t, frame([e], { time: 10.1 }));
    assertNear(t.blend[0], 0.5, 1e-9, "half way after 0.05 s");

    // a CSQC entity's explicit frames keep the program's blend
    e.lerpflags = 1 << 5; // LERP_EXPLICIT
    e.lerpfrac = 0.25;
    instancesFillEntities(t, frame([e], { time: 10.1 }));
    assertEqual(t.blend[0], 0.25, "explicit blend");
    r_lerpmodels.value = 0;
    instancesFillEntities(t, frame([e], { time: 10.1 }));
    assertEqual(t.pose1[0], 1, "the program's frame");
    assertEqual(t.pose2[0], 0, "its second frame");
    assertEqual(t.blend[0], 0.25, "r_lerpmodels 0 leaves the program's blend");

    e.lerpflags = 0;
    e.frame = 0;
    instancesFillEntities(t, frame([e], { time: 10.11 }));
    assertEqual(t.pose1[0], 0, "r_lerpmodels 0: one pose");
    assertEqual(t.blend[0], 1, "r_lerpmodels 0: drawn whole");
  }));

Deno.test("r_lerpmove slides a monster's origin, but never the gun's", () =>
  withCvars(
    [[r_drawentities, 1], [r_lerpmove, 1], [r_drawviewmodel, 1]],
    () => {
      const t = newInstanceTable(4);
      const e = ent(aliasModel(), [0, 0, 0]);
      e.lerpflags |= LERP_MOVESTEP;
      instancesFillEntities(t, frame([e], { time: 10 }));
      e.origin.set([10, 0, 0]);
      instancesFillEntities(t, frame([e], { time: 10 }));
      instancesFillEntities(t, frame([e], { time: 10.05 }));
      assertNear(t.origin[0], 5, 1e-5, "half way");

      const gun = ent(aliasModel(), [0, 0, 0]);
      gun.lerpflags |= LERP_MOVESTEP;
      const f = frame([], { viewent: gun, time: 10 });
      instancesFillEntities(t, f);
      instancesAddViewModels(t, f);
      gun.origin.set([10, 0, 0]);
      instancesFillEntities(t, { ...f, time: 10.05 });
      instancesAddViewModels(t, { ...f, time: 10.05 });
      assertEqual(t.origin[0], 10, "the gun doesn't slide");
    },
  ));

Deno.test("an MF_HOLEY model's rows have the holey flag", () =>
  withCvars([[r_drawentities, 1]], () => {
    const t = newInstanceTable(2);
    const holey = ent(aliasModel());
    holey.model!.flags |= MF_HOLEY;
    instancesFillEntities(t, frame([holey, ent(aliasModel())]));
    assertEquals([...t.flags], [INSTANCE_HOLEY, 0]);
  }));

Deno.test("the shadow flag follows r_shadows and MOD_NOSHADOW, and the gun casts none", () =>
  withCvars([[r_drawentities, 1], [r_shadows, 1], [r_drawviewmodel, 1]], () => {
    const t = newInstanceTable(4);
    const lit = ent(aliasModel());
    const noshadow = aliasModel();
    const none = ent(noshadow);
    // the flag the noshadow list gives (modSetExtraFlags)
    noshadow.flags |= MOD_NOSHADOW;
    const gun = ent(aliasModel());
    const f = frame([lit, none], { viewent: gun });
    instancesFillEntities(t, f);
    instancesAddViewModels(t, f);
    assertEqual(t.flags[0], INSTANCE_SHADOW, "a shadow");
    assertEqual(t.flags[1], 0, "MOD_NOSHADOW");
    assertEqual(t.flags[2], INSTANCE_VIEWMODEL | INSTANCE_GUN, "the gun");
    r_shadows.value = 0;
    instancesFillEntities(t, f);
    assertEqual(t.flags[0], 0, "r_shadows 0");
  }));

Deno.test("a brush row holds the model's surfaces and the entity's transform", () =>
  withCvars([[r_drawentities, 1]], () => {
    const t = newInstanceTable(4);
    // the world's 3 rows, then the box file's
    const world = makeBrushModel({ surfaces: [{}, {}, {}], leafs: [null] });
    const water = { flags: SURF_DRAWTURB };
    const box = makeBrushModel({
      type: mod_brush,
      surfaces: new Array(106).fill(water),
      firstmodelsurface: 100,
      nummodelsurfaces: 6,
    });
    worldDescBuild(world, [box]);
    brushModelsLoad({
      resources: {} as SceneResources, // loads nothing more
      tables: { view: newViewRecord() } as unknown as SceneTables,
    });
    const b = ent(box, [4, 5, 6]);
    b.angles.set([0, 90, 0]);
    const late = brushModel(0, 1);
    instancesFillEntities(t, frame([b, ent(late, [0, 0, 0])]));
    assertEqual(t.kind[0], INSTANCE_BRUSH, "kind");
    assertEqual(t.firstSurface[0], 103, "the box's row 100");
    assertEqual(t.firstSurface[1], -1, "a file the descriptor lacks");
    assertEqual(t.surfaceCount[0], 6, "surface count");
    assertEquals(Array.from(t.origin.subarray(0, 3)), [4, 5, 6]);
    assertEquals(Array.from(t.angles.subarray(0, 3)), [0, 90, 0]);
    assertEqual(t.scale[0], 1, "scale");
  }));

Deno.test("a sprite row holds the frame's texture, edges and axes; an oriented one is a decal", () =>
  withView(
    [1, 0, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, 0],
    () =>
      withCvars([[r_drawentities, 1]], () => {
        const t = newInstanceTable(4);
        const s = ent(spriteModel(SPR_VP_PARALLEL, 9), [1, 2, 3]);
        const d = ent(spriteModel(SPR_ORIENTED, 4));
        instancesFillEntities(t, frame([s, d]));
        assertEqual(t.kind[0], INSTANCE_SPRITE, "kind");
        assertEqual(t.skin[0], 9, "the frame's texture handle");
        assertEquals(Array.from(t.extents.subarray(0, 4)), [-8, 8, 16, -16]);
        assertEquals(Array.from(t.right.subarray(0, 3)), [0, -1, 0]);
        assertEquals(Array.from(t.up.subarray(0, 3)), [0, 0, 1]);
        assertEquals(Array.from(t.origin.subarray(0, 3)), [1, 2, 3]);
        assertEqual(t.flags[0], 0, "not a decal");
        assertEqual(t.flags[1], INSTANCE_DECAL, "SPR_ORIENTED");
        assertEqual(t.skin[1], 4, "its texture");
      }),
  ));

Deno.test("a sprite its axes don't draw, or with no frames, writes no row", () =>
  withView(
    [0, 0, 1],
    [0, -1, 0],
    [-1, 0, 0],
    [0, 0, 0],
    () =>
      withCvars([[r_drawentities, 1]], () => {
        const t = newInstanceTable(4);
        // looking straight up: an upright sprite isn't drawn
        const upright = ent(spriteModel(SPR_VP_PARALLEL_UPRIGHT));
        const empty = spriteModel(SPR_VP_PARALLEL);
        (empty.cache.data as MSprite).frames = [];
        instancesFillEntities(t, frame([upright, ent(empty)]));
        assertEqual(t.count, 0, "no rows");
      }),
  ));

// ---------------------------------------------------------------------------
// The weapon and the mirror

Deno.test("viewmodel rows: RF_VIEWMODEL entities always, cl.viewent only with drawviewmodel", () =>
  withCvars([[r_drawentities, 1], [r_drawviewmodel, 1]], () => {
    const t = newInstanceTable(8);
    const csqc = ent(aliasModel());
    csqc.eflags = EFLAGS_VIEWMODEL;
    const csqcSprite = ent(spriteModel(SPR_VP_PARALLEL));
    csqcSprite.eflags = EFLAGS_VIEWMODEL;
    const csqcZero = ent(aliasModel());
    csqcZero.eflags = EFLAGS_VIEWMODEL;
    csqcZero.alpha = ENTALPHA_ZERO;
    const gun = ent(aliasModel());
    const f = frame([csqc, csqcZero], { viewent: gun });
    instancesFillEntities(t, f);
    assertEqual(t.count, 0, "not in the entity pass");
    assertEqual(instancesAddViewModels(t, f), 0, "first row");
    assertEqual(t.count, 2, "the program's and the gun");
    assertEqual(instanceEntity(0), csqc, "the program's first");
    assertEqual(t.flags[0], INSTANCE_VIEWMODEL, "a viewmodel, not the gun");
    assertEqual(instanceEntity(1), gun, "then the gun");
    assertEqual(t.flags[1], INSTANCE_VIEWMODEL | INSTANCE_GUN, "the gun");

    instancesFillEntities(t, f);
    instancesAddViewModels(t, { ...f, drawviewmodel: false });
    assertEqual(t.count, 1, "drawviewmodel false: the program's only");

    instancesFillEntities(t, f);
    instancesAddViewModels(t, frame([csqcSprite], { viewent: ent(null) }));
    assertEqual(t.count, 0, "a sprite or no model isn't a weapon");

    r_drawviewmodel.value = 0;
    instancesFillEntities(t, f);
    instancesAddViewModels(t, f);
    assertEqual(t.count, 0, "r_drawviewmodel 0");
    r_drawviewmodel.value = 1;
    r_drawentities.value = 0;
    instancesAddViewModels(t, f);
    assertEqual(t.count, 0, "r_drawentities 0");
  }));

Deno.test("the mirror's body is added unless the view already drew it", () =>
  withCvars([[r_drawentities, 1]], () => {
    const t = newInstanceTable(8);
    const player = ent(aliasModel());
    const entities = [new Entity(), player];
    const f = frame([], { viewentity: 1 });
    instancesFillEntities(t, f);
    assertEqual(instancesAddMirrorBody(t, f, entities), 0, "its row");
    assertEqual(t.flags[0], INSTANCE_MIRROR_ONLY, "mirror only");

    // the chase camera drew it
    const chase = frame([player], { viewentity: 1 });
    instancesFillEntities(t, chase);
    assertEqual(instancesAddMirrorBody(t, chase, entities), -1, "drawn");
    assertEqual(t.count, 1, "no second row");

    // in the scene but hidden, as VF_VIEWENTITY leaves the view entity
    player.eflags = EFLAGS_EXTERIORMODEL;
    instancesFillEntities(t, chase);
    assertEqual(t.count, 0, "not in the view");
    assertEqual(instancesAddMirrorBody(t, chase, entities), 0, "in the mirror");
    player.eflags = 0;

    instancesFillEntities(t, f);
    assertEqual(instancesAddMirrorBody(t, f, null), -1, "no entities");
    assertEqual(
      instancesAddMirrorBody(t, f, [new Entity(), ent(brushModel(0, 1))]),
      -1,
      "not an alias model",
    );
    r_drawentities.value = 0;
    assertEqual(instancesAddMirrorBody(t, f, entities), -1, "r_drawentities 0");
  }));

// A slot reloaded as an unsupported format keeps its old alias header:
// modClearAll clears cache.data only for sprites (sim/model/cache.ts). The
// type, not the header, says what is drawn.
Deno.test("a mod_ext_invalid model with a stale alias header draws no viewmodel or mirror row", () =>
  withCvars([[r_drawentities, 1], [r_drawviewmodel, 1]], () => {
    const t = newInstanceTable(8);
    const stale = aliasModel();
    stale.type = mod_ext_invalid;
    const vm = ent(stale);
    vm.eflags = EFLAGS_VIEWMODEL;
    const gun = ent(stale);
    const f = frame([vm], { viewent: gun });
    instancesFillEntities(t, f);
    instancesAddViewModels(t, f);
    assertEqual(t.count, 0, "no viewmodel rows");
    const body = ent(stale);
    assertEqual(
      instancesAddMirrorBody(t, frame([], { viewentity: 1 }), [
        new Entity(),
        body,
      ]),
      -1,
      "no mirror body",
    );
    assertEqual(t.count, 0, "no rows");
  }));

// ---------------------------------------------------------------------------
// Render keys

Deno.test("render keys are dense from 1, stable, and start again at a new map", () =>
  withCvars([[r_drawentities, 1]], () => {
    instancesNewMap(newInstanceTable(1));
    const t = newInstanceTable(8);
    const a = ent(aliasModel());
    const b = ent(brushModel(0, 1));
    const s = ent(spriteModel(SPR_VP_PARALLEL));
    instancesFillEntities(t, frame([s, a, b]));
    assertEquals(Array.from(t.key.subarray(0, 3)), [1, 2, 3]);
    assertEqual(a.renderKey, 1, "first drawn, first key");
    assertEqual(s.renderKey, 3, "the sprite, last row");
    instancesFillEntities(t, frame([b, s]));
    assertEquals(Array.from(t.key.subarray(0, 2)), [2, 3], "kept");
    assertEquals(instanceOwners(), [a, b, s], "owners in key order");

    // a static entity keeps its identity across maps, but not its key
    instancesNewMap(newInstanceTable(1));
    assertEqual(a.renderKey, 0, "zeroed");
    assertEqual(instanceOwners().length, 0, "no owners");
    assertEqual(instanceEntity(0), null, "the rows' entities let go");
    assertEqual(instanceEntity(1), null, "every row's");
    assertEqual(instanceKey(s), 1, "numbering starts again");
  }));

// ---------------------------------------------------------------------------
// Sprite axes

function assertVec(
  actual: ArrayLike<number>,
  expected: number[],
  message: string,
): void {
  for (let i = 0; i < 3; i++) {
    assertNear(actual[i], expected[i], 1e-5, message + "[" + i + "]");
  }
}

// Runs fn with the view looking along +x (forward), right = -y, up = +z,
// or with the given vectors, and restores the view afterwards.
function withView(
  forward: number[],
  right: number[],
  up: number[],
  origin: number[],
  fn: () => void,
): void {
  const saved = [vpn, vright, vup, rOrigin].map((v) => new Float32Array(v));
  vpn.set(forward);
  vright.set(right);
  vup.set(up);
  rOrigin.set(origin);
  try {
    fn();
  } finally {
    vpn.set(saved[0]);
    vright.set(saved[1]);
    vup.set(saved[2]);
    rOrigin.set(saved[3]);
  }
}

function entity(origin: number[], angles: number[]): any {
  return { origin: new Float32Array(origin), angles: new Float32Array(angles) };
}

const up = new Float32Array(3);

const right = new Float32Array(3);

Deno.test("SPR_VP_PARALLEL uses the view axes", () => {
  withView([0.6, 0, -0.8], [0, -1, 0], [0.8, 0, 0.6], [0, 0, 0], () => {
    assertEqual(
      spriteAxes(
        SPR_VP_PARALLEL,
        entity([0, 0, 0], [0, 0, 0]),
        up,
        right,
      ),
      true,
      "drawn",
    );
    assertVec(up, [0.8, 0, 0.6], "up");
    assertVec(right, [0, -1, 0], "right");
  });
});

Deno.test("SPR_VP_PARALLEL_UPRIGHT keeps up vertical and right in the view plane", () => {
  // looking along +x and down 36.87 degrees
  withView([0.8, 0, -0.6], [0, -1, 0], [0.6, 0, 0.8], [0, 0, 0], () => {
    assertEqual(
      spriteAxes(
        SPR_VP_PARALLEL_UPRIGHT,
        entity([0, 0, 0], [0, 0, 0]),
        up,
        right,
      ),
      true,
      "drawn",
    );
    assertVec(up, [0, 0, 1], "up");
    assertVec(right, [0, -1, 0], "right");
  });

  // within 1 degree of straight down: not drawn, as in WinQuake r_sprite.c
  withView([0, 0, -1], [0, -1, 0], [1, 0, 0], [0, 0, 0], () => {
    assertEqual(
      spriteAxes(
        SPR_VP_PARALLEL_UPRIGHT,
        entity([0, 0, 0], [0, 0, 0]),
        up,
        right,
      ),
      false,
      "skipped looking down",
    );
  });
});

Deno.test("SPR_FACING_UPRIGHT faces the viewer, whatever the view direction", () => {
  // sprite at +y of the viewer; the view direction doesn't matter
  withView([1, 0, 0], [0, -1, 0], [0, 0, 1], [0, 0, 0], () => {
    assertEqual(
      spriteAxes(
        SPR_FACING_UPRIGHT,
        entity([0, 100, 50], [0, 0, 0]),
        up,
        right,
      ),
      true,
      "drawn",
    );
    assertVec(up, [0, 0, 1], "up");
    // perpendicular to the viewer->sprite line, horizontal
    assertVec(right, [1, 0, 0], "right");

    // directly above the viewer: not drawn
    assertEqual(
      spriteAxes(
        SPR_FACING_UPRIGHT,
        entity([0, 0, 100], [0, 0, 0]),
        up,
        right,
      ),
      false,
      "skipped overhead",
    );
  });
});

Deno.test("SPR_ORIENTED takes its axes from the entity angles", () => {
  withView([1, 0, 0], [0, -1, 0], [0, 0, 1], [0, 0, 0], () => {
    // yaw 90: forward +y, right +x
    assertEqual(
      spriteAxes(
        SPR_ORIENTED,
        entity([0, 0, 0], [0, 90, 0]),
        up,
        right,
      ),
      true,
      "drawn",
    );
    assertVec(up, [0, 0, 1], "up");
    assertVec(right, [1, 0, 0], "right");
  });
});

Deno.test("SPR_VP_PARALLEL_ORIENTED rotates the view axes by the roll", () => {
  withView([1, 0, 0], [0, -1, 0], [0, 0, 1], [0, 0, 0], () => {
    assertEqual(
      spriteAxes(
        SPR_VP_PARALLEL_ORIENTED,
        entity([0, 0, 0], [0, 0, 90]),
        up,
        right,
      ),
      true,
      "drawn",
    );
    // right = vright * cos + vup * sin, up = -vright * sin + vup * cos
    assertVec(right, [0, 0, 1], "right");
    assertVec(up, [0, 1, 0], "up");
  });
});

Deno.test("an unknown sprite type is not drawn", () => {
  assertEqual(
    spriteAxes(99, entity([0, 0, 0], [0, 0, 0]), up, right),
    false,
    "unknown type",
  );
});
