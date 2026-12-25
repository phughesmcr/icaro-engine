// Origin: WinQuake/gl_rlight.c; QuakeSpasm Quake/gl_rlight.c; Ironwail Quake/gl_rlight.c
// gl_flashblend's coronas (R_RenderDlights), drawn from the scene's list
// (Scene.tables.coronas). Which lights have one, and the screen blend of a
// light around the eye, are the front-end's (frontend/coronas.ts).

import * as THREE from "three";
import { glSetDynamicLights } from "./materials/lightmap_nodes.ts";
import { glCreateDlightCoronaMaterial } from "./materials/sprites.ts";
import { XR_SCALE } from "../platform/vid_state.ts";
import type { CoronaList, DlightList } from "../platform/ports/scene_port.ts";
import {
  rBuildLightClusters,
  rClusterZBias,
  rClusterZScale,
} from "./shared/dlight_clusters.ts";

// Pool of lightweight additive corona sprites for gl_flashblend 1 (zero
// PointLights and zero shader bucket recompilations), one a row of the list.
const _dlightCoronaPool: THREE.Sprite[] = [];

function _getDlightCorona(index: number): THREE.Sprite {
  if (index < _dlightCoronaPool.length) return _dlightCoronaPool[index];

  const sprite = new THREE.Sprite(glCreateDlightCoronaMaterial(0xffffff));
  sprite.frustumCulled = false;
  _dlightCoronaPool[index] = sprite;
  return sprite;
}

/**
 * Gives the world's shaders the view's dynamic lights, with the clusters of
 * the camera's frustum: the lights the front-end listed (dlightsFill), which
 * the shaders add per pixel. `plain` is false for a view whose projection is
 * not the perspective one the clusters assume (the headset's eyes, whose
 * scene is in metres, XR_SCALE Quake units a metre): every light is then tried
 * at every pixel.
 * @see Ironwail Quake/gl_rlight.c R_PushDlights
 */
export function rSetDynamicLights(
  list: DlightList,
  camera: THREE.PerspectiveCamera,
  plain: boolean,
): void {
  // nothing lit: the shaders skip the lights (rUpdateLightmapUniforms)
  if (list.count === 0) return;
  if (plain === false) {
    glSetDynamicLights(list.data, null, 1, 1, 0, 0, XR_SCALE);
    return;
  }
  const proj = camera.projectionMatrix.elements;
  const { near, far } = camera;
  rBuildLightClusters(
    list,
    camera.matrixWorldInverse.elements,
    proj[0],
    proj[5],
    near,
    far,
  );
  glSetDynamicLights(
    list.data,
    list.clusters,
    proj[0],
    proj[5],
    rClusterZScale(near, far),
    rClusterZBias(near, far),
  );
}

/**
 * Puts the view's coronas in `scene` and takes the last view's others out.
 * @see WinQuake/gl_rlight.c R_RenderDlights
 */
export function rRenderDlights(t: CoronaList, scene: THREE.Scene): void {
  for (let i = 0; i < t.count; i++) {
    const corona = _getDlightCorona(i);
    const o = i * 3;
    corona.position.set(t.origin[o], t.origin[o + 1], t.origin[o + 2]);
    const diameter = t.radius[i] * 2;
    corona.scale.set(diameter, diameter, 1);
    corona.material.userData.uTint.value.setRGB(
      t.color[o],
      t.color[o + 1],
      t.color[o + 2],
      THREE.SRGBColorSpace,
    );
    if (corona.parent === null) scene.add(corona);
  }
  for (let i = t.count; i < _dlightCoronaPool.length; i++) {
    const corona = _dlightCoronaPool[i];
    if (corona.parent !== null) corona.parent.remove(corona);
  }
}
