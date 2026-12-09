// The npc game's models and sound: progs/npc.mdl (a dwarf with a walk cycle),
// progs/button.mdl (a wall button, up and pressed) and sound/npc/tune.wav (what
// the button plays). GPL-2.0-or-later, written for Icaro. Run from the
// repository root:
//
//   deno run --allow-write=games/npc/build games/npc/gen/assets.js games/npc/build
//
// Plain JavaScript with + - * / and comparisons only, so the files are the
// same bytes on every platform. Every face of every box is one flat colour of
// the palette (a 64 x 64 skin of 8 x 8 tiles), so the models are low poly and
// need no painting.

import { WAV_RATE, Wav_Write } from "../../../tools/formats/wav.js";

const MDL_IDENT = 0x4f504449;
const MDL_VERSION = 6;
const SKIN_SIZE = 64;
const TILE = 8;

/** Corner (a, b, c) of a box is index a * 4 + b * 2 + c; a, b, c pick hi or lo. */
const FACES = [
  [4, 6, 7, 5], // +x
  [0, 1, 3, 2], // -x
  [2, 3, 7, 6], // +y
  [0, 4, 5, 1], // -y
  [1, 5, 7, 3], // +z
  [0, 2, 6, 4], // -z
];

/** The engine's normal table (anorm_dots) index closest to each face normal */
const FACE_NORMALS = [52, 143, 32, 104, 5, 84];

// Palette rows, as base/gen/player_mdl.js names them
const FLESH = 123;
const FLESH_DARK = 121;
const TUNIC = 210;
const TROUSERS = 84;
const BEARD = 194;
const IRON = 8;
const IRON_DARK = 4;
const RED = 251;

/**
 * A box: lo and hi corners, a colour per face (one number for all six), and
 * pose(frame) giving how far its top (c = 1) and bottom (c = 0) corners are
 * moved in that frame, so a leg can swing from the hip.
 */
function box(lo, hi, color, pose) {
  return {
    lo,
    hi,
    color,
    pose: pose ?? (() => ({ top: [0, 0, 0], bottom: [0, 0, 0] })),
  };
}

function corners(b, frame) {
  const p = b.pose(frame);
  const out = [];
  for (let a = 0; a < 2; a++) {
    for (let bb = 0; bb < 2; bb++) {
      for (let c = 0; c < 2; c++) {
        const off = c === 1 ? p.top : p.bottom;
        out.push([
          (a === 1 ? b.hi[0] : b.lo[0]) + off[0],
          (bb === 1 ? b.hi[1] : b.lo[1]) + off[1],
          (c === 1 ? b.hi[2] : b.lo[2]) + off[2],
        ]);
      }
    }
  }
  return out;
}

/**
 * Builds a version 6 alias model from boxes and frame names. `scale` is model
 * units per byte and `origin` the position of byte (0, 0, 0).
 */
function buildMdl(boxes, frameNames, scale, origin, radius) {
  const skin = new Uint8Array(SKIN_SIZE * SKIN_SIZE).fill(0);
  const verts = [];
  const tris = [];
  const perRow = SKIN_SIZE / TILE;
  let tile = 0;
  for (const [boxIndex, b] of boxes.entries()) {
    for (const [faceIndex, face] of FACES.entries()) {
      if (tile >= perRow * perRow) throw new Error("npc assets: skin is full");
      const tx = (tile % perRow) * TILE;
      const ty = Math.floor(tile / perRow) * TILE;
      const colors = Array.isArray(b.color) ?
        b.color :
        [b.color, b.color, b.color, b.color, b.color, b.color];
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          skin[(ty + y) * SKIN_SIZE + tx + x] = colors[faceIndex];
        }
      }
      const first = verts.length;
      for (const corner of face) {
        verts.push({
          s: tx + 4,
          t: ty + 4,
          normal: FACE_NORMALS[faceIndex],
          box: boxIndex,
          corner,
        });
      }
      tris.push([first, first + 3, first + 2], [first, first + 2, first + 1]);
      tile++;
    }
  }

  const numverts = verts.length;
  const numtris = tris.length;
  const numframes = frameNames.length;
  const frameBytes = 4 + 4 + 4 + 16 + numverts * 4;
  const size = 84 + 4 + SKIN_SIZE * SKIN_SIZE + numverts * 12 + numtris * 16 +
    numframes * frameBytes;
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  v.setInt32(0, MDL_IDENT, true);
  v.setInt32(4, MDL_VERSION, true);
  for (let i = 0; i < 3; i++) {
    v.setFloat32(8 + i * 4, scale, true);
    v.setFloat32(20 + i * 4, origin[i], true);
  }
  v.setFloat32(32, radius, true);
  v.setFloat32(44, 22, true);
  v.setInt32(48, 1, true);
  v.setInt32(52, SKIN_SIZE, true);
  v.setInt32(56, SKIN_SIZE, true);
  v.setInt32(60, numverts, true);
  v.setInt32(64, numtris, true);
  v.setInt32(68, numframes, true);
  let o = 84;
  v.setInt32(o, 0, true);
  out.set(skin, o + 4);
  o += 4 + skin.length;
  for (const vert of verts) {
    v.setInt32(o + 4, vert.s, true);
    v.setInt32(o + 8, vert.t, true);
    o += 12;
  }
  for (const [a, b, c] of tris) {
    v.setInt32(o, 1, true);
    v.setInt32(o + 4, a, true);
    v.setInt32(o + 8, b, true);
    v.setInt32(o + 12, c, true);
    o += 16;
  }
  for (const [frame, name] of frameNames.entries()) {
    v.setInt32(o, 0, true);
    o += 4;
    const cache = boxes.map((b) => corners(b, frame));
    const bytes = verts.map((vert) => {
      const p = cache[vert.box][vert.corner];
      const q = p.map((value, axis) => {
        const byte = Math.round((value - origin[axis]) / scale);
        if (byte < 0 || byte > 255) {
          throw new Error("npc assets: a vertex is out of range");
        }
        return byte;
      });
      return [q[0], q[1], q[2], vert.normal];
    });
    const min = [255, 255, 255];
    const max = [0, 0, 0];
    for (const b of bytes) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], b[k]);
        max[k] = Math.max(max[k], b[k]);
      }
    }
    for (let k = 0; k < 3; k++) {
      out[o + k] = min[k];
      out[o + 4 + k] = max[k];
    }
    o += 8;
    for (let i = 0; i < name.length; i++) out[o + i] = name.charCodeAt(i);
    o += 16;
    for (const b of bytes) {
      out.set(b, o);
      o += 4;
    }
  }
  if (o !== size) throw new Error("npc assets: size " + o + " != " + size);
  return out;
}

/** Frame 0 stands; frames 1 to 4 are a walk cycle, forward along +x. */
export const NPC_FRAMES = ["stand", "walk1", "walk2", "walk3", "walk4"];
const SWING = [0, 6, 0, -6, 0]; // how far the left leg's foot is forward
const SWING_R = [0, -6, 0, 6, 0];
const BOB = [0, 0, 1, 0, 1];

function legPose(table) {
  return (f) => ({ top: [0, 0, 0], bottom: [table[f], 0, 0] });
}

function armPose(table) {
  return (f) => ({ top: [0, 0, 0], bottom: [-table[f] / 1.5, 0, 0] });
}

function bobPose(f) {
  return { top: [0, 0, BOB[f]], bottom: [0, 0, BOB[f]] };
}

export function NpcMdl_Build() {
  const boxes = [
    box([-4, 1, -24], [4, 9, -8], TROUSERS, legPose(SWING)),
    box([-4, -9, -24], [4, -1, -8], TROUSERS, legPose(SWING_R)),
    box([-5, -10, -8], [5, 10, 10], TUNIC, bobPose),
    box([-3, 10, -6], [3, 14, 8], FLESH, armPose(SWING_R)),
    box([-3, -14, -6], [3, -10, 8], FLESH, armPose(SWING)),
    box([-6, -6, 10], [6, 6, 22], FLESH, bobPose),
    box([6, -5, 2], [9, 5, 13], BEARD, bobPose),
    box([6, -2, 14], [8, 2, 18], FLESH_DARK, bobPose),
    box([-7, -7, 22], [7, 7, 27], IRON, bobPose),
    box([-1, -9, 24], [1, 9, 26], IRON_DARK, bobPose),
  ];
  return buildMdl(boxes, NPC_FRAMES, 0.25, [-32, -32, -24], 40);
}

/** The wall button: its plate against the wall at +y and a red cap, up or pressed. */
export const BUTTON_FRAMES = ["up", "pressed"];

export function ButtonMdl_Build() {
  // pressed, the cap sinks 4 units into the plate
  const press = (f) => ({
    top: [0, f === 1 ? 4 : 0, 0],
    bottom: [0, f === 1 ? 4 : 0, 0],
  });
  const boxes = [
    box([-12, 8, -12], [12, 12, 12], IRON_DARK),
    box([-7, 0, -7], [7, 8, 7], RED, press),
  ];
  return buildMdl(boxes, BUTTON_FRAMES, 0.25, [-32, -32, -32], 24);
}

/** A short rising tune: 8-bit square waves, with integer period arithmetic. */
export function TuneWav_Build() {
  const notes = [[262, 0.16], [330, 0.16], [392, 0.16], [523, 0.34]];
  const samples = [];
  for (const [hz, seconds] of notes) {
    const count = Math.floor(seconds * WAV_RATE);
    const half = Math.floor(WAV_RATE / hz / 2);
    for (let i = 0; i < count; i++) {
      const fade = i > count - 200 ? (count - i) / 200 : 1;
      const level = Math.floor(
        Math.floor(i / half) % 2 === 0 ? 40 * fade : -40 * fade,
      );
      samples.push(128 + level);
    }
    for (let i = 0; i < 300; i++) samples.push(128);
  }
  return Wav_Write(new Uint8Array(samples));
}

if (import.meta.main) {
  const dir = Deno.args[0];
  if (dir === undefined) throw new Error("usage: assets.js <build folder>");
  await Deno.mkdir(dir + "/progs", { recursive: true });
  await Deno.mkdir(dir + "/sound/npc", { recursive: true });
  await Deno.writeFile(dir + "/progs/npc.mdl", NpcMdl_Build());
  await Deno.writeFile(dir + "/progs/button.mdl", ButtonMdl_Build());
  await Deno.writeFile(dir + "/sound/npc/tune.wav", TuneWav_Build());
}
