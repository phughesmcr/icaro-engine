// Origin: Icaro; WinQuake/gl_rsurf.c; Ironwail Quake/gl_shaders.h
// The light of a lit surface, as shader nodes: its lightmap's styles and the
// dynamic lights, with the uniforms they read (surfaces.ts draws with them).

// @ts-types="npm:@types/three@0.187.0"
import * as THREE from "three";
// @ts-types="npm:@types/three@0.187.0/webgpu"
import type { Node, UniformArrayNode } from "three/webgpu";
// @ts-types="npm:@types/three@0.187.0/tsl"
import {
  abs,
  attribute,
  bitAnd,
  bitOr,
  Break,
  clamp,
  cross,
  dFdx,
  dFdy,
  dot,
  float,
  floor,
  Fn,
  If,
  int,
  ivec3,
  length,
  log2,
  Loop,
  max,
  min,
  normalize,
  positionView,
  positionWorld,
  renderGroup,
  select,
  shiftLeft,
  shiftRight,
  texture,
  texture3D,
  uint,
  uniform,
  uniformArray,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { MAX_DLIGHTS } from "../../sim/limits.ts";
import {
  CLUSTER_X,
  CLUSTER_Y,
  CLUSTER_Z,
  DLIGHT_CLUSTERS,
} from "../shared/dlight_clusters.ts";
import type { FloatNode, FloatUniform, TexNode, Vec3Node } from "./nodes.ts";

export const _uLightmapOnly: FloatUniform = uniform(0).setGroup(renderGroup);
const _uLightmapScale: FloatUniform = uniform(1).setGroup(renderGroup);

export function glSetLightmapOnly(value: number): void {
  _uLightmapOnly.value = value;
}

export function glSetLightmapScale(value: number): void {
  _uLightmapScale.value = value;
}

// Lightmaps
//
// A lightmap block holds each surface's samples by style, and the fragment
// shader combines them with the styles' current values, so an animated or
// interpolated lightstyle rebuilds and uploads nothing (Ironwail gl_shaders.h
// world shader at 3fa96fe; r_brush.c GL_FillSurfaceLightmap). Dynamic lights
// are added on the CPU, into a plane of their own (lightmap.ts), or with
// r_dlightpixel per pixel in the same shader, from the lights listed in
// _pixelState and the clusters (dlight_clusters.ts), the plane then only
// holding, as 32 bits a luxel, which lights may reach the surface.
//
// Planes are RGBA textures (or texture arrays) of the same layout:
// - mono lighting: one plane, r g b a the samples of the surface's styles[0..3]
// - coloured (.lit), a surface with 1 or 2 styles: plane k's rgb is the RGB of
//   its style k
// - coloured, 3 or 4 styles: plane c's r g b a are channel c (r, g, b) of
//   styles[0..3], Ironwail's transposed layout, so it takes 3 fetches, not 4
//
// Deliberate deviation from QuakeSpasm r_brush.c R_BuildLightMap: it floors and
// clamps each luxel to a byte before GL filters them; here the samples are
// filtered, summed and then clamped, as in Ironwail.

/** The textures of one lightmap block, or of one array of blocks. */
export interface LightmapTextures {
  /** one byte a sample (no model has a .lit) */
  mono: boolean;
  /** the style planes: 1 when mono, else 1 to 3 */
  styles: THREE.Texture[];
  /**
   * the dynamic lights' plane: their light, already scaled (or with
   * r_dlightpixel a mask of the lights that may reach each luxel's surface);
   * null without one
   */
  dlight: THREE.Texture | null;
}

// d_lightstylevalue / 256 (or / 128 without gl_overbright), as Ironwail's
// lightstyle buffer; 255 (no style) is 0. In the render group: set once a
// frame, whatever the number of materials.
const _lightstyleValues: number[] = new Array(256).fill(264 / 256);
_lightstyleValues[255] = 0;
const _uLightstyles = uniformArray<"float">(_lightstyleValues, "float")
  .setGroup(renderGroup);
// > 0: every luxel has this light (r_fullbright, a world without light data)
const _uFullLight: FloatUniform = uniform(0).setGroup(renderGroup);
// > 0: a surface drawn this frame has dynamic light in the dlight plane
const _uDynamicLightmaps: FloatUniform = uniform(0).setGroup(renderGroup);

/** Sets the styles' values from dLightStyleValue, each over divisor. */
export function glSetLightstyles(
  values: ArrayLike<number>,
  divisor: number,
): void {
  for (let i = 0; i < 255; i++) _lightstyleValues[i] = values[i] / divisor;
}

export function glGetLightstyle(style: number): number {
  return _lightstyleValues[style];
}

export function glSetFullLight(value: number): void {
  _uFullLight.value = value;
}

export function glGetFullLight(): number {
  return _uFullLight.value;
}

export function glSetDynamicLightmaps(active: boolean): void {
  _uDynamicLightmaps.value = active ? 1 : 0;
}

export function glGetDynamicLightmaps(): boolean {
  return _uDynamicLightmaps.value > 0;
}

// r_dlightpixel: the dynamic lights are added per pixel in the world's shader,
// as Ironwail's world fragment shader adds them (Quake/gl_shaders.h at
// d5979e2; its lights are in a buffer, here a uniform array: two vec4 a light
// slot, origin and radius, then colour and minlight). The frustum's clusters
// say which slots may reach a pixel (an RG32UI 3D texture,
// shared/dlight_clusters.ts); the surface's own bits in the dlight plane say
// which may reach its surface (rMarkLights, with r_dlightpvs). Off, the
// default, the dlight plane holds the light itself (the CPU adds it per
// luxel) and none of this is made: the state below is made at its first use,
// by a shader built for it or the first lights set.
let _dlightPixel = false;

/**
 * Which way the world's materials made from now on add dynamic light: per
 * pixel (r_dlightpixel; the dlight plane is a mask) or from the plane. The
 * front-end builds the map again when it changes, so every material is made
 * for one or the other.
 */
export function glSetDynamicLightMode(pixel: boolean): void {
  _dlightPixel = pixel;
}

export function glGetDynamicLightMode(): boolean {
  return _dlightPixel;
}

const _vec2Uniform = (x: number, y: number) =>
  uniform(new THREE.Vector2(x, y)).setGroup(renderGroup);

interface PixelLights {
  values: THREE.Vector4[];
  lights: UniformArrayNode<"vec4">;
  clusters: THREE.Data3DTexture;
  /** > 0: the clusters are for this view; else every light is tried at every pixel */
  on: FloatUniform;
  /** Quake units to a world position's own: XR_SCALE in XR, where the scene is in metres, else 1 */
  scale: FloatUniform;
  /** the view's projection x and y scales */
  proj: ReturnType<typeof _vec2Uniform>;
  /** the depth slices: log2(depth) * scale + bias */
  z: ReturnType<typeof _vec2Uniform>;
}

let _pixelLights: PixelLights | null = null;

function _pixelState(): PixelLights {
  if (_pixelLights !== null) return _pixelLights;
  const values: THREE.Vector4[] = [];
  for (let i = 0; i < MAX_DLIGHTS * 2; i++) values.push(new THREE.Vector4());
  const clusters = new THREE.Data3DTexture(
    new Uint32Array(DLIGHT_CLUSTERS * 2),
    CLUSTER_X,
    CLUSTER_Y,
    CLUSTER_Z,
  );
  clusters.format = THREE.RGIntegerFormat;
  clusters.type = THREE.UnsignedIntType;
  clusters.minFilter = THREE.NearestFilter;
  clusters.magFilter = THREE.NearestFilter;
  clusters.generateMipmaps = false;
  clusters.unpackAlignment = 1;
  clusters.needsUpdate = true;
  _pixelLights = {
    values,
    lights: uniformArray<"vec4">(values, "vec4").setGroup(renderGroup),
    clusters,
    on: uniform(0).setGroup(renderGroup),
    scale: uniform(1).setGroup(renderGroup),
    proj: _vec2Uniform(1, 1),
    z: _vec2Uniform(1, 0),
  };
  return _pixelLights;
}

/**
 * Sets the lights the world's shaders add (`data`, shared/dlight_clusters.ts
 * DlightList) before a view is drawn, with the clusters of its frustum when
 * the view's projection is the plain perspective one `projX` and `projY`
 * give, else `clusters` is null and every light is tried at every pixel.
 * `units` is how many Quake units a unit of the scene is: 1, or XR_SCALE
 * while the scene is in metres. Only with r_dlightpixel on.
 */
export function glSetDynamicLights(
  data: Float32Array,
  clusters: Uint32Array | null,
  projX: number,
  projY: number,
  zScale: number,
  zBias: number,
  units = 1,
): void {
  const state = _pixelState();
  state.scale.value = units;
  for (let i = 0; i < MAX_DLIGHTS * 2; i++) {
    state.values[i].fromArray(data, i * 4);
  }
  if (clusters === null) {
    state.on.value = 0;
    return;
  }
  (state.clusters.image.data as Uint32Array).set(clusters);
  state.clusters.needsUpdate = true;
  state.proj.value.set(projX, projY);
  state.z.value.set(zScale, zBias);
  state.on.value = 1;
}

/**
 * Whether the next draw reads the clusters (glSetDynamicLights). A pass from
 * another camera than the view's (a mirror's) turns them off while it draws.
 */
export function glDlightGrid(): boolean {
  return _pixelLights !== null && _pixelLights.on.value > 0;
}

export function glSetDlightGrid(on: boolean): void {
  if (_pixelLights !== null) _pixelLights.on.value = on ? 1 : 0;
}

/** The texel of the clusters texture at x, y, z: the two words of its mask. */
function _clusterWords(
  x: Node<"int">,
  y: Node<"int">,
  z: Node<"int">,
): { x: Node<"uint">; y: Node<"uint"> } {
  // an integer texture: the node's type is uvec4, whatever TSL's types say
  return texture3D(_pixelState().clusters, ivec3(x, y, z)).setSampler(false)
    .level(int(0)) as unknown as { x: Node<"uint">; y: Node<"uint"> };
}

/**
 * The light the dynamic lights add at a pixel of the world: Ironwail's loop
 * over the lights of the pixel's cluster. `pos` is the pixel's position in
 * Quake units and `plane` the surface's plane from the derivatives of it,
 * taken before any branch that isn't uniform (WGSL allows no derivatives in
 * one). `surface` is the 32-bit mask of lights that may reach the surface; a
 * surface none may reach skips the cluster fetch and the loops.
 *
 * The per-light term is R_AddDynamicLights' (radius cut by the plane
 * distance, the impact point on the plane, minlight), but per pixel and by
 * true distance, with Ironwail's 16-unit soft edge, which WinQuake has not.
 * @see Ironwail Quake/gl_shaders.h world_fragment_shader (light clusters)
 * @see WinQuake/gl_rsurf.c R_AddDynamicLights
 */
function _dynamicLightNode(
  pos: Node<"vec3">,
  plane: Node<"vec4">,
  surface: Node<"uint">,
): Node<"vec3"> {
  const pixel = _pixelState();
  const total = vec3(0.0).toVar();
  const normal = plane.xyz;

  const visit = (mask: Node<"uint">, first: number) => {
    Loop(32, ({ i }) => {
      If(mask.equal(uint(0)), () => {
        Break();
      });
      If(bitAnd(mask, uint(1)).equal(uint(1)), () => {
        const at = int(i).add(first).mul(2);
        const a = pixel.lights.element(at), b = pixel.lights.element(at.add(1));
        const dist = dot(a.xyz, normal).sub(plane.w);
        const rad = a.w.sub(abs(dist)).toVar();
        // a light the surface is too far from, or that is brighter than
        // minlight everywhere, adds nothing
        If(rad.greaterThanEqual(b.w), () => {
          const local = a.xyz.sub(normal.mul(dist));
          const fade = rad.sub(b.w);
          const d = length(pos.sub(local));
          total.addAssign(
            clamp(fade.sub(d).div(16.0), 0.0, 1.0)
              .mul(max(rad.sub(d), 0.0).div(256.0))
              .mul(b.xyz),
          );
        });
      });
      mask.assign(shiftRight(mask, uint(1)));
    });
  };

  If(surface.notEqual(uint(0)), () => {
    // the cluster: x and y from the pixel's place on screen (the same
    // projection the builder used), z from its depth
    const depth = positionView.z.negate();
    const ndc = vec2(
      pixel.proj.x.mul(positionView.x),
      pixel.proj.y.mul(positionView.y),
    ).div(depth);
    const tile = floor(ndc.mul(0.5).add(0.5).mul(vec2(CLUSTER_X, CLUSTER_Y)));
    const slice = floor(log2(depth).mul(pixel.z.x).add(pixel.z.y));
    const words = _clusterWords(
      int(clamp(tile.x, 0.0, CLUSTER_X - 1)),
      int(clamp(tile.y, 0.0, CLUSTER_Y - 1)),
      int(clamp(slice, 0.0, CLUSTER_Z - 1)),
    );
    const every = uint(0xffffffff);
    const word = (n: 0 | 1) =>
      bitAnd(
        select(pixel.on.greaterThan(0.0), n === 0 ? words.x : words.y, every),
        surface,
      ).toVar();
    visit(word(0), 0);
    visit(word(1), 32);
  });
  return total;
}

/**
 * The light of a lit fragment at uv1, times the gl_overbright scale. The
 * geometry carries lmStyles (the surface's four style bytes, normalized);
 * layer is the block's layer when the textures are arrays. Fetches inside a
 * branch name level 0 (a lightmap has no other): WGSL allows no derivatives
 * there.
 */
export function _quakeLightNode(
  lightmap: LightmapTextures,
  layer: Node<"int"> | null,
): { light: Vec3Node; planes: TexNode[]; dlight: TexNode | null } {
  const lmUv = uv(1);
  const planes = lightmap.styles.map((t) => {
    const node: TexNode = texture(t, lmUv);
    return layer !== null ? node.depth(layer) : node;
  });
  const sample = (node: TexNode): TexNode => node.level(int(0));

  // 0.5 over the byte, for int()
  const styles = attribute("lmStyles", "vec4").mul(255.0).add(0.5);
  const value = (style: FloatNode): FloatNode =>
    _uLightstyles.element(int(style)).x;
  const scales = varying(vec4(
    value(styles.x),
    value(styles.y),
    value(styles.z),
    value(styles.w),
  ));
  // 0: one style, 1: two, 2: three or four (the transposed layout)
  const kind = !lightmap.mono && planes.length > 1 ?
    varying(int(select(
      styles.z.lessThan(255.0),
      int(2),
      select(styles.y.lessThan(255.0), int(1), int(0)),
    ))) :
    null;
  const dlight = lightmap.dlight === null ? null : (
    layer !== null ?
      texture(lightmap.dlight, lmUv).depth(layer) :
      texture(lightmap.dlight, lmUv)
  );

  const light = Fn(() => {
    const sum = vec3(0.0).toVar();
    if (lightmap.mono) {
      sum.assign(vec3(dot(sample(planes[0]), scales)));
    } else if (kind === null) {
      sum.assign(sample(planes[0]).rgb.mul(scales.x));
    } else {
      const two = () => {
        sum.assign(
          sample(planes[0]).rgb.mul(scales.x)
            .add(sample(planes[1]).rgb.mul(scales.y)),
        );
      };
      const first = If(kind.equal(int(0)), () => {
        sum.assign(sample(planes[0]).rgb.mul(scales.x));
      });
      if (planes.length === 2) {
        first.Else(two);
      } else {
        first.ElseIf(kind.equal(int(1)), two).Else(() => {
          sum.assign(vec3(
            dot(sample(planes[0]), scales),
            dot(sample(planes[1]), scales),
            dot(sample(planes[2]), scales),
          ));
        });
      }
    }
    if (dlight !== null && !_dlightPixel) {
      If(_uDynamicLightmaps.greaterThan(0.0), () => {
        sum.addAssign(sample(dlight).rgb);
      });
    } else if (dlight !== null) {
      // a uniform branch: with no light listed the pixel pays nothing, and
      // the derivatives (which need every pixel of the quad) are allowed
      If(_uDynamicLightmaps.greaterThan(0.0), () => {
        // in Quake units: the scene is in metres in XR
        const pos = positionWorld.mul(_pixelState().scale).toVar();
        const dx = dFdx(pos).toVar(), dy = dFdy(pos).toVar();
        const normal = normalize(cross(dx, dy)).toVar();
        const plane = vec4(normal, dot(pos, normal)).toVar();
        // the plane's four bytes are a 32-bit mask, little-endian
        const bytes = sample(dlight).mul(255.0).add(0.5);
        const byte = (c: FloatNode, shift: number) =>
          shiftLeft(uint(floor(c)), uint(shift));
        const surface = bitOr(
          bitOr(byte(bytes.x, 0), byte(bytes.y, 8)),
          bitOr(byte(bytes.z, 16), byte(bytes.w, 24)),
        );
        // the lights are in 1/256 units of the lightmap's 8.8 light, and
        // gl_overbright 0 has no doubling after the clamp
        const dynamic = _dynamicLightNode(pos, plane, surface).mul(
          float(2.0).div(_uLightmapScale),
        );
        // as Ironwail adds it: up to full light, and (a negative colour, from
        // QuakeC) never taking the lightmap's own light away
        sum.addAssign(max(min(dynamic, vec3(1.0).sub(sum)), 0.0));
      });
    }
    return select(
      _uFullLight.greaterThan(0.0),
      vec3(_uFullLight),
      min(sum, vec3(1.0)),
    );
  })();

  return { light: light.mul(_uLightmapScale), planes, dlight };
}
