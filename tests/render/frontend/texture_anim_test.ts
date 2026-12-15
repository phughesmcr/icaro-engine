// Origin: Icaro
import { assertEquals, assertThrows } from "@std/assert";
import {
  materialFramesFill,
  materialFramesLoad,
  textureAnimation,
  textureAnimationTenths,
} from "../../../src/render/frontend/texture_anim.ts";
import {
  worldDescAnimated,
  worldDescBuild,
} from "../../../src/render/frontend/world_desc.ts";
import type { Model, Texture } from "../../../src/sim/model/types.ts";

/** A `+` cycle of `n` frames, handles from `first` on; [frames]. */
function cycle(name: string, n: number, first: number): Texture[] {
  const frames = Array.from({ length: n }, (_, i) => ({
    name: "+" + i + name,
    glTexture: first + i,
    animTotal: n,
    animMin: i,
    animMax: i + 1,
    animNext: null as Texture | null,
    alternateAnims: null as Texture | null,
  }));
  for (let i = 0; i < n; i++) frames[i].animNext = frames[(i + 1) % n];
  return frames as unknown as Texture[];
}

function still(name: string, handle: number): Texture {
  return {
    name,
    glTexture: handle,
    animTotal: 0,
    animMin: 0,
    animMax: 0,
    animNext: null,
    alternateAnims: null,
  } as unknown as Texture;
}

Deno.test("textureAnimation picks the frame for the time and the alternate for a nonzero frame", () => {
  const frames = cycle("slip", 3, 10);
  const alt = cycle("slip_a", 2, 20);
  (frames[0] as { alternateAnims: Texture | null }).alternateAnims = alt[0];
  assertEquals(textureAnimation(frames[0], 0, 0), frames[0]);
  assertEquals(textureAnimation(frames[0], 0, 4), frames[1], "4 % 3");
  assertEquals(textureAnimation(frames[0], 0, 5), frames[2]);
  assertEquals(textureAnimation(frames[0], 1, 0), alt[0], "the alternate");
  assertEquals(textureAnimation(frames[0], 2, 3), alt[1], "3 % 2");
  const plain = still("wall", 5);
  assertEquals(textureAnimation(plain, 1, 7), plain, "no alternate, no cycle");
  assertEquals(textureAnimationTenths(1.29), 12);
});

Deno.test("textureAnimation stops at a broken cycle", () => {
  const frames = cycle("gap", 2, 1);
  (frames[0] as { animNext: Texture | null }).animNext = null;
  assertThrows(() => textureAnimation(frames[0], 0, 1), Error, "broken cycle");
});

function face(texture: Texture) {
  return {
    flags: 0,
    polys: null,
    texinfo: { texture, vecs: [[1, 0, 0, 0], [0, 1, 0, 0]], flags: 0 },
  };
}

function mapOf(textures: Texture[]): Model {
  const surfaces = textures.map(face);
  return {
    name: "maps/anim.bsp",
    numsurfaces: surfaces.length,
    surfaces,
    firstmodelsurface: 0,
    nummodelsurfaces: surfaces.length,
    numleafs: 0,
    leafs: [],
    numsubmodels: 0,
    submodels: null,
  } as unknown as Model;
}

Deno.test("the material frames: every material at load, the animated ones each view", () => {
  const wall = still("wall", 5);
  const lava = cycle("lava", 2, 30);
  const button = cycle("button", 2, 40);
  const lit = cycle("button_a", 1, 50); // an alternate that doesn't cycle
  (lit[0] as { animTotal: number }).animTotal = 0;
  (button[0] as { alternateAnims: Texture | null }).alternateAnims = lit[0];
  const door = still("door", 6);
  (door as { alternateAnims: Texture | null }).alternateAnims = still(
    "door_a",
    7,
  );
  worldDescBuild(mapOf([wall, lava[0], button[0], door, wall]));
  assertEquals(Array.from(worldDescAnimated()), [1, 2, 3], "not the wall");

  const frames = { texture: new Int32Array(4), alternate: new Int32Array(4) };
  materialFramesLoad(frames, 1);
  assertEquals(Array.from(frames.texture), [5, 31, 41, 6]);
  assertEquals(Array.from(frames.alternate), [5, 31, 50, 7]);

  frames.texture[0] = -9; // the fill leaves a material that doesn't animate
  materialFramesFill(frames, 2);
  assertEquals(Array.from(frames.texture), [-9, 30, 40, 6]);
  assertEquals(Array.from(frames.alternate), [5, 30, 50, 7]);
});
