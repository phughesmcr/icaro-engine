/// <reference lib="dom" />
// Origin: Icaro
// WebXR support for Icaro Engine
// Provides VR rendering via Three.js WebXR integration

import * as THREE from "three";
import { MeshBasicNodeMaterial, type WebGPURenderer } from "three/webgpu";
import {
  colorSpaceToWorking,
  max,
  texture as textureNode,
  uv,
  vec4,
} from "three/tsl";
import {
  type RendererLike,
  vidGetXRHud,
  vidState,
  XR_SCALE,
  type XRDriver,
  type XRHudSource,
} from "../vid_state.ts";
import { vidSetCanvasOutput } from "./video.ts";

// Floor to eye height of a standing Quake player: hull mins[2] (-24) to the
// default view height (+22). With a 'local-floor' reference space the XR
// origin is on the floor, so the camera and controllers are lowered by this
// much and the rig position (vieworg, set by scene_passes.ts) stays at eye level.
const XR_FLOOR_TO_EYE = 46;

// 2D layer (menu, console, HUD) quad in front of the headset, in meters
const XR_HUD_DISTANCE = 1.5;
const XR_HUD_WIDTH = 1.6;

// Pre-allocated temp objects (Golden Rule #4)

const _controllerWorldQuat = new THREE.Quaternion();
const _aimForward = new THREE.Vector3();
const _eyeWorld = new Float32Array(16); // xrSetupFrusta: eye → world (meters)

/** What webxr.ts uses of the renderer video.ts creates. */
type XRRenderer = Pick<
  RendererLike,
  | "xr"
  | "backend"
  | "render"
  | "initTexture"
  | "depth"
  | "outputColorSpace"
  | "toneMapping"
  | "toneMappingExposure"
>;

// The XR slot of the port's RendererLike, in three's types (the port can't
// name them): what WebGPURenderer.xr is.
declare module "../vid_state.ts" {
  interface RendererSlots {
    xr: WebGPURenderer["xr"];
  }
}

/** xrSetTestOverrides's stand-ins; a missing one restores the real one. */
interface XRTestOverrides {
  renderer?: XRRenderer | null;
  THREE?: typeof THREE | null;
  /** The 2D layer, in place of vidGetXRHud's */
  hud?: XRHudSource | null;
}

/**
 * One XR frustum plane, as rSetFrustum's MPlane: inward normal and
 * distance in Quake units.
 */
interface XRFrustumPlane {
  normal: Float32Array | number[];
  dist: number;
}

// navigator.xr.offerSession (Quest Browser) is in neither lib.dom nor three
declare global {
  interface XRSystem {
    offerSession?: (
      mode: XRSessionMode,
      options?: XRSessionInit,
    ) => Promise<XRSession>;
  }
}

/** A rejected XR promise's reason, as the handlers below read it. */
type XRError = { message?: string } | null | undefined;

/** The HUD and blend quads' material: a node material, or a test stub's. */
type XRQuadMaterial = MeshBasicNodeMaterial | THREE.MeshBasicMaterial;
type XRQuad = THREE.Mesh<THREE.PlaneGeometry, XRQuadMaterial>;

// State

let _rendererOverride: XRRenderer | null = null;
let _hudOverride: XRHudSource | null = null;
let T: typeof THREE = THREE; // THREE, or a test stub
// The renderer, or a test stub. video.ts puts a WebGPURenderer in
// vidState.renderer, typed there as the port's RendererLike, whose xr slot
// the augmentation above gives three's XRManager. Null before vidInit, and
// headless.
function _renderer(): XRRenderer | null {
  return _rendererOverride ?? vidState.renderer;
}

let xrSessionActive = false;
const xrHeadOrigin = new Float32Array(3); // head (mean of the eyes) in Quake units, from the last posed frame
let xrHeadValid = false; // xrHeadOrigin is from this session
let xrRig: THREE.Group | null = null; // NOT in scene, positioned at vieworg/XR_SCALE each frame
let xrOffset: THREE.Group | null = null; // child of xrRig holding camera and controllers (floor offset)
// targetRay (pointer) spaces for input slots 0 and 1
const controllers: (THREE.XRTargetRaySpace | null)[] = [null, null];
// controller used for aiming: the right hand if present
let aimController: THREE.XRTargetRaySpace | null = null;
let _scene: THREE.Object3D | null = null; // scene reference for scale toggling
let _onSessionEnd: (() => void) | null = null; // web_input.ts releases held XR buttons
let _enterButton: HTMLButtonElement | null = null; // "ENTER VR" button, shown while no session is active

// 2D layer quad. It lives in its own scene, drawn after the world by
// xrRenderHUD (see there).
let hudScene: THREE.Scene | null = null;
let hudMesh: XRQuad | null = null;
let hudTexture: THREE.Texture | null = null; // the render side's, not ours to dispose
let hudCanvasWidth = 0;
let hudCanvasHeight = 0;
let hudOffset: THREE.Matrix4 | null = null; // head space → quad
let blendMesh: XRQuad | null = null; // rPolyBlend's vBlend quad, drawn before the HUD quad
let blendOffset: THREE.Matrix4 | null = null; // head space → blend quad

// Input state — polled each frame by xrPollInput(), consumed by web_input.ts
export const xrInput = {
  moveX: 0, // left thumbstick X (-1 to 1)
  moveY: 0, // left thumbstick Y (-1 to 1, negative = forward)
  lookX: 0, // right thumbstick X (-1 to 1)
  lookY: 0, // right thumbstick Y (-1 to 1)
  leftTrigger: 0, // left trigger (0 to 1)
  rightTrigger: 0, // right trigger (0 to 1)
  leftSqueeze: false,
  rightSqueeze: false,
  buttonA: false, // right controller lower face button
  buttonB: false, // right controller upper face button
  buttonX: false, // left controller lower face button
  buttonY: false, // left controller upper face button
};

// Public API

export function isXRActive(): boolean {
  return xrSessionActive;
}

export function getXRRig(): THREE.Group | null {
  return xrRig;
}

// Test seam: lets tests supply a fake renderer, THREE and 2D layer (under
// Deno `three` is the real npm package, but there is no GPU or WebGL context
// for its renderer). Call with no argument to restore.
export function xrSetTestOverrides(
  overrides?: XRTestOverrides | null,
): void {
  _rendererOverride = overrides != null && overrides.renderer != null ?
    overrides.renderer :
    null;
  T = overrides != null && overrides.THREE != null ? overrides.THREE : THREE;
  _hudOverride = overrides != null && overrides.hud != null ?
    overrides.hud :
    null;

  // The HUD objects belong to the THREE they were made with
  hudScene = null;
  hudMesh = null;
  hudTexture = null;
  hudCanvasWidth = 0;
  hudCanvasHeight = 0;
  blendMesh = null;
  blendOffset = null;
}

// Called with no arguments when the XR session ends
export function xrSetSessionEndCallback(
  callback: (() => void) | null,
): void {
  _onSessionEnd = callback;
}

// xrInit
//
// Called after hostInit when renderer and scene are ready.
// Creates the camera rig, sets up controllers, and offers VR session.
//
// The rig is NOT added to the scene. Instead, the scene is scaled down
// by 1/XR_SCALE when XR is active, putting everything in meter space.
// The rig (also in meter space) is positioned at vieworg / XR_SCALE.
// This way the XR camera and scene content are in the same units.

export function xrInit(scene: THREE.Object3D | null): void {
  const renderer = _renderer();
  if (renderer === null) return;

  _scene = scene;

  // Create camera rig — NOT a child of scene.
  // Positioned at vieworg / XR_SCALE (meters) each frame.
  // Three.js XR composes: rig.matrixWorld × offset × camera.matrix (headset pose).
  xrRig = new T.Group();
  xrOffset = new T.Group();
  xrRig.add(xrOffset);

  _bindRenderer(renderer);
  _offerSession();
}

/**
 * Ends a live session before its renderer is disposed (context_loss.ts); the
 * 'sessionend' listener then resets the scene scale, HUD and input. Null
 * when no session is running.
 */
export function xrEndSession(): Promise<void> | null {
  if (!xrSessionActive) return null;
  const session = _renderer()?.xr.getSession() ?? null;
  if (session === null) return null;
  return session.end().catch((err: unknown) => console.warn(err));
}

/**
 * vidState.renderer was replaced (context_loss.ts): the new one's XR manager
 * needs what xrInit gave the old one.
 */
export function xrRendererReplaced(): void {
  const renderer = _renderer();
  if (xrRig === null || renderer === null) return;
  for (const controller of controllers) {
    if (controller !== null) xrOffset!.remove(controller);
  }
  _bindRenderer(renderer);
}

function _bindRenderer(renderer: XRRenderer): void {
  // Enable XR on the renderer. The reference space type is chosen per
  // session in _onSessionStarted ('local-floor', falling back to 'local').
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType("local");

  // Controller targetRay (pointer) spaces. Slot order is not handedness
  // order, so record each slot's hand when it connects.
  for (let i = 0; i < 2; i++) {
    const controller = renderer.xr.getController(i);
    controller.userData.handedness = "";

    controller.addEventListener("connected", function (event) {
      controller.userData.handedness = event.data != null ?
        event.data.handedness :
        "none";
      _pickAimController();
    });

    controller.addEventListener("disconnected", function () {
      controller.userData.handedness = "";
      _pickAimController();
    });

    controllers[i] = controller;
    xrOffset!.add(controller);
  }

  // Session lifecycle
  renderer.xr.addEventListener("sessionstart", function () {
    xrSessionActive = true;
    xrHeadValid = false;

    // Scale scene to meters so it matches XR coordinate space
    if (_scene != null) _scene.scale.setScalar(1 / XR_SCALE);

    _showHUD();
    if (_enterButton != null) _enterButton.style.display = "none";
  });

  renderer.xr.addEventListener("sessionend", function () {
    xrSessionActive = false;
    vidSetCanvasOutput(renderer, false);
    xrHeadValid = false;

    // Restore scene scale for non-XR rendering
    if (_scene != null) _scene.scale.setScalar(1);

    _hideHUD();

    // Release triggers and buttons held when the session ended
    if (_onSessionEnd != null) _onSessionEnd();

    _resetInput();

    if (_enterButton != null) _enterButton.style.display = "";
    _offerSession();
  });
}

// xrSetCamera
//
// Parents the camera to the XR rig. Called once when the camera is first
// created in rSetupGL. In non-XR mode the parent doesn't matter because
// camera.matrixAutoUpdate is false and matrixWorld is set directly.
// In XR mode, Three.js composes: rig.matrixWorld × camera.matrix (headset pose).

export function xrSetCamera(camera: THREE.Object3D | null): void {
  if (xrOffset != null && camera != null && camera.parent !== xrOffset) {
    xrOffset.add(camera);
  }
}

// XR culling frustum
//
// GLQuake culls BSP nodes and brush models against the camera's frustum
// (R_SetFrustum, R_CullBox in gl_rmain.c). In XR the camera is the headset,
// which turns and moves on its own, so the frustum rSetFrustum builds from
// rRefdef.viewangles (the body) is the wrong one. These build one frustum
// per XR view (eye) from this frame's pose instead; rCullBox then culls a
// box only when every eye's frustum excludes it.
//
// WebXRManager sets each view camera's local matrix (pose in the reference
// space) and projection in its XR animation frame callback, before the
// engine's frame runs, so they are this frame's. Their matrixWorld is not:
// it is only updated inside render(). The world pose is therefore composed
// here from xrOffset.matrixWorld, which rSetupGL has just updated with the
// rig, as render() will compose it.

// out = a × b, column-major 4×4
function _mul4(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  out: Float32Array,
) {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
}

// Fills planes[ 0..3 ] (objects with a Float32Array(3) normal and a dist)
// with the left, right, bottom and top planes of one XR view, in Quake
// units. As in rSetFrustum the normals point inwards, so a box wholly
// behind one plane (BoxOnPlaneSide 2) is outside, and there is no near or
// far plane. proj is the view's column-major projection matrix, which may be
// asymmetric; world is its column-major eye-to-world matrix in meters (the
// world scene is scaled by 1 / XR_SCALE). In eye space each plane is row 3
// of the projection plus or minus row 0 (left, right) or row 1 (bottom,
// top), inside where n · v + d >= 0.
export function xrFrustumFromView(
  proj: ArrayLike<number>,
  world: ArrayLike<number>,
  planes: XRFrustumPlane[],
): void {
  for (let i = 0; i < 4; i++) {
    const row = i >> 1;
    const s = (i & 1) === 0 ? 1 : -1;
    const x = proj[3] + s * proj[row];
    const y = proj[7] + s * proj[4 + row];
    const z = proj[11] + s * proj[8 + row];
    const d = proj[15] + s * proj[12 + row];

    // Rotate the normal into the world. The pose is rigid, so its length
    // is unchanged and normalizing it scales d by the same amount.
    const nx = world[0] * x + world[4] * y + world[8] * z;
    const ny = world[1] * x + world[5] * y + world[9] * z;
    const nz = world[2] * x + world[6] * y + world[10] * z;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);

    const p = planes[i];
    p.normal[0] = nx / len;
    p.normal[1] = ny / len;
    p.normal[2] = nz / len;

    // v = Rᵀ( w - t ), so n · v + d >= 0 is R n · w >= R n · t - d
    p.dist = (p.normal[0] * world[12] + p.normal[1] * world[13] +
      p.normal[2] * world[14] - d / len) * XR_SCALE;
  }
}

// Fills views[ i ] (each an array of four planes, see xrFrustumFromView)
// for each XR view of this frame, and returns how many it filled: 0 outside
// a session or before the first pose. Call once the rig is posed (frustum.ts).
export function xrSetupFrusta(views: XRFrustumPlane[][]): number {
  if (xrSessionActive === false || xrOffset == null) return 0;

  const cameras = _renderer()?.xr.getCamera().cameras;
  if (cameras == null) return 0;

  const n = Math.min(cameras.length, views.length);
  const parent = xrOffset.matrixWorld.elements;
  let hx = 0, hy = 0, hz = 0;

  for (let i = 0; i < n; i++) {
    _mul4(parent, cameras[i].matrix.elements, _eyeWorld);
    xrFrustumFromView(
      cameras[i].projectionMatrix.elements,
      _eyeWorld,
      views[i],
    );
    hx += _eyeWorld[12];
    hy += _eyeWorld[13];
    hz += _eyeWorld[14];
  }

  // Remember the head (the eyes' mean, meters to Quake units) for the next
  // frame's viewBegin: the pose is only known here, once the rig is posed.
  if (n > 0) {
    xrHeadOrigin[0] = hx / n * XR_SCALE;
    xrHeadOrigin[1] = hy / n * XR_SCALE;
    xrHeadOrigin[2] = hz / n * XR_SCALE;
    xrHeadValid = true;
  }

  return n;
}

// Forget the recorded head so viewBegin falls back to the body until the
// next posed frame: called on a new map and when the view origin jumps.
export function xrResetHeadOrigin(): void {
  xrHeadValid = false;
}

// Web-only deviation. Copies the head's world position in Quake units, as of
// the previous posed frame, into out and returns true; false outside a
// presenting session or before the first pose. R_SetupFrame uses it where C
// uses the camera (gl_rmain.c R_SetupFrame: r_origin = r_refdef.vieworg).
export function xrGetHeadOrigin(out: Float32Array | number[]): boolean {
  if (xrSessionActive === false || xrHeadValid === false) return false;
  out[0] = xrHeadOrigin[0];
  out[1] = xrHeadOrigin[1];
  out[2] = xrHeadOrigin[2];
  return true;
}

// xrPollInput
//
// Reads controller gamepad state each frame. Called from inCommands().
// Left controller: thumbstick → movement, trigger, squeeze, X, Y
// Right controller: thumbstick → turn, trigger, squeeze, A, B
// (xr-standard mapping: buttons 0 trigger, 1 squeeze, 4/5 face buttons)

function _resetInput() {
  xrInput.moveX = 0;
  xrInput.moveY = 0;
  xrInput.lookX = 0;
  xrInput.lookY = 0;
  xrInput.leftTrigger = 0;
  xrInput.rightTrigger = 0;
  xrInput.leftSqueeze = false;
  xrInput.rightSqueeze = false;
  xrInput.buttonA = false;
  xrInput.buttonB = false;
  xrInput.buttonX = false;
  xrInput.buttonY = false;
}

function _buttonValue(gp: Gamepad, index: number): number {
  const b = gp.buttons[index];
  return b != null ? b.value : 0;
}

function _buttonPressed(gp: Gamepad, index: number): boolean {
  const b = gp.buttons[index];
  return b != null && b.pressed === true;
}

export function xrPollInput(): void {
  _resetInput();

  if (xrSessionActive === false) return;

  const session = _renderer()?.xr.getSession();
  if (session == null) return;

  for (const source of session.inputSources) {
    if (source.gamepad == null) continue;

    const gp = source.gamepad;

    // Thumbstick axes (xr-standard: axes[2]=X, axes[3]=Y)
    // Some controllers use axes[0]/[1] instead
    let sx = 0;
    let sy = 0;

    if (gp.axes.length >= 4) {
      sx = gp.axes[2];
      sy = gp.axes[3];
    } else if (gp.axes.length >= 2) {
      sx = gp.axes[0];
      sy = gp.axes[1];
    }

    if (source.handedness === "left") {
      xrInput.moveX = sx;
      xrInput.moveY = sy;
      xrInput.leftTrigger = _buttonValue(gp, 0);
      xrInput.leftSqueeze = _buttonPressed(gp, 1);
      xrInput.buttonX = _buttonPressed(gp, 4);
      xrInput.buttonY = _buttonPressed(gp, 5);
    } else if (source.handedness === "right") {
      xrInput.lookX = sx;
      xrInput.lookY = sy;
      xrInput.rightTrigger = _buttonValue(gp, 0);
      xrInput.rightSqueeze = _buttonPressed(gp, 1);
      xrInput.buttonA = _buttonPressed(gp, 4);
      xrInput.buttonB = _buttonPressed(gp, 5);
    }
  }
}

// xrUpdateHUD
//
// Points the headset quad at the 2D layer (menu, console, HUD). The 2D pass
// draws it into a render target while a session is presenting (draw2d_pass.ts),
// so there is nothing to upload: the quad only needs the target's texture, and
// a new one when the target's size changed. Called from inCommands(), before
// scrUpdateScreen draws this frame's layer, so the quad shows the previous
// frame's complete 2D drawing.

export function xrUpdateHUD(): void {
  if (xrSessionActive === false || hudMesh == null) return;

  const source = _hudOverride != null ? _hudOverride : vidGetXRHud();
  if (source == null || source.width === 0 || source.height === 0) return;

  const texture = source.texture as THREE.Texture;
  if (
    texture !== hudTexture || source.width !== hudCanvasWidth ||
    source.height !== hudCanvasHeight
  ) {
    hudTexture = texture;
    _setHUDMap(hudMesh.material, texture);

    hudCanvasWidth = source.width;
    hudCanvasHeight = source.height;

    const height = XR_HUD_WIDTH * source.height / source.width;
    // set: _showHUD makes hudOffset with hudMesh
    hudOffset!.makeScale(XR_HUD_WIDTH, height, 1).setPosition(
      0,
      0,
      -XR_HUD_DISTANCE,
    );
  }

  hudMesh.visible = true;
}

/**
 * The quad shows the layer's texture. The target holds what the 2D pass wrote:
 * sRGB bytes, premultiplied by alpha, as Canvas 2D mixed them, rows from the
 * top of the layer (the quad samples it upside down for that). The quad's
 * colour is the straight alpha colour decoded to the working space, as the
 * overlay canvas texture it replaces gave it, and three's output step encodes
 * it again: opaque pixels come out as the bytes went in (checked against the
 * canvas on both renderers), translucent ones as the old quad's did.
 */
function _setHUDMap(material: XRQuadMaterial, map: THREE.Texture): void {
  if (material instanceof MeshBasicNodeMaterial) {
    // the pass wrote the layer top row first: the target is read upside down
    const texel = textureNode(map, uv().flipY());
    const straight = texel.rgb.div(max(texel.a, 1 / 255));
    material.colorNode = colorSpaceToWorking(
      vec4(straight, texel.a),
      THREE.SRGBColorSpace,
    );
    material.needsUpdate = true;
  } else {
    material.map = map;
    material.needsUpdate = true;
  }
}

// xrRenderHUD
//
// Called by the view pass after the world render, while XR is presenting.
// The renderer has sortObjects = false (the BSP order is kept), so a
// renderOrder on a quad in the world scene is ignored, and particles or
// entity meshes added after it draw over it. A second render of a scene
// that holds only the quad puts it on top.
//
// Rendering twice into the XR framebuffer in one frame is safe here because
// video.ts creates the renderer with antialias: false. The XR render target
// then has no samples, so r183's multisample resolve at the end of render()
// (which invalidates the colour attachment) does not run. The HUD scene has
// no background and autoClear is false, so the second render clears nothing.
//
// The HUD scene also holds rPolyBlend's quad, ahead of the HUD quad so it
// draws first (sortObjects is false). xrPolyBlend shows it for one frame.

export function xrRenderHUD(camera: THREE.Camera): void {
  const renderer = _renderer();
  if (xrSessionActive === false || hudMesh == null || renderer === null) {
    return;
  }

  // set: _showHUD makes blendMesh and hudScene with hudMesh
  if (hudMesh.visible === false && blendMesh!.visible === false) return;

  renderer.render(hudScene!, camera);

  // rPolyBlend calls xrPolyBlend again each frame there is a blend
  blendMesh!.visible = false;
}

// xrPolyBlend
//
// R_PolyBlend (gl_rmain.c) for WebXR, called by R_PolyBlend after its
// gl_polyblend and v_blend[ 3 ] checks. GLQuake draws v_blend as a quad in
// eye space, 10 units in front of the eye and 100 units to each side, under
// the view's projection, with blending on and the depth test off. Here that
// quad is head-locked in the HUD scene at the same size in meters, so it
// covers each eye's view out to about 84° from the head's forward
// direction, as GLQuake's covers its view.

const XR_BLEND_DISTANCE = 10 / XR_SCALE;
const XR_BLEND_SIZE = 200 / XR_SCALE;

export function xrPolyBlend(blend: Float32Array | number[]): void {
  if (xrSessionActive === false || blendMesh == null) return;

  // As rPolyBlend: Quake's sRGB palette colour, drawn as is (toneMapped false)
  blendMesh.material.color.setRGB(
    blend[0],
    blend[1],
    blend[2],
    T.SRGBColorSpace,
  );
  blendMesh.material.opacity = blend[3];
  blendMesh.visible = true;
}

// Head-locked: pose the quad from this frame's XR camera, just before it
// is drawn. matrixWorld is set directly, in meters like the XR camera (the
// HUD scene is not scaled by 1/XR_SCALE as the world scene is).
// set: these are the meshes' onBeforeRender, made with them in _showHUD
function _poseHUD() {
  const xrCamera = _renderer()?.xr.getCamera();
  if (xrCamera === undefined) return;
  hudMesh!.matrixWorld.multiplyMatrices(xrCamera.matrixWorld, hudOffset!);
}

function _poseBlend() {
  const xrCamera = _renderer()?.xr.getCamera();
  if (xrCamera === undefined) return;
  blendMesh!.matrixWorld.multiplyMatrices(xrCamera.matrixWorld, blendOffset!);
}

function _showHUD() {
  if (_scene == null) return;

  if (hudMesh == null) {
    hudScene = new T.Scene();
    hudOffset = new T.Matrix4();

    const MaterialCtor = T === THREE ?
      MeshBasicNodeMaterial :
      T.MeshBasicMaterial;
    const material = new MaterialCtor({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    if (MaterialCtor === MeshBasicNodeMaterial) material.lights = false;

    hudMesh = new T.Mesh(new T.PlaneGeometry(1, 1), material);
    hudMesh.frustumCulled = false;
    hudMesh.matrixAutoUpdate = false;
    hudMesh.matrixWorldAutoUpdate = false;
    hudMesh.onBeforeRender = _poseHUD;

    // rPolyBlend's quad (see xrPolyBlend)
    blendOffset = new T.Matrix4();
    blendOffset.makeScale(XR_BLEND_SIZE, XR_BLEND_SIZE, 1).setPosition(
      0,
      0,
      -XR_BLEND_DISTANCE,
    );

    const blendMaterial = new MaterialCtor({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    if (MaterialCtor === MeshBasicNodeMaterial) blendMaterial.lights = false;
    blendMesh = new T.Mesh(
      new T.PlaneGeometry(1, 1),
      blendMaterial,
    );
    blendMesh.frustumCulled = false;
    blendMesh.matrixAutoUpdate = false;
    blendMesh.matrixWorldAutoUpdate = false;
    blendMesh.onBeforeRender = _poseBlend;
  }

  // Hidden until xrUpdateHUD finds a layer. set: blendMesh and hudScene are
  // made with hudMesh, above
  hudMesh.visible = false;
  blendMesh!.visible = false;

  // Draw order is child order: the blend, then the HUD over it
  hudScene!.add(blendMesh!);
  hudScene!.add(hudMesh);
}

function _hideHUD() {
  if (hudMesh == null) return;

  // set: _showHUD makes blendMesh with hudMesh
  if (hudMesh.parent != null) hudMesh.parent.remove(hudMesh);
  if (blendMesh!.parent != null) blendMesh!.parent.remove(blendMesh!);

  // the texture is the render side's; the next session finds it again
  hudTexture = null;
}

// Aim controller

function _pickAimController() {
  aimController = null;

  // Prefer the right hand; otherwise any connected controller
  for (const controller of controllers) {
    if (controller != null && controller.userData.handedness === "right") {
      aimController = controller;
      return;
    }
  }

  for (const controller of controllers) {
    if (controller != null && controller.userData.handedness !== "") {
      aimController = controller;
      return;
    }
  }
}

// xrGetControllerWorldPose
//
// Returns the aim controller's world-space position and quaternion.
// With scene.scale = 1/XR_SCALE, the position is in meters.
// The caller converts to scene-local Quake units by multiplying by XR_SCALE.
//
// Returns false if controller or XR is not available.

export function xrGetControllerWorldPose(
  outPos: THREE.Vector3,
  outQuat: THREE.Quaternion,
): boolean {
  if (xrSessionActive === false) return false;
  if (aimController == null) return false;
  if (xrRig == null) return false;

  // getWorldPosition/getWorldQuaternion call updateWorldMatrix internally
  aimController.getWorldPosition(outPos);
  aimController.getWorldQuaternion(outQuat);

  return true;
}

// xrGetAimAngles
//
// Computes Quake pitch/yaw angles from the controller's aiming direction.
// The controller's world quaternion (which includes the rig's XR→Quake
// rotation) gives us the forward direction in Quake world space.
// We then reverse AngleVectors to get pitch and yaw.
//
// Used by clSendMove to send aim direction to the server so weapons
// fire where the controller points, not where the head looks.
//
// Returns false if XR is not active.

export function xrGetAimAngles(outAngles: Float32Array | number[]): boolean {
  if (xrSessionActive === false) return false;
  if (aimController == null) return false;
  if (xrRig == null) return false;

  // Get controller world quaternion (includes rig rotation = Quake space)
  aimController.getWorldQuaternion(_controllerWorldQuat);

  // Forward direction = quaternion applied to targetRay forward [0, 0, -1]
  _aimForward.set(0, 0, -1).applyQuaternion(_controllerWorldQuat);

  const fx = _aimForward.x;
  const fy = _aimForward.y;
  const fz = _aimForward.z;

  // Reverse of AngleVectors:
  //   forward[0] = cos(pitch) * cos(yaw)
  //   forward[1] = cos(pitch) * sin(yaw)
  //   forward[2] = -sin(pitch)
  outAngles[1] = Math.atan2(fy, fx) * 180 / Math.PI; // YAW
  outAngles[0] = Math.atan2(-fz, Math.sqrt(fx * fx + fy * fy)) * 180 / Math.PI; // PITCH
  outAngles[2] = 0; // ROLL

  return true;
}

// Internal: start a VR session
//
const XR_ENTER_STYLE = `
@media (hover: hover) { #xr-enter:hover:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.12); } }
#xr-enter:active:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.25); }
`;

// Wherever immersive VR is supported, an "ENTER VR" button on the page calls
// requestSession from its click (a user activation). Browsers with
// navigator.xr.offerSession (Quest Browser) also get their own "Enter VR"
// prompt, but that prompt sits in the browser's UI, is easy to miss and is
// gone once dismissed, so the button is shown there too.

const _sessionInit = {
  requiredFeatures: ["local"],
  optionalFeatures: ["local-floor"],
};

let _sessionStarting = false; // _onSessionStarted is setting up a session

function _offerSession() {
  const renderer = _renderer();
  if (
    renderer === null || typeof navigator === "undefined" ||
    !("xr" in navigator) || navigator.xr == null
  ) return;

  // three can't present its WebGPU backend to a session without the "webgpu"
  // feature, so there is no VR to offer on it (video.ts vidChooseWebGL)
  if (renderer.backend?.isWebGPUBackend === true) {
    _explainNoVR(navigator.xr);
    return;
  }

  _createEnterButton();

  if (navigator.xr.offerSession == null) return;

  navigator.xr.offerSession("immersive-vr", _sessionInit)
    .then(_onSessionStarted)
    .catch(function (err: XRError) {
      // Rejected when the user dismisses the offer or another session is active
      console.log("WebXR offerSession failed:", err && err.message);
    });
}

function _explainNoVR(xr: XRSystem) {
  if (xr.isSessionSupported == null) return;
  xr.isSessionSupported("immersive-vr").then(function (supported) {
    if (!supported) return;
    console.warn(
      "VR needs the WebGL2 renderer: set Options > Video > Renderer to " +
        "WebGL2, remove any ?renderer=webgpu, and reload.",
    );
  }).catch(function () {});
}

function _onEnterButtonClick() {
  if (xrSessionActive || _sessionStarting) return;

  // set: the button is only made when navigator.xr is (_offerSession)
  navigator.xr!.requestSession("immersive-vr", _sessionInit)
    .then(_onSessionStarted)
    .catch(function (err: XRError) {
      console.log("WebXR requestSession failed:", err && err.message);
    });
}

function _createEnterButton() {
  if (_enterButton != null || typeof document === "undefined") return;
  // set: only _offerSession calls this, once it has checked navigator.xr
  if (navigator.xr!.isSessionSupported == null) return;

  navigator.xr!.isSessionSupported("immersive-vr").then(function (supported) {
    if (!supported || _enterButton != null) return;

    // Large enough to hit with a controller's laser pointer
    _enterButton = document.createElement("button");
    _enterButton.id = "xr-enter"; // hidden by body.touch-playing (index.html)
    _enterButton.textContent = "ENTER VR";
    _enterButton.style.cssText = `
			position: fixed;
			left: 20px;
			bottom: 20px;
			z-index: 150;
			padding: 14px 28px;
			font-family: sans-serif;
			font-size: 22px;
			font-weight: bold;
			color: #fff;
			background: rgba(0, 0, 0, 0.7);
			border: 2px solid rgba(255, 255, 255, 0.8);
			border-radius: 6px;
			cursor: pointer;
		`;
    if (xrSessionActive) _enterButton.style.display = "none";

    _enterButton.addEventListener("click", _onEnterButtonClick);

    // hover and pressed, which the inline style can't say
    const style = document.createElement("style");
    style.textContent = XR_ENTER_STYLE;
    document.head?.appendChild(style);

    document.body.appendChild(_enterButton);
  }).catch(function () {});
}

async function _onSessionStarted(session: XRSession): Promise<void> {
  // The offer and the button can both produce a session: keep the first
  if (xrSessionActive || _sessionStarting) {
    session.end().catch(function () {});
    return;
  }

  _sessionStarting = true;

  // Prefer a floor-level origin so the real floor matches the Quake floor
  let floor = false;

  try {
    await session.requestReferenceSpace("local-floor");
    floor = true;
  } catch {
    // 'local-floor' not granted: use 'local' (origin at the starting head position)
  }

  const renderer = _renderer(); // after the wait, which may outlive a renderer
  try {
    if (renderer === null) throw new Error("no renderer");
    renderer.xr.setReferenceSpaceType(floor ? "local-floor" : "local");
    // set: sessions are only offered once xrInit has made the rig
    xrOffset!.position.set(0, floor ? -XR_FLOOR_TO_EYE / XR_SCALE : 0, 0);
    // before setSession: three makes the headset's buffers from it
    vidSetCanvasOutput(renderer, true);
    await renderer.xr.setSession(session);
  } catch (err) {
    console.log(
      "WebXR session setup failed:",
      err instanceof Error ? err.message : String(err),
    );
    session.end().catch(function () {});
    if (!xrSessionActive && renderer !== null) {
      vidSetCanvasOutput(renderer, false);
      _offerSession();
    }
  } finally {
    _sessionStarting = false;
  }
}

export const webxrDriver: XRDriver = {
  isXRActive,
  getXRRig,
  xrGetControllerWorldPose,
  xrGetHeadOrigin,
  xrGetAimAngles,
  xrPolyBlend,
  xrRenderHUD,
  xrResetHeadOrigin,
  xrSetCamera,
  xrSetupFrusta,
};
