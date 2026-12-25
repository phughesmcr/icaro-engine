// What clearWorld frees of the entities (src/render/entity_meshes.ts)

import { assertEquals } from "@std/assert";
import * as THREE from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import {
  entityMeshesInScene,
  entityMeshesThisFrame,
  rDisposeEntityMeshes,
  spriteDecalMaterials,
  spriteMaterials,
} from "../../src/render/entity_meshes.ts";
import type { AliasMaterial } from "../../src/render/materials/alias.ts";
import { drawCache, drawCaches } from "../../src/render/draw_cache.ts";

Deno.test("a new map frees each entity's meshes and materials once, and forgets them", () => {
  const scene = new THREE.Scene();
  const disposed: string[] = [];
  const named = <T extends THREE.BufferGeometry | THREE.Material>(
    name: string,
    thing: T,
  ): T => {
    (thing as THREE.EventDispatcher<{ dispose: object }>)
      .addEventListener("dispose", () => disposed.push(name));
    return thing;
  };
  const shared = named("geometry", new THREE.BufferGeometry());
  const sprite = new MeshBasicNodeMaterial();
  const inScene = [new THREE.Mesh(shared), new THREE.Mesh(shared)];
  for (const mesh of inScene) {
    scene.add(mesh);
    entityMeshesInScene.add(mesh);
    entityMeshesThisFrame.add(mesh);
  }
  const texture = new THREE.Texture();
  spriteMaterials.set(texture, named("sprite", sprite));
  spriteDecalMaterials.set(texture, sprite);
  const cache = drawCache(1);
  cache.aliasGeo = named("pose", new THREE.BufferGeometry());
  cache.playerMaterial = named(
    "skin",
    new MeshBasicNodeMaterial() as unknown as AliasMaterial,
  );

  rDisposeEntityMeshes();
  assertEquals(disposed.sort(), ["geometry", "pose", "skin", "sprite"]);
  assertEquals(scene.children.length, 0);
  assertEquals(
    [entityMeshesInScene.size, entityMeshesThisFrame.size],
    [0, 0],
  );
  assertEquals([spriteMaterials.size, spriteDecalMaterials.size], [0, 0]);
  assertEquals(drawCaches().some((c) => c !== null && c !== undefined), false);
});
