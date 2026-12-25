// Writes the 2021 rerelease's bot navigation files (NAV2) from invented
// values, for tests of the parser (src/fs/nav/kex_nav.ts) and of loading
// a map's graph (src/server/nav_graph.ts). No id data.

/** An entity a link waits on */
export interface NavEdictFixture {
  mins: number[];
  maxs: number[];
  keys: number[];
  /** Written in place of the number of the link that has it */
  linkIndex?: number;
}

/** A way from its node to node `to` */
export interface NavLinkFixture {
  to: number;
  type?: number;
  extra?: number;
  /** The points it goes through, of three numbers each */
  traversal?: number[][];
  /** Written in place of the number of its traversal */
  traversalIndex?: number;
  edict?: NavEdictFixture;
}

export interface NavNodeFixture {
  flags?: number;
  radius?: number;
  origin: number[];
  links: NavLinkFixture[];
  /** Written in place of the number of its first link */
  firstLink?: number;
}

interface NavOptions {
  /** Written in place of the number of nodes */
  nodeCount?: number;
  headerValue?: number;
  /** How many bytes follow the graph; 0 when absent */
  trailing?: number;
}

/**
 * Writes a .nav file. Links are laid out node by node, traversals and edicts
 * in link order.
 */
export function writeNav(
  version: number,
  nodes: NavNodeFixture[],
  opts: NavOptions = {},
): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  const u8 = (v: number) => bytes.push(v & 0xff);
  const u16 = (v: number) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const i32 = (v: number) =>
    bytes.push(...new Uint8Array(new Int32Array([v]).buffer));
  const f32 = (v: number) =>
    bytes.push(...new Uint8Array(new Float32Array([v]).buffer));
  const links = nodes.flatMap((n) => n.links);
  const traversals = links.map((l) => l.traversal)
    .filter((points) => points !== undefined);
  const edicts: (NavEdictFixture & { link: number })[] = [];
  links.forEach((l, i) => {
    if (l.edict !== undefined) edicts.push({ ...l.edict, link: i });
  });

  for (const c of "NAV2") u8(c.charCodeAt(0));
  i32(version);
  i32(opts.nodeCount ?? nodes.length);
  i32(links.length);
  i32(traversals.length);
  if (version >= 16) f32(opts.headerValue ?? 0.75);
  let first = 0;
  for (const n of nodes) {
    u16(n.flags ?? 0);
    u16(n.links.length);
    u16(n.firstLink ?? first);
    u16(n.radius ?? 24);
    first += n.links.length;
  }
  for (const n of nodes) n.origin.forEach(f32);
  let t = 0;
  for (const l of links) {
    u16(l.to);
    if (version >= 18) {
      u8(l.type ?? 0);
      u8(l.extra ?? 0xff);
    } else {
      u16(l.type ?? 0);
    }
    u16(l.traversalIndex ?? (l.traversal !== undefined ? t++ : 0xffff));
  }
  for (const points of traversals) points.flat().forEach(f32);
  i32(edicts.length);
  for (const e of edicts) {
    u16(e.linkIndex ?? e.link);
    e.mins.forEach(f32);
    e.maxs.forEach(f32);
    const keys = version === 12 ? 0 : version <= 14 ? 2 : 1;
    for (let k = 0; k < keys; k++) i32(e.keys[k]);
  }
  for (let i = 0; i < (opts.trailing ?? 0); i++) u8(0);
  return new Uint8Array(bytes);
}
