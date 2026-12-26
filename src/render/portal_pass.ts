// Origin: FTEQW engine/gl/gl_rmain.c; Icaro
// The backend's half of the portal views (frontend/portal_views.ts): their
// targets, the near plane that clips what is behind the far portal, and the
// material that draws a portal's surface from its target.
//
// A portal view is drawn with the view's camera and projection, so its target
// lines up with the view pixel for pixel: the surface samples it at its own
// place in the viewport (viewportUV). The targets are of the view's kind
// (post_process.ts) and its size times view.portalScale, so they follow
// dynamic resolution and the budget's half resolution.

import * as THREE from "three";
import { MeshBasicNodeMaterial, type RenderTarget } from "three/webgpu";
import {
  float,
  min,
  mix,
  positionWorld,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec4,
  viewportUV,
} from "three/tsl";
import { rObliqueProjection, rPlaneToCameraSpace } from "./mirror.ts";
import { rPostprocessNewTarget } from "./post_process.ts";
import { glDlightGrid, glSetDlightGrid } from "./materials/lightmap_nodes.ts";
import type { RendererLike } from "../platform/vid_state.ts";

/** The targets frontend/portal_views.ts names: a slot's buffers in turn. */
const PORTAL_TARGETS = 4;

const _targets: (RenderTarget | null)[] = new Array(PORTAL_TARGETS).fill(null);
const _clip = new Float64Array(4);
const _black = new THREE.Color(0x000000);
const _clearColor = new THREE.Color();

/** vidState's renderer, which three's WebGPURenderer also gives a depth range. */
interface PortalRenderer extends RendererLike {
  coordinateSystem?: number;
}

/** Target i at w by h pixels, made or remade at that size. */
export function rPortalTarget(i: number, w: number, h: number): RenderTarget {
  const target = _targets[i];
  if (target === null) return _targets[i] = rPostprocessNewTarget(w, h);
  if (target.width !== w || target.height !== h) target.setSize(w, h);
  return target;
}

/** Target i's image, or null before it is first drawn. */
export function rPortalTexture(i: number): THREE.Texture | null {
  const target = i >= 0 && i < PORTAL_TARGETS ? _targets[i] : null;
  return target === null ? null : target.texture;
}

/**
 * Clips camera's projection at plane (normal and dist, the side kept in
 * front), with the oblique near plane the mirror uses. The next rSetupGL
 * builds the view's projection again.
 */
export function rPortalClip(
  renderer: PortalRenderer,
  camera: THREE.PerspectiveCamera,
  plane: Float32Array,
): void {
  // Renderer.render rebuilds a projection made for the other depth range,
  // which would drop the plane (mirror.ts rMirrorPass)
  const zeroToOne = renderer.coordinateSystem === THREE.WebGPUCoordinateSystem;
  const system = zeroToOne ?
    THREE.WebGPUCoordinateSystem :
    THREE.WebGLCoordinateSystem;
  if (camera.coordinateSystem !== system) {
    camera.coordinateSystem = system;
    camera.updateProjectionMatrix();
  }
  rPlaneToCameraSpace(
    _clip,
    plane,
    plane[3],
    camera.matrixWorldInverse.elements,
  );
  rObliqueProjection(camera.projectionMatrix.elements, _clip, 0, zeroToOne);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

/**
 * Renders scene with camera into target, cleared to black first, and binds
 * back what was bound.
 */
export function rPortalRender(
  renderer: RendererLike,
  scene: THREE.Scene,
  camera: THREE.Camera,
  target: RenderTarget,
): void {
  // vidState's renderer is three's WebGPURenderer
  const r = renderer as unknown as THREE.WebGPURenderer;
  const prev = r.getRenderTarget();
  const autoClear = r.autoClear;
  r.getClearColor(_clearColor);
  const alpha = r.getClearAlpha();
  r.setRenderTarget(target);
  r.setClearColor(_black, 1);
  // cleared by the pass's own load, as the mirror's
  r.autoClear = true;
  // the light clusters were built for the projection before the clip
  const grid = glDlightGrid();
  glSetDlightGrid(false);
  r.render(scene, camera);
  glSetDlightGrid(grid);
  r.autoClear = autoClear;
  r.setClearColor(_clearColor, alpha);
  r.setRenderTarget(prev);
}

/**
 * The surface's rim, as fractions of its frame inward from each edge: the
 * sprite's own texels in the first band, then a glow of them fading into the
 * far side's image over the second. Icaro's portal sprite paints its rim and
 * glow there (content/portal/gen/sprite.ts), so a portal with no image yet
 * shows the same border.
 */
const PORTAL_RIM = 6 / 128;
const PORTAL_GLOW = 8 / 128;
/** How much of the sprite's glow is on the image at the rim's inner edge */
const PORTAL_GLOW_MIX = 0.6;

type PortalMaterial = MeshBasicNodeMaterial & {
  userData: { portalTexNode: ReturnType<typeof texture> };
};

// a material for each sprite texture and target, few in a map: the view's
// in 0..PORTAL_TARGETS - 1, a portal view's after them
const _materials = new Map<THREE.Texture, (PortalMaterial | null)[]>();

// the view's camera, projection times view, as the last view pass had it
const _viewProj = uniform(new THREE.Matrix4());

/**
 * Keeps the view camera's projection and view (rDrawViewPass, before the
 * mirror's): a portal view's surfaces show images the frame before's view
 * framed.
 */
export function rPortalNoteView(camera: THREE.Camera): void {
  camera.updateMatrixWorld();
  _viewProj.value.multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse,
  );
}

/**
 * The material of a portal surface drawn from target i: its sprite's opaque
 * texels show the target where they are on the screen, inside the sprite's
 * rim (PORTAL_RIM, PORTAL_GLOW), flush with the wall
 * as an oriented sprite (a decal) is. No fog: the far view has it already,
 * from the camera behind the far portal, as far as the eye is from this one.
 * In a portal view (`nested`) the image is the frame before's, which that
 * view's camera framed: a texel shows it where that camera saw the texel's
 * place, not where it is on this view's screen. Null while the target has no
 * image.
 */
export function rPortalMaterial(
  map: THREE.Texture,
  i: number,
  nested: boolean,
): MeshBasicNodeMaterial | null {
  const image = rPortalTexture(i);
  if (image === null) return null;
  let list = _materials.get(map);
  if (list === undefined) {
    list = new Array(PORTAL_TARGETS * 2).fill(null);
    _materials.set(map, list);
  }
  const k = nested ? PORTAL_TARGETS + i : i;
  let material = list[k];
  if (material === null) {
    let at = viewportUV;
    if (nested) {
      const clip = _viewProj.mul(vec4(positionWorld, 1));
      const ndc = clip.xy.div(clip.w);
      // viewportUV's y runs down the screen
      at = vec2(ndc.x.mul(0.5).add(0.5), ndc.y.mul(-0.5).add(0.5));
    }
    const portalTexNode = texture(image, at);
    const st = uv();
    const shape = texture(map, st);
    // how far in from the frame's nearest edge
    const edge = min(
      min(st.x, st.y),
      min(float(1).sub(st.x), float(1).sub(st.y)),
    );
    const rim = float(1).sub(
      smoothstep(PORTAL_RIM, PORTAL_RIM + PORTAL_GLOW, edge),
    ).mul(PORTAL_GLOW_MIX).max(
      float(1).sub(smoothstep(
        PORTAL_RIM - 1 / 256,
        PORTAL_RIM,
        edge,
      )),
    );
    const m = new MeshBasicNodeMaterial({
      alphaTest: 0.5,
      // the sprite's quad winds either way (glCreateSpriteMaterial)
      side: THREE.DoubleSide,
      fog: false,
      toneMapped: false,
    }) as PortalMaterial;
    m.lights = false;
    m.colorNode = vec4(mix(portalTexNode.rgb, shape.rgb, rim), shape.a);
    m.polygonOffset = true;
    m.polygonOffsetFactor = -1;
    m.polygonOffsetUnits = -1;
    m.userData = { portalTexNode };
    material = list[k] = m;
  }
  // a target made again at another size has the same texture
  material.userData.portalTexNode.value = image;
  return material;
}

/** Drops the surfaces' materials: a new map's sprites are new textures. */
export function rPortalClear(): void {
  for (const list of _materials.values()) {
    for (let i = 0; i < list.length; i++) list[i]?.dispose();
  }
  _materials.clear();
}
