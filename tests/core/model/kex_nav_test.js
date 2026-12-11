// The 2021 rerelease's bot navigation files (NAV2, versions 12 to 18):
// parsing each layout and refusing broken files. The graphs are written
// here from invented values; no id data.
import {
  assert,
  assertEqual,
  assertJson,
  assertNear,
  assertThrows,
} from "../../support/assert.js";

const {
  parseKexNav,
  KexNavError,
  KEXNAV_LINK_WALK,
  KEXNAV_LINK_WALK_OFF_LEDGE,
  KEXNAV_LINK_ELEVATOR,
  KEXNAV_NO_TRAVERSAL,
  KEXNAV_NODE_ELEVATOR_BOTTOM,
  KEXNAV_NODE_ELEVATOR_TOP,
} = await import("../../../src/core/model/kex_nav.ts");

// Writes a .nav file. `nodes` are { flags, radius, origin, links }, a link
// { to, type, extra, traversal, edict }; an edict is { mins, maxs, keys }.
// Links are laid out node by node, traversals and edicts in link order.
function writeNav(version, nodes, opts = {}) {
  const bytes = [];
  const u8 = (v) => bytes.push(v & 0xff);
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const i32 = (v) => bytes.push(...new Uint8Array(new Int32Array([v]).buffer));
  const f32 = (v) =>
    bytes.push(...new Uint8Array(new Float32Array([v]).buffer));
  const links = nodes.flatMap((n) => n.links);
  const traversals = links.filter((l) => l.traversal !== undefined);
  const edicts = [];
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
  for (const tr of traversals) tr.traversal.flat().forEach(f32);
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

// Three nodes: a walk from 0 to 1, a ledge drop from 1 to 2, and a lift
// ride from 2 back to 0 that waits on a plat
function sampleGraph() {
  return [
    {
      flags: 0,
      radius: 32,
      origin: [64, -128, 24],
      links: [{ to: 1, type: KEXNAV_LINK_WALK }],
    },
    {
      flags: KEXNAV_NODE_ELEVATOR_TOP,
      radius: 20,
      origin: [192, -128, 88],
      links: [
        { to: 0, type: KEXNAV_LINK_WALK },
        {
          to: 2,
          type: KEXNAV_LINK_WALK_OFF_LEDGE,
          traversal: [[192, -128, 88], [224, -128, 88], [320, -96, 24]],
        },
      ],
    },
    {
      flags: KEXNAV_NODE_ELEVATOR_BOTTOM | 256,
      radius: 48,
      origin: [320, -96, 24],
      links: [{
        to: 0,
        type: KEXNAV_LINK_ELEVATOR,
        extra: 0x0f,
        edict: { mins: [254, -162, -2], maxs: [386, -30, 90], keys: [-7, -9] },
      }],
    },
  ];
}

Deno.test("kex nav: every layout from 12 to 18 reads the same graph", () => {
  for (let version = 12; version <= 18; version++) {
    const nav = parseKexNav(writeNav(version, sampleGraph()));
    const label = `v${version}`;
    assertEqual(nav.version, version, label);
    assertEqual(nav.nodeCount, 3, `${label} nodes`);
    assertEqual(nav.linkCount, 4, `${label} links`);
    assertEqual(nav.traversalCount, 1, `${label} traversals`);
    assertEqual(nav.edictCount, 1, `${label} edicts`);
    assertJson([...nav.nodeFlags], [0, 4, 8 | 256], `${label} flags`);
    assertJson([...nav.nodeRadius], [32, 20, 48], `${label} radii`);
    assertJson([...nav.nodeFirstLink], [0, 1, 3], `${label} first links`);
    assertJson([...nav.nodeLinkCount], [1, 2, 1], `${label} link counts`);
    assertJson(
      [...nav.nodeOrigin],
      [64, -128, 24, 192, -128, 88, 320, -96, 24],
      `${label} origins`,
    );
    assertJson([...nav.linkTarget], [1, 0, 2, 0], `${label} targets`);
    assertJson([...nav.linkType], [0, 0, 3, 6], `${label} types`);
    assertJson(
      [...nav.linkTraversal],
      [KEXNAV_NO_TRAVERSAL, KEXNAV_NO_TRAVERSAL, 0, KEXNAV_NO_TRAVERSAL],
      `${label} traversals`,
    );
    assertJson(
      [...nav.traversalPoints],
      [192, -128, 88, 224, -128, 88, 320, -96, 24],
      `${label} traversal points`,
    );
    assertJson([...nav.linkEdict], [-1, -1, -1, 0], `${label} link edicts`);
    assertJson([...nav.edictLink], [3], `${label} edict link`);
    assertJson(
      [...nav.edictBox],
      [254, -162, -2, 386, -30, 90],
      `${label} edict box`,
    );
  }
});

Deno.test("kex nav: version-specific fields", () => {
  const keys = (v) => [...parseKexNav(writeNav(v, sampleGraph())).edictKeys];
  assertJson(keys(12), [0, 0], "v12 stores no keys");
  assertJson(keys(13), [-7, -9], "v13 stores two");
  assertJson(keys(14), [-7, -9], "v14 stores two");
  assertJson(keys(15), [-7, 0], "v15 stores one");
  assertJson(keys(18), [-7, 0], "v18 stores one");

  assertEqual(
    parseKexNav(writeNav(15, sampleGraph())).headerValue,
    null,
    "no header value before v16",
  );
  assertNear(
    parseKexNav(writeNav(16, sampleGraph(), { headerValue: 0.8 })).headerValue,
    0.8,
    1e-6,
    "v16 header value",
  );

  const extra = (v) => [...parseKexNav(writeNav(v, sampleGraph())).linkExtra];
  assertJson(extra(17), [0, 0, 0, 0], "no link extra before v18");
  assertJson(extra(18), [0xff, 0xff, 0xff, 0x0f], "v18 link extra");
});

Deno.test("kex nav: a graph with no links, traversals or edicts", () => {
  const nav = parseKexNav(
    writeNav(15, [{ origin: [1, 2, 3], links: [] }]),
  );
  assertEqual(nav.nodeCount, 1, "nodes");
  assertEqual(nav.linkCount, 0, "links");
  assertEqual(nav.edictCount, 0, "edicts");
});

Deno.test("kex nav: reads from an unaligned view and keeps no reference", () => {
  const file = writeNav(17, sampleGraph());
  const padded = new Uint8Array(file.length + 3);
  padded.set(file, 3);
  const nav = parseKexNav(padded.subarray(3));
  assertEqual(nav.nodeOrigin[3], 192, "origin read at an odd offset");
  padded.fill(0);
  assertEqual(nav.nodeOrigin[3], 192, "copied out of the input");
});

Deno.test("kex nav: refuses broken files", () => {
  const refuse = (bytes, code, pattern, label) => {
    assertThrows(() => parseKexNav(bytes), pattern, label);
    try {
      parseKexNav(bytes);
    } catch (e) {
      assert(e instanceof KexNavError, `${label}: KexNavError`);
      assertEqual(e.code, code, `${label}: code`);
    }
  };
  const good = writeNav(15, sampleGraph());

  const magic = good.slice();
  magic[3] = 0x33; // "NAV3", Quake II's
  refuse(magic, "magic", /NAV2/, "other magic");
  refuse(writeNav(11, sampleGraph()), "version", /version 11/, "too old");
  refuse(writeNav(19, sampleGraph()), "version", /version 19/, "too new");
  refuse(good.subarray(0, 6), "truncated", /header/, "short header");
  refuse(good.subarray(0, 40), "truncated", /graph/, "cut in the graph");
  refuse(
    good.subarray(0, good.length - 1),
    "truncated",
    /edicts/,
    "cut in the edicts",
  );
  refuse(
    writeNav(15, sampleGraph(), { trailing: 2 }),
    "trailing",
    /2 bytes after/,
    "trailing bytes",
  );

  const negative = good.slice();
  new DataView(negative.buffer).setInt32(8, -1, true);
  refuse(negative, "count", /node count -1/, "negative count");

  const badTarget = sampleGraph();
  badTarget[0].links[0].to = 3;
  refuse(writeNav(15, badTarget), "range", /targets node 3 of 3/, "target");

  const badTraversal = sampleGraph();
  badTraversal[0].links[0].traversalIndex = 1;
  refuse(
    writeNav(15, badTraversal),
    "range",
    /traversal 1 of 1/,
    "traversal index",
  );

  const badEdict = sampleGraph();
  badEdict[2].links[0].edict.linkIndex = 4;
  refuse(writeNav(15, badEdict), "range", /link 4 of 4/, "edict link");

  const badFirst = sampleGraph();
  badFirst[2].firstLink = 4;
  refuse(writeNav(15, badFirst), "range", /pass the 4 links/, "node links");

  const badType = sampleGraph();
  badType[0].links[0].type = 0x1ff;
  refuse(writeNav(17, badType), "range", /type 511/, "wide type");
});
