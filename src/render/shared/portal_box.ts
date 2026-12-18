// Origin: Icaro
// A portal's surface while the view's eye is in its hole. The surface is flush
// with the wall, so an eye less than the camera's near plane from it, which
// only a hole lets a player reach, would see both clipped away and nothing in
// their place for a frame or more. Then the surface is drawn as a box reaching
// behind the plane as well: the portal's image is sampled where the view sees
// it, so whatever the depth of the face it lands on, a ray through the hole
// shows the far side.

/** The near plane of a view's camera, in world units (scene_passes.ts). */
export const VIEW_NEAR = 4;

/** What a portal surface is: an oriented sprite's quad. */
export interface PortalQuad {
  origin: ArrayLike<number>;
  right: ArrayLike<number>;
  up: ArrayLike<number>;
  /** The frame's left, right, up and down edges, already scaled. */
  left: number;
  rightEdge: number;
  top: number;
  bottom: number;
}

/**
 * How far behind its plane the portal surface q has to reach for an eye at
 * `eye`, a view whose half-angles have tangents tanX and tanY: 0 while the eye
 * isn't in front of the hole within that reach. The reach is the distance to
 * the near plane's corners, plus a unit: a point of the frustum that far from
 * the eye is past the near plane whichever way the view looks.
 */
export function portalBoxDepth(
  eye: ArrayLike<number>,
  q: PortalQuad,
  tanX: number,
  tanY: number,
): number {
  const reach = VIEW_NEAR * Math.sqrt(1 + tanX * tanX + tanY * tanY) + 1;
  const o = q.origin, r = q.right, u = q.up;
  const dx = eye[0] - o[0], dy = eye[1] - o[1], dz = eye[2] - o[2];
  // forward = up x right
  const fx = u[1] * r[2] - u[2] * r[1];
  const fy = u[2] * r[0] - u[0] * r[2];
  const fz = u[0] * r[1] - u[1] * r[0];
  const front = dx * fx + dy * fy + dz * fz;
  if (front < 0 || front >= reach) return 0;
  const side = dx * r[0] + dy * r[1] + dz * r[2];
  const height = dx * u[0] + dy * u[1] + dz * u[2];
  if (side < q.left || side > q.rightEdge) return 0;
  if (height < q.bottom || height > q.top) return 0;
  return reach;
}

/**
 * Fills out with the box's eight corners, 3 floats each: the quad's four
 * (left-bottom, right-bottom, right-top, left-top, as the sprite's quad winds),
 * then the same four `depth` behind them.
 */
export function portalBoxCorners(
  out: Float32Array,
  q: PortalQuad,
  depth: number,
): void {
  const o = q.origin, r = q.right, u = q.up;
  const fx = u[1] * r[2] - u[2] * r[1];
  const fy = u[2] * r[0] - u[0] * r[2];
  const fz = u[0] * r[1] - u[1] * r[0];
  for (let k = 0; k < 4; k++) {
    const s = k === 0 || k === 3 ? q.left : q.rightEdge;
    const h = k < 2 ? q.bottom : q.top;
    for (let i = 0; i < 3; i++) out[k * 3 + i] = o[i] + r[i] * s + u[i] * h;
    out[12 + k * 3] = out[k * 3] - fx * depth;
    out[13 + k * 3] = out[k * 3 + 1] - fy * depth;
    out[14 + k * 3] = out[k * 3 + 2] - fz * depth;
  }
}

/** The box's back and four sides, as triangles of portalBoxCorners' corners. */
export const PORTAL_BOX_INDEX: readonly number[] = [
  4,
  5,
  6,
  4,
  6,
  7, // back
  0,
  1,
  5,
  0,
  5,
  4, // bottom
  1,
  2,
  6,
  1,
  6,
  5, // right
  2,
  3,
  7,
  2,
  7,
  6, // top
  3,
  0,
  4,
  3,
  4,
  7, // left
];
