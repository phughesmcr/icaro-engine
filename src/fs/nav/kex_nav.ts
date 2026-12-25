/**
 * The 2021 rerelease's bot navigation files (`.nav`, magic `NAV2`): a graph
 * of nodes with origins and radii, one-way links between them, jump
 * "traversals" and the brush entities (doors, buttons, plats) a link waits
 * on. The KEX engine reads one per map for its bots and for the monsters'
 * `ex_walkpathtogoal`; see docs/design/rerelease-bots-nav.md.
 *
 * Pure module: parses bytes into typed arrays; `kexNavFileName` names the
 * file a map's graph is read from.
 * KEX is closed source. The layout of versions 14 and 15 is documented by
 * jpiolho's QuakeNavSharp (MIT); versions 12, 13 and 16 to 18 were worked
 * out against the files the rerelease ships, all of which parse here. What
 * a field means is marked where it is inferred.
 *
 * Origin: Icaro
 *
 * @module
 */

/** Where KEX keeps the graphs, as the Quake II rerelease does too. */
const NAV_DIR = "bots/navigation/";

/**
 * The `.nav` path for a map's model path (`maps/e1m1.bsp` gives
 * `bots/navigation/e1m1.nav`; a subdirectory of `maps/` is kept), or null
 * for a path that isn't a map.
 */
export function kexNavFileName(mapPath: string): string | null {
  const lower = mapPath.toLowerCase();
  if (!lower.startsWith("maps/") || !lower.endsWith(".bsp")) return null;
  return NAV_DIR + lower.slice(5, -4) + ".nav";
}

/** The file's first four bytes. */
const NAV_MAGIC = 0x3256414e; // "NAV2", little-endian
/** Oldest version read: the oldest of the rerelease's map graphs. */
export const KEXNAV_MIN_VERSION = 12;
/** Newest version read (the ctf and Dawn of the Machine files). */
export const KEXNAV_MAX_VERSION = 18;

/** Node flags, as QuakeNavSharp names them. */
export const KEXNAV_NODE_TELEPORTER = 1;
export const KEXNAV_NODE_PUSHER = 2;
export const KEXNAV_NODE_ELEVATOR_TOP = 4;
export const KEXNAV_NODE_ELEVATOR_BOTTOM = 8;
export const KEXNAV_NODE_UNDERWATER = 16;
export const KEXNAV_NODE_HAZARD = 32;
export const KEXNAV_NODE_CHECK_FLOOR = 64;
export const KEXNAV_NODE_CHECK_SOLID = 128;
// 256 is undocumented: set on some nodes of the single-player, horde and
// Dawn of the Machine graphs, often over doors and plats; kept raw.

/** Link types, as QuakeNavSharp names them. */
export const KEXNAV_LINK_WALK = 0;
export const KEXNAV_LINK_LONG_JUMP = 1;
export const KEXNAV_LINK_TELEPORT = 2;
export const KEXNAV_LINK_WALK_OFF_LEDGE = 3;
export const KEXNAV_LINK_PUSHER = 4;
export const KEXNAV_LINK_BARRIER_JUMP = 5;
export const KEXNAV_LINK_ELEVATOR = 6;
export const KEXNAV_LINK_TRAIN = 7;
export const KEXNAV_LINK_MANUAL_JUMP = 8;

/** A link's traversal index when it has none. */
export const KEXNAV_NO_TRAVERSAL = 0xffff;

/** Bytes of a node: flags, link count, first link, radius (all u16). */
const NAV_NODE_BYTES = 8;
/** Bytes of a node origin: three floats. */
const NAV_ORIGIN_BYTES = 12;
/** Bytes of a link: target node, type, traversal (all u16). */
const NAV_LINK_BYTES = 6;
/** Bytes of a traversal: three points. */
const NAV_TRAVERSAL_BYTES = 36;

/** Why a `.nav` file was refused. */
export type KexNavErrorCode =
  | "truncated"
  | "magic"
  | "version"
  | "count"
  | "range"
  | "trailing";

/** Thrown by parseKexNav for a file it can't read. */
export class KexNavError extends Error {
  /** Machine-readable reason. */
  readonly code: KexNavErrorCode;

  /** Creates a `KexNavError` with its `code` and a message for the console. */
  constructor(code: KexNavErrorCode, message: string) {
    super(message);
    this.name = "KexNavError";
    this.code = code;
  }
}

/**
 * A parsed `.nav` file. Per-node and per-link data are parallel typed
 * arrays indexed by node or link number; a node's links are
 * `nodeFirstLink[i]` to `nodeFirstLink[i] + nodeLinkCount[i] - 1`.
 */
export interface KexNav {
  readonly version: number;
  readonly nodeCount: number;
  readonly linkCount: number;
  readonly traversalCount: number;
  readonly edictCount: number;
  /**
   * The float after the counts in versions 16 and later (0.8 in id1 and ctf,
   * 0.95 in Dawn of the Machine's dm1); null before. Meaning unknown.
   */
  readonly headerValue: number | null;
  /** `KEXNAV_NODE_*` bits, and any the file sets beyond them. */
  readonly nodeFlags: Uint16Array;
  /** In world units; read as the node's size for "reached it". (inferred) */
  readonly nodeRadius: Uint16Array;
  readonly nodeFirstLink: Uint16Array;
  readonly nodeLinkCount: Uint16Array;
  /** x, y, z per node. */
  readonly nodeOrigin: Float32Array;
  readonly linkTarget: Uint16Array;
  /** `KEXNAV_LINK_*`. */
  readonly linkType: Uint8Array;
  /**
   * The high byte of version 18's type field: 0xff on almost every link, 0x0f
   * on a few of ctf1's. Meaning unknown; 0 before version 18.
   */
  readonly linkExtra: Uint8Array;
  /** Index into the traversals, or `KEXNAV_NO_TRAVERSAL`. */
  readonly linkTraversal: Uint16Array;
  /** Index into the edicts of the first edict on the link, or -1. */
  readonly linkEdict: Int32Array;
  /**
   * Three points (nine floats) per traversal, in world coordinates, whose roles
   * depend on the link type: for a walk-off-ledge link the first is zero, the
   * second at the ledge and the third the target node's origin. (inferred from
   * the files; see docs/design/rerelease-bots-nav.md)
   */
  readonly traversalPoints: Float32Array;
  /** The link each edict belongs to. */
  readonly edictLink: Uint16Array;
  /**
   * mins then maxs per edict: a brush model's bounds widened by 2 units, at
   * the entity's map position or where it moves to; a loader finds the
   * entity by this box's size and position.
   */
  readonly edictBox: Float32Array;
  /**
   * Two raw 32-bit values per edict. Versions 13 and 14 store two
   * (QuakeNavSharp's targetname and classname), 15 and later one (its
   * EntityId) and 12 none; the slots not stored are 0. They match neither
   * the entity's index in the map nor its edict number, and look like KEX's
   * runtime string handles, so nothing should rely on them. (inferred)
   */
  readonly edictKeys: Int32Array;
}

/** Bytes per edict for a version: link, mins, maxs, then the keys. */
function edictBytes(version: number): number {
  if (version === 12) return 26;
  if (version <= 14) return 34;
  return 30;
}

/** Throws a "truncated" error unless `need` bytes fit in `size`. */
function needBytes(need: number, size: number, what: string): void {
  if (need > size) {
    throw new KexNavError(
      "truncated",
      `truncated .nav: ${what} needs ${need} bytes, file has ${size}`,
    );
  }
}

/** Reads a non-negative count, or throws a "count" error. */
function readCount(view: DataView, offset: number, what: string): number {
  const n = view.getInt32(offset, true);
  if (n < 0 || n > 0xffff + 1) {
    throw new KexNavError("count", `bad .nav ${what} count ${n}`);
  }
  return n;
}

/**
 * Parses a `.nav` file of versions `KEXNAV_MIN_VERSION` to
 * `KEXNAV_MAX_VERSION`. Throws `KexNavError` when the file is truncated, has
 * trailing bytes, has another magic or version, or has an index out of
 * range. The result shares no memory with `data`.
 */
export function parseKexNav(data: Uint8Array): KexNav {
  const size = data.length;
  const view = new DataView(data.buffer, data.byteOffset, size);

  needBytes(8, size, "header");
  if (view.getUint32(0, true) !== NAV_MAGIC) {
    throw new KexNavError("magic", "not a .nav file (no NAV2 magic)");
  }
  const version = view.getInt32(4, true);
  if (version < KEXNAV_MIN_VERSION || version > KEXNAV_MAX_VERSION) {
    throw new KexNavError(
      "version",
      `unsupported .nav version ${version} (reads ${KEXNAV_MIN_VERSION} to ${KEXNAV_MAX_VERSION})`,
    );
  }

  const headerBytes = version >= 16 ? 24 : 20;
  needBytes(headerBytes, size, "header");
  const nodeCount = readCount(view, 8, "node");
  const linkCount = readCount(view, 12, "link");
  const traversalCount = readCount(view, 16, "traversal");
  const headerValue = version >= 16 ? view.getFloat32(20, true) : null;

  let offset = headerBytes;
  const nodesAt = offset;
  offset += nodeCount * NAV_NODE_BYTES;
  const originsAt = offset;
  offset += nodeCount * NAV_ORIGIN_BYTES;
  const linksAt = offset;
  offset += linkCount * NAV_LINK_BYTES;
  const traversalsAt = offset;
  offset += traversalCount * NAV_TRAVERSAL_BYTES;
  needBytes(offset + 4, size, "graph");
  const edictCount = readCount(view, offset, "edict");
  offset += 4;
  const edictsAt = offset;
  const perEdict = edictBytes(version);
  offset += edictCount * perEdict;
  needBytes(offset, size, "edicts");
  if (offset !== size) {
    throw new KexNavError(
      "trailing",
      `.nav has ${size - offset} bytes after its edicts`,
    );
  }

  const nodeFlags = new Uint16Array(nodeCount);
  const nodeLinkCount = new Uint16Array(nodeCount);
  const nodeFirstLink = new Uint16Array(nodeCount);
  const nodeRadius = new Uint16Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    const at = nodesAt + i * NAV_NODE_BYTES;
    nodeFlags[i] = view.getUint16(at, true);
    nodeLinkCount[i] = view.getUint16(at + 2, true);
    nodeFirstLink[i] = view.getUint16(at + 4, true);
    nodeRadius[i] = view.getUint16(at + 6, true);
    if (nodeFirstLink[i] + nodeLinkCount[i] > linkCount) {
      throw new KexNavError(
        "range",
        `.nav node ${i}'s links ${nodeFirstLink[i]}+${nodeLinkCount[i]} ` +
          `pass the ${linkCount} links`,
      );
    }
  }

  const nodeOrigin = new Float32Array(nodeCount * 3);
  for (let i = 0; i < nodeCount * 3; i++) {
    nodeOrigin[i] = view.getFloat32(originsAt + i * 4, true);
  }

  const linkTarget = new Uint16Array(linkCount);
  const linkType = new Uint8Array(linkCount);
  const linkExtra = new Uint8Array(linkCount);
  const linkTraversal = new Uint16Array(linkCount);
  for (let i = 0; i < linkCount; i++) {
    const at = linksAt + i * NAV_LINK_BYTES;
    linkTarget[i] = view.getUint16(at, true);
    if (version >= 18) {
      linkType[i] = view.getUint8(at + 2);
      linkExtra[i] = view.getUint8(at + 3);
    } else {
      const type = view.getUint16(at + 2, true);
      if (type > 0xff) {
        throw new KexNavError("range", `.nav link ${i} has type ${type}`);
      }
      linkType[i] = type;
    }
    linkTraversal[i] = view.getUint16(at + 4, true);
    if (linkTarget[i] >= nodeCount) {
      throw new KexNavError(
        "range",
        `.nav link ${i} targets node ${linkTarget[i]} of ${nodeCount}`,
      );
    }
    if (
      linkTraversal[i] !== KEXNAV_NO_TRAVERSAL &&
      linkTraversal[i] >= traversalCount
    ) {
      throw new KexNavError(
        "range",
        `.nav link ${i} uses traversal ${
          linkTraversal[i]
        } of ${traversalCount}`,
      );
    }
  }

  const traversalPoints = new Float32Array(traversalCount * 9);
  for (let i = 0; i < traversalCount * 9; i++) {
    traversalPoints[i] = view.getFloat32(traversalsAt + i * 4, true);
  }

  const linkEdict = new Int32Array(linkCount).fill(-1);
  const edictLink = new Uint16Array(edictCount);
  const edictBox = new Float32Array(edictCount * 6);
  const edictKeys = new Int32Array(edictCount * 2);
  const keyCount = (perEdict - 26) / 4;
  for (let i = 0; i < edictCount; i++) {
    const at = edictsAt + i * perEdict;
    const link = view.getUint16(at, true);
    if (link >= linkCount) {
      throw new KexNavError(
        "range",
        `.nav edict ${i} is on link ${link} of ${linkCount}`,
      );
    }
    edictLink[i] = link;
    if (linkEdict[link] === -1) linkEdict[link] = i;
    for (let j = 0; j < 6; j++) {
      edictBox[i * 6 + j] = view.getFloat32(at + 2 + j * 4, true);
    }
    for (let j = 0; j < keyCount; j++) {
      edictKeys[i * 2 + j] = view.getInt32(at + 26 + j * 4, true);
    }
  }

  return {
    version,
    nodeCount,
    linkCount,
    traversalCount,
    edictCount,
    headerValue,
    nodeFlags,
    nodeRadius,
    nodeFirstLink,
    nodeLinkCount,
    nodeOrigin,
    linkTarget,
    linkType,
    linkExtra,
    linkTraversal,
    linkEdict,
    traversalPoints,
    edictLink,
    edictBox,
    edictKeys,
  };
}
