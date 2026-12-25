// scene_passes.ts: rInit, the view model's chase cvar, the instance rows'
// draws, dlight coronas, sprite materials and the world scene's matrices.

import {
  assertEqual,
  assertExists,
  assertInstanceOf,
  assertNear,
} from "../support/assert.ts";
import {
  fakeRenderer,
  makeEntity,
  makeModel,
} from "../support/render_fakes.ts";
import * as THREE from "three";
import type { D2DTexture } from "../../src/platform/ports/draw2d_port.ts";
import type { AliasMeshDesc } from "../../src/platform/ports/scene_port.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const gl_rmain = await import("../../src/render/scene_passes.ts");
const glquake = await import("../../src/render/definitions.ts");
const { gl_flashblend, r_drawentities, r_drawviewmodel, r_shadows } =
  await import("../../src/render/frontend/refdef.ts");
const chase = await import("../../src/client/view/chase.ts");
const cvar = await import("../../src/console/cvar.ts");
const { cl, clDlights } = await import("../../src/client/session.ts");
const view = await import("../../src/client/view/view.ts");
const { rRenderDlights } = await import("../../src/render/dynamic_light.ts");
const { TR_BindClient, TR_RenderDlights, clFrame } = await import(
  "../support/render_bind.ts"
);
const { threeTables } = await import("../../src/render/scene_tables.ts");
const { gameClientState } = await import(
  "../../src/host/game_client.ts"
);
const { createQuakeClient } = await import("../../src/games/quake/client.ts");
TR_BindClient();
const { rState } = await import("../../src/render/render_state.ts");
const { frontState } = await import("../../src/render/frontend/state.ts");
const { threeScene } = await import("../../src/render/three_scene.ts");
const { instancesAddViewModels, instancesNewMap, instancesWriteAlias } =
  await import("../../src/render/frontend/instances.ts");
const { threeResources } = await import("../../src/render/model_upload.ts");
const { INSTANCE_BRUSH, INSTANCE_HOLEY } = await import(
  "../../src/platform/ports/scene_port.ts"
);
const { rTextureAdd } = await import("../../src/render/texture_handles.ts");
const { drawCache } = await import("../../src/render/draw_cache.ts");
const { AliasHdr } = await import("../../src/sim/model/types_alias.ts");
const { Entity } = await import("../../src/sim/entity_types.ts");
const { conSetPrintFunctions } = await import("../../src/console/print.ts");
const { glCreateAliasMaterial } = await import(
  "../../src/render/materials/alias.ts"
);

/** A mesh as an instance's draw cache holds it */
const aliasMeshOf = (geometry = new THREE.BufferGeometry()) =>
  new THREE.Mesh(geometry, glCreateAliasMaterial());

Deno.test("viewmodel uses the registered chase camera cvar", () => {
  let registered = cvar.cvarFindVar("chase_active");
  if (registered === null) {
    cvar.cvarRegisterVariable(chase.chase_active);
    registered = cvar.cvarFindVar("chase_active");
  }
  assertEqual(registered, chase.chase_active, "registered chase cvar binding");

  const oldChaseString = chase.chase_active.string;
  const oldDrawViewmodel = r_drawviewmodel.value;
  const oldDrawEntities = r_drawentities.value;
  const oldFrameViewmodel = clFrame.drawviewmodel;
  const oldItems = cl.items;
  const oldHealth = cl.stats[0];
  const oldViewent = cl.viewent;
  const oldClient = gameClientState.client;
  const { instances } = threeScene.tables;
  let modelReads = 0;

  try {
    r_drawviewmodel.value = 1;
    r_drawentities.value = 1;
    cl.items = 0;
    cl.stats[0] = 100;
    cl.viewent = makeEntity();
    Object.defineProperty(cl.viewent, "model", {
      get() {
        modelReads++;
        return null;
      },
    });

    // the client decides (vRenderView fills the frame from vDrawViewModel)
    cvar.cvarSet("chase_active", "1");
    assertEqual(view.vDrawViewModel(), false, "chase view");
    clFrame.drawviewmodel = view.vDrawViewModel();
    instancesAddViewModels(instances, clFrame);
    assertEqual(modelReads, 0, "chase viewmodel suppression");

    cvar.cvarSet("chase_active", "0");
    assertEqual(view.vDrawViewModel(), true, "first person");
    clFrame.drawviewmodel = view.vDrawViewModel();
    instancesAddViewModels(instances, clFrame);
    assertEqual(modelReads, 1, "first-person viewmodel lookup");

    cl.items = 524288; // IT_INVISIBILITY
    // the item check is the game's (GameClient.hidesViewModel)
    gameClientState.client = null;
    assertEqual(view.vDrawViewModel(), true, "no game client: items ignored");
    gameClientState.client = createQuakeClient({});
    assertEqual(view.vDrawViewModel(), false, "invisible");
    cl.items = 0;
    cl.stats[0] = 0;
    assertEqual(view.vDrawViewModel(), false, "dead");
  } finally {
    cvar.cvarSet("chase_active", oldChaseString);
    r_drawviewmodel.value = oldDrawViewmodel;
    r_drawentities.value = oldDrawEntities;
    clFrame.drawviewmodel = oldFrameViewmodel;
    cl.items = oldItems;
    cl.stats[0] = oldHealth;
    cl.viewent = oldViewent;
    gameClientState.client = oldClient;
  }
});

Deno.test("R_DrawEntitiesOnList leaves the weapon's and the mirror body's rows to their own passes", async () => {
  const port = await import("../../src/platform/ports/scene_port.ts");
  const { drawCaches } = await import("../../src/render/draw_cache.ts");
  const t = threeScene.tables.instances;
  const oldCount = t.count;
  try {
    t.count = 2;
    t.kind.fill(port.INSTANCE_ALIAS, 0, 2);
    t.flags.set([port.INSTANCE_VIEWMODEL, port.INSTANCE_MIRROR_ONLY]);
    t.key.set([9001, 9002]);
    gl_rmain.rDrawEntitiesOnList();
    assertEqual(drawCaches()[9001] ?? null, null, "the weapon");
    assertEqual(drawCaches()[9002] ?? null, null, "the mirror's body");
  } finally {
    t.flags.fill(0, 0, 2);
    t.count = oldCount;
  }
});

// The front-end lit the row (frontend/alias_light.ts); the client has no map
// here to light the entity from.
Deno.test("R_DrawAliasModel takes the light, and the shadow's floor and slant, from the row", () => {
  const t = threeScene.tables.instances;
  const oldScene = rState.scene;
  const oldCount = t.count;
  const oldShadows = r_shadows.value;
  const hdr = Object.assign(new AliasHdr(), {
    numframes: 1,
    numposes: 1,
    scale: new Float32Array([1, 1, 1]),
    scaleOrigin: new Float32Array(3),
    posedata: [new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 10, 0])],
    frames: [{ firstpose: 0, numposes: 1 }],
    glTextureNum: [],
  });
  const desc: AliasMeshDesc = {
    kind: "mdl",
    numVerts: 3,
    numPoses: 1,
    indices: new Uint32Array([0, 1, 2]),
    uv: new Float32Array(6),
    poses: hdr.posedata,
    scale: hdr.scale,
    scaleOrigin: hdr.scaleOrigin,
    cullCenter: new Float64Array(3),
    cullRadius: 100,
  };
  const otherMesh = threeResources.createAliasMesh(desc);
  hdr.mesh = threeResources.createAliasMesh(desc);
  const e = new Entity();
  e.model = makeModel({
    name: "progs/row.mdl",
    type: 2,
    flags: 0,
    cache: { data: hdr },
  });
  e.origin.set([0, 0, 50]);
  try {
    rState.scene = new THREE.Scene();
    r_shadows.value = 1;
    t.count = 0;
    // another's row first: each is drawn from its own
    const other = new Entity();
    other.model = e.model;
    other.alpha = 128;
    t.mesh[instancesWriteAlias(t, other, hdr, 1, false, 0)] = otherMesh;
    const row = instancesWriteAlias(t, e, hdr, 1, false, 0);
    const at = row * 3;
    t.shadedots[row] = 3;
    t.shade.set([0.75, 0.5, 0.25], at);
    t.shadeVector.set([0.5, 0.25, 0.125], at);
    t.shadowSpot.set([0, 0, 30], at);
    gl_rmain.rDrawEntitiesOnList();
    const { aliasMesh, aliasShadowPosArray } = drawCache(t.key[row]);
    const faded = drawCache(t.key[row - 1]).aliasMesh;
    assertExists(faded, "the other's mesh");
    assertExists(aliasMesh, "the row's mesh");
    assertExists(aliasShadowPosArray, "the row's shadow");
    assertEqual(faded.material.transparent, true, "the other's alpha byte");
    assertEqual(aliasMesh.material.transparent, false, "opaque");
    assertEqual(
      faded.geometry.attributes.position !==
        aliasMesh.geometry.attributes.position,
      true,
      "each its own mesh",
    );
    const { hasLighting, shadeColor, shadeVector } = aliasMesh.material;
    assertEqual(hasLighting, true, "lit");
    assertEqual(shadeColor.toArray().join(), "0.75,0.5,0.25", "shade");
    assertEqual(shadeVector.toArray().join(), "0.5,0.25,0.125", "vector");
    // 20 above the floor: the third vertex, 10 up, slants by 30
    assertEqual(
      [...aliasShadowPosArray.subarray(6)].join(),
      [-30 * 0.5, 1 - 30 * 0.25, -19].join(),
      "the shadow",
    );

    t.shadedots[row] = -1;
    gl_rmain.rDrawEntitiesOnList();
    assertEqual(aliasMesh.material.hasLighting, false, "unlit");
    assertEqual(aliasMesh.material.alphaTest, 0, "an opaque skin");

    t.flags[row] |= INSTANCE_HOLEY;
    t.modelSkin[row] = rTextureAdd(new THREE.Texture());
    gl_rmain.rDrawEntitiesOnList();
    assertEqual(aliasMesh.material.alphaTest, 0.666, "the row's holey flag");
  } finally {
    r_shadows.value = oldShadows;
    rState.scene = oldScene;
    t.count = oldCount;
    instancesNewMap(t);
  }
});

Deno.test("the entity pass draws each brush row with its own pose and alpha", () => {
  const t = threeScene.tables.instances;
  const oldScene = rState.scene;
  const oldCount = t.count;
  try {
    rState.scene = new THREE.Scene();
    t.count = 2;
    t.kind.fill(INSTANCE_BRUSH, 0, 2);
    t.flags.fill(0, 0, 2);
    t.key.set([901, 902]);
    t.firstSurface.fill(-1, 0, 2);
    t.scale.fill(1, 0, 2);
    t.alpha.set([0, 128]);
    t.origin.set([1, 2, 3, 4, 5, 6]);
    gl_rmain.rDrawEntitiesOnList();
    const [a, b] = [drawCache(901), drawCache(902)];
    assertEqual(a.brushGroup?.position.x, 1, "row 0");
    assertEqual(b.brushGroup?.position.x, 4, "row 1");
    assertEqual(a.entalphaApplied, false, "opaque");
    assertEqual(b.entalphaApplied, true, "blended");
  } finally {
    rState.scene = oldScene;
    t.count = oldCount;
    instancesNewMap(t);
  }
});

Deno.test("the gun the mirror hides is the row with the gun flag", async () => {
  const port = await import("../../src/platform/ports/scene_port.ts");
  const t = threeScene.tables.instances;
  const oldCount = t.count;
  const [weapon, gun, gun2] = [aliasMeshOf(), aliasMeshOf(), aliasMeshOf()];
  try {
    t.flags.set([0, port.INSTANCE_VIEWMODEL, port.INSTANCE_VIEWMODEL]);
    t.flags[2] |= port.INSTANCE_GUN;
    t.key.set([9011, 9012, 9013, 9014]);
    t.flags[3] = port.INSTANCE_VIEWMODEL | port.INSTANCE_GUN; // its second mesh
    drawCache(9014).aliasMesh = gun2;
    drawCache(9012).aliasMesh = weapon;
    drawCache(9013).aliasMesh = gun;
    t.count = 3;
    const out: Parameters<typeof gl_rmain.rGunMeshes>[1] = [];
    assertEqual(
      gl_rmain.rGunMeshes(t, out)[0] === gun,
      true,
      "not a CSQC weapon",
    );
    assertEqual(out.length, 1, "one mesh");
    t.count = 4;
    gl_rmain.rGunMeshes(t, out);
    assertEqual(out.length === 2 && out[1] === gun2, true, "every mesh of it");
    t.count = 2;
    assertEqual(gl_rmain.rGunMeshes(t, out).length, 0, "a view without it");
  } finally {
    drawCache(9012).aliasMesh = drawCache(9013).aliasMesh = null;
    drawCache(9014).aliasMesh = null;
    t.flags.fill(0, 0, 4);
    t.count = oldCount;
  }
});

Deno.test("the view pass shows the world by the record, and leaves r_speeds out under r_pos", async () => {
  const { r_pos } = await import("../../src/render/shared/cvars.ts");
  const { rEnsureWorldGroup } = await import(
    "../../src/render/surface_state.ts"
  );
  const { conSetPrintFunctions } = await import("../../src/console/print.ts");
  const view = threeScene.tables.view;
  const t = threeScene.tables.instances;
  const oldCount = t.count;
  const old = [glquake.r_speeds.value, r_pos.value];
  const printed: string[] = [];
  try {
    TR_BindClient();
    t.count = 0;
    for (const show of [false, true]) {
      view.showWorld = show;
      gl_rmain.rDrawPass("view");
      assertEqual(rEnsureWorldGroup().visible, show, "showWorld " + show);
    }
    conSetPrintFunctions((line) => printed.push(line), null);
    glquake.r_speeds.value = 1;
    gl_rmain.rDrawPass("view");
    assertEqual(printed.length, 1, "r_speeds' line");
    r_pos.value = 1;
    gl_rmain.rDrawPass("view");
    assertEqual(printed.length, 1, "none with r_pos");
  } finally {
    conSetPrintFunctions(null, null);
    [glquake.r_speeds.value, r_pos.value] = old;
    view.showWorld = true;
    t.count = oldCount;
  }
});

Deno.test("r_speeds counts the skyroom's polygons with the view's, and a refused view is no pass", async () => {
  const { conSetPrintFunctions } = await import("../../src/console/print.ts");
  const view = threeScene.tables.view;
  const t = threeScene.tables.instances;
  const oldCount = t.count;
  const oldSpeeds = glquake.r_speeds.value;
  const printed: string[] = [];
  const passes = rState.viewPasses;
  const drawn = () => rState.viewPasses - passes;
  try {
    TR_BindClient();
    t.count = 0;
    conSetPrintFunctions((line) => printed.push(line), null);
    glquake.r_speeds.value = 1;

    rState.cAliasPolys = 5;
    view.refused = true;
    gl_rmain.rDrawPass("view");
    assertEqual([drawn(), printed.length].join(), "0,0", "refused");
    view.refused = false;

    gl_rmain.rDrawPass("skyroom");
    assertEqual(drawn(), 1, "the skyroom's pass");
    assertEqual(rState.cAliasPolys, 0, "from none at the view's first pass");
    rState.cAliasPolys = 3; // what the skyroom drew
    view.brushPolys = 41;
    view.skyMask = true;
    gl_rmain.rDrawPass("view");
    assertEqual(drawn(), 2, "and the view's");
    assertEqual(
      printed.join("").replace(/^\d+/, "n"),
      "n ms  41 wpoly 3 epoly",
      "the line",
    );
  } finally {
    conSetPrintFunctions(null, null);
    glquake.r_speeds.value = oldSpeeds;
    view.refused = false;
    view.skyMask = false;
    view.brushPolys = 0;
    rState.cAliasPolys = 0;
    t.count = oldCount;
  }
});

// Dynamic light rendering under gl_flashblend 1 uses lightweight additive
// corona Sprites capped by gl_dlightcap, with zero PointLights and zero
// shader-bucket padding.
Deno.test("R_RenderDlights uses additive coronas with zero PointLights and no filler buckets", () => {
  const oldFlashblend = gl_flashblend.value;
  const oldTime = cl.time;
  const oldLights = clDlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    minlight: light.minlight,
    origin: new Float32Array(light.origin),
  }));
  const scene = new THREE.Scene();

  function render(active: number) {
    for (let i = 0; i < clDlights.length; i++) {
      const light = clDlights[i];
      light.die = i < active ? 11 : 0;
      light.radius = i < active ? 200 : 0;
      light.minlight = 0;
      light.origin.set([1000, 1000, 1000]);
    }

    TR_RenderDlights(scene);

    let sprites = 0;
    let pointLights = 0;
    for (const child of scene.children) {
      if (child instanceof THREE.Sprite) sprites++;
      if (child instanceof THREE.PointLight) pointLights++;
    }

    return { total: scene.children.length, sprites, pointLights };
  }

  try {
    gl_flashblend.value = 1;
    cl.time = 10;

    for (const active of [0, 1, 3, 5, 20, 64, 2, 0]) {
      const result = render(active);
      assertEqual(result.pointLights, 0, "zero PointLights for " + active);
      assertEqual(result.sprites, active, "exact corona count for " + active);
      assertEqual(result.total, active, "no filler lights for " + active);
    }

    // A light that has died is not counted
    render(2);
    clDlights[1].die = 9;
    TR_RenderDlights(scene);
    assertEqual(scene.children.length, 1, "dead corona detached");
    assertEqual(threeScene.tables.coronas.count, 1, "dead light not counted");

    // gl_flashblend 0 draws no coronas
    gl_flashblend.value = 0;
    TR_RenderDlights(scene);
    assertEqual(threeScene.tables.coronas.count, 0, "none without flashblend");
    assertEqual(scene.children.length, 0, "coronas removed without flashblend");

    gl_flashblend.value = 1;
    TR_RenderDlights(scene);
    assertEqual(scene.children.length, 1, "corona back with flashblend 1");

    // the table's place, size and display colour
    const { coronas } = threeScene.tables;
    coronas.origin.set([1, 2, 3]);
    coronas.radius[0] = 35;
    coronas.color.set([1, 0.5, 0.2]);
    rRenderDlights(coronas, scene);
    const [corona] = scene.children;
    assertInstanceOf(corona, THREE.Sprite);
    assertEqual(corona.position.toArray().join(), "1,2,3", "place");
    assertEqual(corona.scale.x, 70, "its diameter");
    assertEqual(
      corona.material.userData.uTint.value.getHexString(),
      "ff8033",
      "colour",
    );
  } finally {
    gl_flashblend.value = 1;
    cl.time = 10;
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }

    TR_RenderDlights(scene);

    gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    clDlights.forEach((light, i) => {
      light.die = oldLights[i].die;
      light.radius = oldLights[i].radius;
      light.minlight = oldLights[i].minlight;
      light.origin.set(oldLights[i].origin);
    });
  }
});

Deno.test("oriented sprites get their own material with a decal polygon offset", () => {
  const texture = new THREE.Texture();
  const normal = gl_rmain.rSpriteMaterial(texture, false);
  const decal = gl_rmain.rSpriteMaterial(texture, true);
  assertEqual(normal === decal, false, "separate materials");
  assertEqual(
    gl_rmain.rSpriteMaterial(texture, true),
    decal,
    "decal material cached",
  );
  assertEqual(decal.polygonOffset, true, "decal polygon offset");
  assertEqual(decal.polygonOffsetFactor, -1, "decal offset factor");
  assertEqual(decal.polygonOffsetUnits, -1, "decal offset units");
  assertEqual(
    normal.polygonOffset === true,
    false,
    "no offset on normal sprites",
  );
});

Deno.test("an EF_ADDITIVE sprite gets its own additive material", () => {
  const texture = new THREE.Texture();
  const normal = gl_rmain.rSpriteMaterial(texture, false);
  const additive = gl_rmain.rSpriteMaterial(texture, false, true);
  const additiveDecal = gl_rmain.rSpriteMaterial(texture, true, true);
  assertEqual(additive === normal, false, "separate from the normal one");
  assertEqual(additive.blending, THREE.CustomBlending, "additive blending");
  assertEqual(additive.blendDst, THREE.OneFactor, "adds to the framebuffer");
  assertEqual(additive.depthWrite, false, "no depth write");
  assertEqual(normal.blending === THREE.CustomBlending, false, "normal stays");
  assertEqual(
    gl_rmain.rSpriteMaterial(texture, false, true),
    additive,
    "cached",
  );
  assertEqual(additiveDecal.polygonOffset, true, "a decal keeps its offset");
  assertEqual(additiveDecal === additive, false, "decal apart");
});

// rInit's console prints are whole lines, so neither runs into the next one.

Deno.test("R_Init prints whole lines", () => {
  const printed: string[] = [];
  conSetPrintFunctions((fmt) => printed.push(String(fmt)), () => {});
  try {
    gl_rmain.rInit();
  } finally {
    conSetPrintFunctions(null, null);
  }

  // the ones only the backend reads, some of them its other modules'
  for (
    const name of ["r_speeds", "gl_clear", "gl_farclip", "gl_cull", "r_gputime"]
  ) {
    assertEqual(cvar.cvarFindVar(name) !== null, true, name);
  }

  const lines = printed.filter((text) => text.startsWith("R_Init"));
  if (lines.length === 0) throw new Error("R_Init printed nothing");
  const broken = lines.filter((text) => !text.endsWith("\n"));
  if (broken.length !== 0) {
    throw new Error("unterminated: " + JSON.stringify(broken));
  }
});

// What a later view and gl_clear keep of what the headset's target holds
Deno.test("gl_clear defaults to 1, and WebXR's views clear colour once a frame", async () => {
  assertEqual(glquake.gl_clear.value, 1, "QuakeSpasm and Ironwail default");

  const { vidState } = await import("../../src/platform/vid_state.ts");
  const { rPostprocessBeginView } = await import(
    "../../src/render/post_process.ts"
  );
  const calls: [color?: boolean, depth?: boolean][] = [];
  const fake = fakeRenderer({
    setClearColor: () => {},
    clear: (color?: boolean, depth?: boolean) => {
      calls.push([color, depth]);
    },
  });
  const view = threeTables.view;
  const oldRenderer = vidState.renderer;
  const oldClear = glquake.gl_clear.value;
  try {
    vidState.renderer = fake;
    rPostprocessBeginView(fake, false, 0, 0);
    glquake.gl_clear.value = 0;
    gl_rmain.rClear();
    assertEqual(calls.pop()?.join(), "false,true", "gl_clear 0: depth only");
    glquake.gl_clear.value = 1;
    gl_rmain.rClear();
    assertEqual(calls.pop()?.join(), "true,true", "the first view clears");
    gl_rmain.rClear(true);
    assertEqual(calls.pop()?.join(), "false,true", "one over it: depth only");
    view.drawworld = false;
    gl_rmain.rClear();
    assertEqual(calls.pop()?.join(), "false,true", "no world: depth only");
  } finally {
    view.drawworld = true;
    vidState.renderer = oldRenderer;
    glquake.gl_clear.value = oldClear;
  }
});

Deno.test("a view's first render clears its target, whatever gl_clear says", async () => {
  const { vidState, d8to24table } = await import(
    "../../src/platform/vid_state.ts"
  );
  const post = await import("../../src/render/post_process.ts");
  const { clFrame } = await import("../../src/client/frame.ts");
  const view = threeTables.view;
  let target: unknown = null;
  let clears = 0;
  let colour = "";
  const renders: string[] = []; // what each render into a target clears it to
  const fake = fakeRenderer({
    autoClear: false,
    setClearColor: (c: number | THREE.Color, alpha?: number) => {
      colour = `${
        typeof c === "number" ? c : c.getHex("srgb-linear")
      },${alpha}`;
    },
    setRenderTarget: (t: unknown) => {
      target = t;
    },
    setViewport: () => {},
    setScissor: () => {},
    setScissorTest: () => {},
    getDrawingBufferSize: (size: THREE.Vector2) => size.set(8, 8),
    getPixelRatio: () => 1,
    clear: () => {
      clears++;
    },
    render(): void {
      if (target !== null) renders.push(fake.autoClear ? colour : "kept");
    },
  });
  const oldRenderer = vidState.renderer;
  const old = [glquake.gl_clear.value, glquake.r_clearcolor.value];
  const oldEntry = d8to24table[6];
  const oldEntities = r_drawentities.value;
  const oldVisedicts = clFrame.numvisedicts;
  const oldWorld = cl.worldmodel;
  const oldEntity = frontState.rWorldEntity;
  const draw = (clear: number, drawworld: boolean, alpha: number) => {
    glquake.gl_clear.value = clear;
    view.drawworld = drawworld;
    view.vBlend.set([1, 0, 0, alpha]);
    renders.length = 0;
    gl_rmain.rDrawPass("view");
    post.rPostprocessPresented();
    return renders.join(" ");
  };
  try {
    TR_BindClient();
    vidState.renderer = fake;
    d8to24table[6] = (255 << 24) | (0x33 << 16) | (0x22 << 8) | 0x11; // r g b
    glquake.r_clearcolor.value = 6;
    r_drawentities.value = 0;
    clFrame.numvisedicts = 0;
    cl.worldmodel = makeModel();
    frontState.rWorldEntity = makeEntity({ model: cl.worldmodel });
    assertEqual(draw(1, true, 0.5), `${0x112233},1`, "the blend is no pass");
    assertEqual(colour, `${0x112233},1`, "the canvas's clear has it too");
    assertEqual(draw(0, true, 0), "0,1", "gl_clear 0: the canvas's black");
    // the world or 2D under a view with VF_DRAWWORLD 0 shows through it
    assertEqual(draw(1, false, 0), "0,0", "no world: to transparent");
    assertEqual(colour, "0,1", "the canvas's clear is left");
    assertEqual(clears, 0, "no clears of their own");
    assertEqual(fake.autoClear, false, "put back");
  } finally {
    post.rPostprocessContextRestored();
    view.drawworld = true;
    view.vBlend.fill(0);
    d8to24table[6] = oldEntry;
    [glquake.gl_clear.value, glquake.r_clearcolor.value] = old;
    r_drawentities.value = oldEntities;
    clFrame.numvisedicts = oldVisedicts;
    cl.worldmodel = oldWorld;
    frontState.rWorldEntity = oldEntity;
    vidState.renderer = oldRenderer;
  }
});

Deno.test("rClear fills with the palette colour r_clearcolor names", async () => {
  assertEqual(glquake.r_clearcolor.value, 2, "QuakeSpasm and Ironwail default");

  const { vidState, d8to24table } = await import(
    "../../src/platform/vid_state.ts"
  );
  const colours: unknown[] = [];
  const fake = fakeRenderer({
    setClearColor: (c: unknown) => {
      colours.push(c);
    },
    clear: () => {},
  });
  const oldRenderer = vidState.renderer;
  const oldClear = glquake.gl_clear.value;
  const oldColour = glquake.r_clearcolor.value;
  const oldEntry = d8to24table[6];
  try {
    vidState.renderer = fake;
    glquake.gl_clear.value = 1;
    d8to24table[6] = (255 << 24) | (0x33 << 16) | (0x22 << 8) | 0x11; // r g b
    glquake.r_clearcolor.value = 6 + 256; // (int)value & 0xFF
    gl_rmain.rClear();
    assertEqual(colours.pop(), 0x112233, "palette index 6 as 0xRRGGBB");
  } finally {
    d8to24table[6] = oldEntry;
    vidState.renderer = oldRenderer;
    glquake.gl_clear.value = oldClear;
    glquake.r_clearcolor.value = oldColour;
  }
});

// QuakeSpasm and Ironwail gl_rmain.c. id's 4096 clips the sky of large maps.
Deno.test("R_SetupGL takes the far plane from gl_farclip", () => {
  gl_rmain.rInit();
  const farclip = cvar.cvarFindVar("gl_farclip");
  assertExists(farclip, "registered");
  const { string: oldString, defaultString } = farclip;
  assertExists(defaultString, "its default");
  // the view record, which rSetupGL reads
  const view = threeTables.view;
  const oldRect = Int32Array.from(view.vrect);
  const oldFovY = view.fovY;
  view.vrect.set([0, 0, 320, 200]);
  view.fovY = 70;

  try {
    cvar.cvarSet("gl_farclip", defaultString);
    gl_rmain.rSetupGL();
    assertEqual(rState.camera?.near, 4, "near on creation");
    assertEqual(rState.camera?.far, 65536, "far on creation");

    cvar.cvarSet("gl_farclip", "4096");
    gl_rmain.rSetupGL();
    assertEqual(rState.camera?.far, 4096, "far after gl_farclip 4096");
  } finally {
    cvar.cvarSet("gl_farclip", oldString);
    view.vrect.set(oldRect);
    view.fovY = oldFovY;
  }
});

Deno.test("R_SetupGL puts the r_waterwarp 2 FOV scales on the camera", () => {
  gl_rmain.rInit();
  // the view record, which rSetupGL reads
  const view = threeTables.view;
  const oldRect = Int32Array.from(view.vrect);
  const oldFovY = view.fovY;
  view.vrect.set([0, 0, 320, 200]);
  view.fovY = 70;
  const oldX = view.fovScaleX;
  const oldY = view.fovScaleY;

  try {
    view.fovScaleX = 1;
    view.fovScaleY = 1;
    gl_rmain.rSetupGL();
    const { camera } = rState;
    assertExists(camera, "made by rSetupGL");
    assertEqual(camera.fov, 70, "fov unscaled");
    assertEqual(camera.aspect, 1.6, "aspect unscaled");

    view.fovScaleX = 0.97;
    view.fovScaleY = 1.03;
    gl_rmain.rSetupGL();
    const tanY = Math.tan(70 * Math.PI / 360) * 1.03;
    assertNear(
      Math.tan(camera.fov * Math.PI / 360),
      tanY,
      1e-9,
      "tan( fov_y / 2 ) scaled by 1.03",
    );
    // the width scales by 0.97, whatever the height does
    const tanX = Math.tan(camera.fov * Math.PI / 360) *
      camera.aspect;
    assertNear(
      tanX,
      Math.tan(70 * Math.PI / 360) * 1.6 * 0.97,
      1e-9,
      "tan( fov_x / 2 ) by 0.97",
    );
  } finally {
    view.fovScaleX = oldX;
    view.fovScaleY = oldY;
    gl_rmain.rSetupGL();
    view.vrect.set(oldRect);
    view.fovY = oldFovY;
  }
});

Deno.test("rPolyBlend draws no quad off WebXR: the gamma pass blends", async () => {
  const { vidState } = await import("../../src/platform/vid_state.ts");
  const scenes: unknown[] = [];
  const fake = fakeRenderer({
    render: (scene: unknown) => {
      scenes.push(scene);
    },
  });
  const oldRenderer = vidState.renderer;
  const oldBlend = glquake.gl_polyblend.value;
  const oldVBlend = Float32Array.from(threeScene.tables.view.vBlend);
  try {
    vidState.renderer = fake;
    glquake.gl_polyblend.value = 1;
    threeScene.tables.view.vBlend.set([0.5, 0.25, 0, 0.5]);
    gl_rmain.rPolyBlend();
    assertEqual(scenes.length, 0, "no pass for the blend");
  } finally {
    vidState.renderer = oldRenderer;
    glquake.gl_polyblend.value = oldBlend;
    threeScene.tables.view.vBlend.set(oldVBlend);
  }
});

Deno.test("a pass presents the view before it only under a later view or a target's", async () => {
  const { vidState } = await import("../../src/platform/vid_state.ts");
  const { threeTables } = await import("../../src/render/scene_tables.ts");
  const post = await import("../../src/render/post_process.ts");
  const { d2dList } = await import("../../src/ui/draw2d.ts");
  const view = threeTables.view;
  const oldRenderer = vidState.renderer;
  const fake = fakeRenderer({
    autoClear: true,
    setClearColor: () => {},
    setRenderTarget: () => {},
    clear: () => {},
    render: () => {},
  });
  // whether the last view is still to be presented after this one's pass
  const waits = (viewsdrawn: number, viewtarget: number) => {
    view.viewsdrawn = viewsdrawn;
    view.viewtarget = viewtarget;
    post.rPostprocessBeginView(fake, true, 8, 8);
    post.rPostprocessEndView(fake);
    gl_rmain.rDrawPass("view");
    const pending = post.rPostprocessPending();
    post.rPostprocessPresented();
    return pending;
  };
  try {
    TR_BindClient();
    vidState.renderer = fake;
    assertEqual(d2dList.quads, 0, "no 2D is waiting");
    view.refused = true; // the pass's start alone
    assertEqual(waits(0, -1), true, "the frame's first view on the screen");
    assertEqual(waits(1, -1), false, "a later one");
    assertEqual(waits(0, 4), false, "a target's");
  } finally {
    view.refused = false;
    view.viewsdrawn = 0;
    view.viewtarget = -1;
    vidState.renderer = oldRenderer;
  }
});

Deno.test("a pass draws the 2D since the last view under the screen's, not a target's", async () => {
  const { vidState } = await import("../../src/platform/vid_state.ts");
  const { d2dFlushList, d2dList } = await import("../../src/ui/draw2d.ts");
  const view = threeTables.view;
  const oldRenderer = vidState.renderer;
  const left = (viewtarget: number) => {
    view.viewtarget = viewtarget;
    d2dList.quads = 1;
    gl_rmain.rDrawPass("view");
    return d2dList.quads;
  };
  try {
    TR_BindClient();
    vidState.renderer = null; // what the list holds says enough
    view.refused = true; // the pass's start alone
    assertEqual(left(4), 1, "it waits for the next view on the screen");
    assertEqual(left(-1), 0, "drawn");
  } finally {
    view.refused = false;
    view.viewtarget = -1;
    d2dFlushList();
    vidState.renderer = oldRenderer;
  }
});

Deno.test("a view over a skyroom goes on from it: nothing is presented or cleared", async () => {
  const post = await import("../../src/render/post_process.ts");
  const { clFrame } = await import("../../src/client/frame.ts");
  const view = threeTables.view;
  const fake = fakeRenderer({
    autoClear: true,
    setRenderTarget: () => {},
    clear: () => {},
  });
  const oldEntities = r_drawentities.value;
  const oldVisedicts = clFrame.numvisedicts;
  const oldWorld = cl.worldmodel;
  const oldEntity = frontState.rWorldEntity;
  // whether the pass began the view: a later view presents the one before
  const begins = (skyMask: boolean) => {
    view.skyMask = skyMask;
    view.viewsdrawn = 1;
    post.rPostprocessBeginView(fake, true, 8, 8);
    post.rPostprocessEndView(fake);
    gl_rmain.rDrawPass("view");
    const pending = post.rPostprocessPending();
    post.rPostprocessPresented();
    return pending === false;
  };
  try {
    TR_BindClient();
    view.drawworld = false;
    r_drawentities.value = 0;
    clFrame.numvisedicts = 0;
    cl.worldmodel = makeModel();
    frontState.rWorldEntity = makeEntity({ model: cl.worldmodel });
    assertEqual(begins(false), true, "a view alone");
    assertEqual(begins(true), false, "over a skyroom");
  } finally {
    view.skyMask = false;
    view.viewsdrawn = 0;
    view.drawworld = true;
    r_drawentities.value = oldEntities;
    clFrame.numvisedicts = oldVisedicts;
    cl.worldmodel = oldWorld;
    frontState.rWorldEntity = oldEntity;
  }
});

Deno.test("the view before is presented with its own blend, and the later view keeps its own", async () => {
  const { vidState } = await import("../../src/platform/vid_state.ts");
  const post = await import("../../src/render/post_process.ts");
  const { rGammaCorrect } = await import("../../src/render/gamma.ts");
  const { gl_polyblend } = await import("../../src/render/definitions.ts");
  const { clFrame } = await import("../../src/client/frame.ts");
  const view = threeTables.view;
  const oldView = [view.gamma, view.contrast, view.inLiquid] as const;
  // the strength of the blend each gamma pass draws
  const presented: number[] = [];
  const fake = fakeRenderer({
    autoClear: true,
    setClearColor: () => {},
    setRenderTarget: () => {},
    setViewport: () => {},
    setScissor: () => {},
    setScissorTest: () => {},
    getDrawingBufferSize: (size: THREE.Vector2) => size.set(8, 8),
    getPixelRatio: () => 1,
    clear: () => {},
    render: (scene: THREE.Scene) => {
      const [quad] = scene.children;
      if (!(quad instanceof THREE.Mesh)) return;
      const blend = quad.material.userData.uniforms?.uBlendColor;
      if (blend !== undefined) presented.push(blend.value.w);
    },
  });
  const oldRenderer = vidState.renderer;
  const oldPolyblend = gl_polyblend.value;
  const oldEntities = r_drawentities.value;
  const oldVisedicts = clFrame.numvisedicts;
  const oldWorld = cl.worldmodel;
  const oldEntity = frontState.rWorldEntity;
  const pass = (viewsdrawn: number, alpha: number) => {
    view.viewsdrawn = viewsdrawn;
    view.vBlend.set([1, 0, 0, alpha]);
    presented.length = 0;
    post.rPostprocessBeginView(fake, true, 8, 8);
    post.rPostprocessEndView(fake);
    vidState.renderer = fake;
    gl_rmain.rDrawPass("view");
    rGammaCorrect(0);
    vidState.renderer = null;
    return presented.join();
  };
  try {
    TR_BindClient();
    view.gamma = view.contrast = 1;
    view.inLiquid = false;
    gl_polyblend.value = 1;
    r_drawentities.value = 0;
    clFrame.numvisedicts = 0;
    cl.worldmodel = makeModel();
    frontState.rWorldEntity = makeEntity({ model: cl.worldmodel });
    // pass() has a view waiting, with the blend of the pass before
    pass(0, 0.5);
    assertEqual(pass(1, 0), "0.5,0", "a blend, then none");
    assertEqual(pass(1, 0.5), "0,0.5", "none, then a blend");
  } finally {
    post.rPostprocessPresented();
    [view.gamma, view.contrast, view.inLiquid] = oldView;
    view.viewsdrawn = 0;
    view.drawworld = true;
    view.vBlend.fill(0);
    gl_polyblend.value = oldPolyblend;
    r_drawentities.value = oldEntities;
    clFrame.numvisedicts = oldVisedicts;
    cl.worldmodel = oldWorld;
    frontState.rWorldEntity = oldEntity;
    vidState.renderer = oldRenderer;
  }
});

Deno.test("a frame checks the window size, times the GPU and lets targets clear again", async () => {
  const { vidDriverDefaults, vidDriverInstall, vidState } = await import(
    "../../src/platform/vid_state.ts"
  );
  const { r_gputime } = await import("../../src/render/gpu_time.ts");
  const { rTargetBind, rTargetFirstView } = await import(
    "../../src/render/draw2d_pass.ts"
  );
  const oldRenderer = vidState.renderer;
  let timing = false;
  const backend = {
    beginTimer: () => (timing = true, {}),
    endTimer: () => (timing = false, Promise.resolve({ delta: 1 })),
    resolveTimestamps: () => {},
  };
  let checks = 0;
  const page: D2DTexture = {
    id: 0,
    width: 0,
    height: 0,
    pixels: new Uint8Array(0),
    version: 0,
    atlas: false,
    released: false,
    target: null,
  };
  try {
    vidDriverInstall({ ...vidDriverDefaults, checkSize: () => checks++ });
    vidState.renderer = fakeRenderer({
      _initialized: true,
      backend,
      hasFeature: () => true,
    });
    r_gputime.value = 1;
    rTargetBind(page);
    assertEqual(rTargetFirstView(), true);
    assertEqual(rTargetFirstView(), false, "its second view this frame");

    gl_rmain.rBeginFrame(250, true, 0);
    assertEqual(checks, 1, "the window size");
    assertEqual(timing, true, "timing");
    gl_rmain.rEndFrame();
    assertEqual(timing, false, "timed");
    assertEqual(rTargetFirstView(), true, "a new frame for the target");
  } finally {
    rTargetBind(null);
    r_gputime.value = 0;
    vidDriverInstall(vidDriverDefaults);
    vidState.renderer = oldRenderer;
  }
});

Deno.test("each pass gives the GPU the changed lightmaps and light styles", async () => {
  const { glGetLightstyle } = await import(
    "../../src/render/materials/lightmap_nodes.ts"
  );
  const { clFrame } = await import("../../src/client/frame.ts");
  const view = threeTables.view;
  const oldEntities = r_drawentities.value;
  const oldVisedicts = clFrame.numvisedicts;
  const oldWorld = cl.worldmodel;
  const oldEntity = frontState.rWorldEntity;
  const oldStyle = threeTables.styles[5];
  try {
    TR_BindClient();
    view.drawworld = false; // rBlendLightmaps runs for the entities all the same
    r_drawentities.value = 0;
    clFrame.numvisedicts = 0;
    cl.worldmodel = makeModel();
    frontState.rWorldEntity = makeEntity({ model: cl.worldmodel });
    for (const pass of ["view", "skyroom"] as const) {
      threeTables.styles[5] = 64;
      gl_rmain.rDrawPass(pass);
      const before = glGetLightstyle(5);
      threeTables.styles[5] = 128;
      gl_rmain.rDrawPass(pass);
      assertEqual(glGetLightstyle(5), before * 2, pass);
      assertEqual(before > 0, true, "a style that lights");
    }
  } finally {
    threeTables.styles[5] = oldStyle;
    view.drawworld = true;
    r_drawentities.value = oldEntities;
    clFrame.numvisedicts = oldVisedicts;
    cl.worldmodel = oldWorld;
    frontState.rWorldEntity = oldEntity;
  }
});

Deno.test("the world scene's static objects follow XR's scale, and back", async () => {
  const { rSetStatic } = await import("../../src/render/surface_state.ts");
  const t = threeScene.tables.instances;
  const oldCount = t.count;
  const oldScene = rState.scene;
  try {
    gl_rmain.rInit(); // makes the scene
    TR_BindClient();
    t.count = 0;
    const world = rSetStatic(new THREE.Group());
    const { scene } = rState;
    assertExists(scene, "made by rInit");
    scene.add(world);
    const frame = () => {
      gl_rmain.rDrawPass("view");
      scene.updateMatrixWorld(); // what render() does
      return world.matrixWorld.elements[0];
    };
    assertEqual(frame(), 1, "unscaled");
    scene.scale.setScalar(0.5);
    assertEqual(frame(), 0.5, "in a session");
    scene.scale.setScalar(1);
    assertEqual(frame(), 1, "after it");
  } finally {
    rState.scene = oldScene;
    t.count = oldCount;
  }
});

Deno.test("R_SortEntities draws see-through entities back to front, and leaves the rest", async () => {
  const port = await import("../../src/platform/ports/scene_port.ts");
  const t = threeScene.tables.instances;
  const view = threeScene.tables.view;
  const oldScene = rState.scene;
  const oldCount = t.count;
  const oldEye = [view.origin[0], view.origin[1], view.origin[2]];
  const oldSort = gl_rmain.r_alphasort.value;
  const scene = rState.scene = new THREE.Scene();
  const meshes: THREE.Object3D[] = [100, 300, 200, 400].map((x, i) => {
    const mesh = aliasMeshOf(new THREE.BoxGeometry(2, 2, 2));
    mesh.position.set(x, 0, 0);
    mesh.updateMatrixWorld();
    scene.add(mesh);
    drawCache(9100 + i).aliasMesh = mesh;
    return mesh;
  });
  const other = new THREE.Object3D();
  scene.add(other);
  try {
    view.origin.set([0, 0, 0]);
    t.count = 4;
    t.kind.fill(port.INSTANCE_ALIAS, 0, 4);
    t.flags.fill(0, 0, 4);
    t.key.set([9100, 9101, 9102, 9103]);
    // the last is opaque: not sorted
    t.alpha.set([128, 128, 128, 255]);
    gl_rmain.rSortEntities();
    const order = scene.children.map((c) => meshes.indexOf(c));
    assertEqual(
      order.slice(-3).join(),
      "1,2,0",
      "farthest first, last drawn nearest",
    );
    assertEqual(
      scene.children[0] === meshes[3] && scene.children[1] === other,
      true,
      "what isn't see-through stays put",
    );
    gl_rmain.r_alphasort.value = 0;
    scene.add(meshes[1]);
    gl_rmain.rSortEntities();
    assertEqual(
      scene.children[scene.children.length - 1] === meshes[1],
      true,
      "r_alphasort 0 sorts nothing",
    );
  } finally {
    gl_rmain.r_alphasort.value = oldSort;
    view.origin.set(oldEye);
    t.count = oldCount;
    t.alpha.fill(0, 0, 4);
    for (let i = 0; i < 4; i++) drawCache(9100 + i).aliasMesh = null;
    rState.scene = oldScene;
  }
});
