// The portal's surface: an oriented sprite (SPR_ORIENTED) of two frames, one a
// colour, each a square PORTAL_SPRITE_SIZE texels across, so that at scale 1
// it is the hole of a portal's .impulse (portal.qc's PORTAL_SIZE). The
// renderer draws the far side over its opaque texels; where it draws none,
// the sprite shows as it is: a bright rim round a darker fill. The rim is drawn
// over the far side too (render/portal_pass.ts reads its band from the frame's
// edges, the glow fading inward), so open portals keep a border in their
// colour; RIM and GLOW are that band's widths. Its rings are
// the same under either flip, so the sprite's right and up can't turn it.
// The contract is in docs/wiki/quakec.md#portals.

/** The sprite's name in the pak, as portal.qc precaches it */
export const PORTAL_SPRITE_NAME = "progs/portal.spr";

/** Texels across a frame: portal.qc's PORTAL_SIZE, at scale 1 */
export const PORTAL_SPRITE_SIZE = 128;

const SPR_ORIENTED = 3;
const SPRITE_VERSION = 1;
const SPR_SINGLE = 0;
const ST_SYNC = 0;
const CORE = 2; // texels of the rim's bright outer line
const RIM = 6; // texels of rim, the core included
const GLOW = 8; // texels of glow inside the rim

// palette indices (content/base/gfx/palette.lmp), none 255, which is
// transparent: the first colour yellow, the second violet
const COLOURS = [
  { core: 252, rim: 243, glow: 242, fill: 241 },
  { core: 144, rim: 145, glow: 146, fill: 147 },
];

/** Returns the sprite's bytes */
export function PortalSprite_Build(): Uint8Array {
  const n = PORTAL_SPRITE_SIZE;
  const frameBytes = 4 + 16 + n * n;
  const bytes = new Uint8Array(36 + COLOURS.length * frameBytes);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, 0x49); // IDSP
  view.setUint8(1, 0x44);
  view.setUint8(2, 0x53);
  view.setUint8(3, 0x50);
  view.setInt32(4, SPRITE_VERSION, true);
  view.setInt32(8, SPR_ORIENTED, true);
  view.setFloat32(12, Math.hypot(n / 2, n / 2), true); // boundingradius
  view.setInt32(16, n, true); // maxwidth
  view.setInt32(20, n, true); // maxheight
  view.setInt32(24, COLOURS.length, true);
  view.setFloat32(28, 0, true); // beamlength
  view.setInt32(32, ST_SYNC, true);
  let pos = 36;
  for (const { core, rim, glow, fill } of COLOURS) {
    view.setInt32(pos, SPR_SINGLE, true);
    // its origin: the frame's top left, so the sprite's centre is the hole's
    view.setInt32(pos + 4, -n / 2, true);
    view.setInt32(pos + 8, n / 2, true);
    view.setInt32(pos + 12, n, true);
    view.setInt32(pos + 16, n, true);
    pos += 20;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const edge = Math.min(x, y, n - 1 - x, n - 1 - y);
        bytes[pos++] = edge < CORE ?
          core :
          edge < RIM ?
          rim :
          edge < RIM + GLOW / 2 ?
          glow :
          fill;
      }
    }
  }
  return bytes;
}
