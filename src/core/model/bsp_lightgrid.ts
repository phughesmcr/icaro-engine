/**
 * The BSPX `LIGHTGRID_OCTREE` lump of ericw-tools: light samples on a grid
 * through the map's volume, in an octree that leaves solid space out. Entities
 * are lit from the samples around them instead of from the floor below.
 *
 * Pure module: parses into typed arrays and samples them.
 *
 * Origin: Quakespasm-Spiked Quake/gl_rlight.c
 *
 * @module
 */

/** A child index with this bit set is a leaf. */
const LGNODE_LEAF = 0x80000000;
/** A child index with this bit set has no samples. */
const LGNODE_MISSING = 0x40000000;

/** Bytes of a node in the lump: mid[3] and child[8]. */
const NODE_BYTES = 44;
/** Bytes of a leaf before its samples: mins[3] and size[3]. */
const LEAF_BYTES = 24;
/** Light styles kept per sample (C's `map[4]`). */
const SAMPLE_STYLES = 4;
/** Bytes per stored sample: style, r, g, b for each of the four. */
const SAMPLE_BYTES = SAMPLE_STYLES * 4;
/** More levels than any octree of 32-bit coordinates has. */
const MAX_DEPTH = 32;

/**
 * A parsed light grid.
 *
 * @see Quakespasm-Spiked Quake/gl_rlight.c bspxlightgrid_t
 */
export interface LightGrid {
  /** Grid cells per world unit, per axis (1 / step). */
  readonly gridScale: Float32Array;
  /** World position of sample (0, 0, 0). */
  readonly mins: Float32Array;
  readonly rootNode: number;
  /** Three split coordinates per node. */
  readonly nodeMid: Int32Array;
  /** Eight children per node. */
  readonly nodeChild: Uint32Array;
  /** Per leaf: mins[3], size[3] and the index of its first sample. */
  readonly leafs: Int32Array;
  /** `SAMPLE_BYTES` per sample. */
  readonly samples: Uint8Array;
}

/**
 * Parses a `LIGHTGRID_OCTREE` lump, or returns null when it is truncated, has
 * trailing bytes or has counts that don't fit.
 *
 * @see Quakespasm-Spiked Quake/gl_rlight.c BSPX_LightGridLoad
 */
export function parseLightGrid(data: Uint8Array): LightGrid | null {
  const size = data.length;
  const view = new DataView(data.buffer, data.byteOffset, size);
  // step[3], size[3], mins[3], numstyles (a byte), rootnode, numnodes
  const headerBytes = 36 + 1 + 4 + 4;
  if (size < headerBytes) return null;

  const gridScale = new Float32Array(3);
  const mins = new Float32Array(3);
  for (let j = 0; j < 3; j++) {
    gridScale[j] = 1 / view.getFloat32(j * 4, true);
    mins[j] = view.getFloat32(24 + j * 4, true);
  }
  const rootNode = view.getUint32(37, true);
  const numnodes = view.getUint32(41, true);

  const nodeStart = headerBytes;
  let ofs = nodeStart + numnodes * NODE_BYTES;
  if (ofs + 4 > size) return null;
  const numleafs = view.getUint32(ofs, true);
  ofs += 4;
  const leafStart = ofs;
  if (numleafs * LEAF_BYTES > size - ofs) return null;

  // first pass: count the samples and check the lump holds them
  let total = 0;
  for (let i = 0; i < numleafs; i++) {
    if (ofs + LEAF_BYTES > size) return null;
    const sx = view.getInt32(ofs + 12, true);
    const sy = view.getInt32(ofs + 16, true);
    const sz = view.getInt32(ofs + 20, true);
    ofs += LEAF_BYTES;
    const count = sx * sy * sz;
    // each sample takes at least a byte
    if (sx < 0 || sy < 0 || sz < 0 || count > size - ofs) return null;
    total += count;
    for (let s = 0; s < count; s++) {
      if (ofs >= size) return null;
      const styles = data[ofs++];
      if (styles !== 255) ofs += styles * 4;
    }
  }
  if (ofs !== size) return null;

  const nodeMid = new Int32Array(numnodes * 3);
  const nodeChild = new Uint32Array(numnodes * 8);
  for (let i = 0; i < numnodes; i++) {
    const at = nodeStart + i * NODE_BYTES;
    for (let j = 0; j < 3; j++) {
      nodeMid[i * 3 + j] = view.getInt32(at + j * 4, true);
    }
    for (let j = 0; j < 8; j++) {
      nodeChild[i * 8 + j] = view.getUint32(at + 12 + j * 4, true);
    }
  }

  const leafs = new Int32Array(numleafs * 7);
  const samples = new Uint8Array(total * SAMPLE_BYTES);
  let sample = 0;
  ofs = leafStart;
  for (let i = 0; i < numleafs; i++) {
    for (let j = 0; j < 6; j++) {
      leafs[i * 7 + j] = view.getInt32(ofs + j * 4, true);
    }
    leafs[i * 7 + 6] = sample;
    ofs += LEAF_BYTES;
    const count = leafs[i * 7 + 3] * leafs[i * 7 + 4] * leafs[i * 7 + 5];
    for (let s = 0; s < count; s++, sample++) {
      const styles = data[ofs++];
      const at = sample * SAMPLE_BYTES;
      if (styles === 255) {
        samples.fill(255, at, at + SAMPLE_BYTES);
        continue;
      }
      for (let k = 0; k < SAMPLE_STYLES; k++) {
        if (k < styles) {
          samples.set(data.subarray(ofs + k * 4, ofs + k * 4 + 4), at + k * 4);
        } else {
          samples[at + k * 4] = 255;
        }
      }
      ofs += styles * 4;
    }
  }

  return {
    gridScale,
    mins,
    rootNode,
    nodeMid,
    nodeChild,
    leafs,
    samples,
  };
}

// Adds the sample at grid cell x y z, weighted by w, to out. Returns 0 when
// the grid has no sample there.
function addSample(
  grid: LightGrid,
  x: number,
  y: number,
  z: number,
  w: number,
  styleValues: ArrayLike<number>,
  out: Float32Array,
): 0 | 1 {
  let node = grid.rootNode;
  for (let depth = 0; (node & LGNODE_LEAF) === 0; depth++) {
    if (
      (node & LGNODE_MISSING) !== 0 || depth >= MAX_DEPTH ||
      node * 8 >= grid.nodeChild.length
    ) {
      return 0;
    }
    const child = (x >= grid.nodeMid[node * 3] ? 4 : 0) |
      (y >= grid.nodeMid[node * 3 + 1] ? 2 : 0) |
      (z >= grid.nodeMid[node * 3 + 2] ? 1 : 0);
    node = grid.nodeChild[node * 8 + child];
  }

  const leaf = (node & ~LGNODE_LEAF) >>> 0;
  const at = leaf * 7;
  if (at >= grid.leafs.length) return 0;
  const lx = x - grid.leafs[at];
  const ly = y - grid.leafs[at + 1];
  const lz = z - grid.leafs[at + 2];
  const sx = grid.leafs[at + 3];
  const sy = grid.leafs[at + 4];
  if (
    lx < 0 || ly < 0 || lz < 0 || lx >= sx || ly >= sy ||
    lz >= grid.leafs[at + 5]
  ) {
    return 0;
  }

  const first = (grid.leafs[at + 6] + lx + sx * (ly + sy * lz)) * SAMPLE_BYTES;
  const scale = w / 256;
  for (let i = first; i < first + SAMPLE_BYTES; i += 4) {
    const style = grid.samples[i];
    if (style === 255) break;
    const level = styleValues[style] * scale;
    out[0] += grid.samples[i + 1] * level;
    out[1] += grid.samples[i + 2] * level;
    out[2] += grid.samples[i + 3] * level;
  }
  return 1;
}

/**
 * Writes the light at the point into `out`: the eight samples around it,
 * weighted by distance, over the ones the grid has (black with none).
 * `styleValues` is `d_lightstylevalue` (256 is normal).
 *
 * @see Quakespasm-Spiked Quake/gl_rlight.c BSPX_LightGridValue
 */
export function sampleLightGrid(
  grid: LightGrid,
  px: number,
  py: number,
  pz: number,
  styleValues: ArrayLike<number>,
  out: Float32Array,
): void {
  out[0] = out[1] = out[2] = 0;

  const gx = (px - grid.mins[0]) * grid.gridScale[0];
  const gy = (py - grid.mins[1]) * grid.gridScale[1];
  const gz = (pz - grid.mins[2]) * grid.gridScale[2];
  const x = Math.floor(gx), y = Math.floor(gy), z = Math.floor(gz);
  const fx = gx - x, fy = gy - y, fz = gz - z;

  let total = 0;
  for (let i = 0; i < 8; i++) {
    const w = ((i & 1) !== 0 ? fx : 1 - fx) * ((i & 2) !== 0 ? fy : 1 - fy) *
      ((i & 4) !== 0 ? fz : 1 - fz);
    total += w *
      addSample(
        grid,
        x + (i & 1),
        y + ((i >> 1) & 1),
        z + (i >> 2),
        w,
        styleValues,
        out,
      );
  }
  if (total !== 0) {
    out[0] /= total;
    out[1] /= total;
    out[2] /= total;
  }
}
