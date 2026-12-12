// Origin: Icaro
//
// Field-access spike, not an engine change and not a tools/bench entry.
// tools/bench benches carry checksums (docs/wiki/perf.md); this one must not,
// so it lives here and bench-ab will not run it.
//
// Compares today's per-edict ArrayBuffer (src/core/progs/progs.ts, the buffer
// at the entityfields allocation, and the _intView / _floatView reads in
// src/core/progs/pr_exec.ts OP_LOAD_*, OP_STOREP_* and OP_ADDRESS) with an
// offset-to-column table: one typed array per field, vectors contiguous.
//
// Uses LibreQuake's progs.dat (deno task fetch-data) and that file's
// entityfields. The edict count is the entity count of a LibreQuake map.
//
//   deno run --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE \
//       tools/spikes/column_fields.js

import { DataDir_Get } from "../../gamedata/data_dir.ts";

const EV_VECTOR = 3;
const DEF_SAVEGLOBAL = 1 << 15;
const RUNS = 15;
const ITERS = 1_000_000;

const dir = DataDir_Get();
const pakPath = dir + "librequake/id1/pak0.pak";
const pak = await Deno.readFile(pakPath);
const files = pakEntries(pak);

const progs = files.get("progs.dat");
if (progs === undefined) throw new Error("pak0 has no progs.dat");
const header = readHeader(progs);
const fields = readFields(progs, header);

const mapName = ["maps/lq_e1m1.bsp", "maps/e1m1.bsp", "maps/lqdm2.bsp"]
  .find((name) => files.has(name));
if (mapName === undefined) {
  throw new Error("pak0 has none of the expected maps");
}
const edicts = countEntities(files.get(mapName));
if (edicts < 2) throw new Error(mapName + " has " + edicts + " entities");

const aos = buildAos(edicts, header.entityfields);
const soa = buildSoa(edicts, header.entityfields, fields);
checkSame(aos, soa, fields);

const scalarOfs = fields.filter((f) => f.vector === false).map((f) => f.ofs);
const vectorOfs = fields.filter((f) => f.vector === true).map((f) => f.ofs);
if (scalarOfs.length === 0 || vectorOfs.length === 0) {
  throw new Error("progs has no scalar or no vector field");
}

const plan = planOps(edicts, scalarOfs, vectorOfs, ITERS);
const scratch = new Float32Array(3);

const results = {};
let kept = 0;
for (
  const name of [
    "scalar load",
    "scalar store",
    "vector load",
    "vector store",
    "storep scalar",
    "storep vector",
    "clear one entity",
  ]
) {
  results[name] = {
    aos: timeIt(() => {
      kept += runAos(name, aos, plan, scratch);
    }),
    soa: timeIt(() => {
      kept += runSoa(name, soa, plan, scratch);
    }),
  };
}

console.log(
  `LibreQuake ${pakPath}`,
);
console.log(
  `progs.dat entityfields=${header.entityfields} fielddefs=${header.numfielddefs} ` +
    `scalar fields=${scalarOfs.length} vector fields=${vectorOfs.length}`,
);
console.log(
  `edicts=${edicts} from ${mapName} (${ITERS} ops x ${RUNS} runs, median ms)`,
);
console.log("op\taos ms\tsoa ms\tsoa/aos");
for (const name of Object.keys(results)) {
  const row = results[name];
  const ratio = row.soa / row.aos;
  console.log(
    `${name}\t${row.aos.toFixed(3)}\t${row.soa.toFixed(3)}\t${
      ratio.toFixed(2)
    }`,
  );
}
if (Number.isFinite(kept) === false) throw new Error("sink");

function timeIt(fn) {
  const samples = [];
  for (let run = 0; run < RUNS; run++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  return samples[samples.length >> 1];
}

function runAos(name, table, ops, out) {
  const n = ops.edict.length;
  let sink = 0;
  if (name === "scalar load") {
    for (let i = 0; i < n; i++) {
      sink += table[ops.edict[i]].ints[ops.scalar[i]];
    }
  } else if (name === "scalar store") {
    for (let i = 0; i < n; i++) {
      table[ops.edict[i]].ints[ops.scalar[i]] = ops.value[i];
    }
  } else if (name === "vector load") {
    for (let i = 0; i < n; i++) {
      const fv = table[ops.edict[i]].floats;
      const ofs = ops.vector[i];
      out[0] = fv[ofs];
      out[1] = fv[ofs + 1];
      out[2] = fv[ofs + 2];
      sink += out[0];
    }
  } else if (name === "vector store") {
    for (let i = 0; i < n; i++) {
      const iv = table[ops.edict[i]].ints;
      const ofs = ops.vector[i];
      const v = ops.value[i];
      iv[ofs] = v;
      iv[ofs + 1] = v;
      iv[ofs + 2] = v;
    }
  } else if (name === "storep scalar") {
    for (let i = 0; i < n; i++) {
      const addr = ops.addr[i];
      table[(addr >> 16) & 0xFFFF].ints[addr & 0xFFFF] = ops.value[i];
    }
  } else if (name === "storep vector") {
    for (let i = 0; i < n; i++) {
      const addr = ops.vaddr[i];
      const iv = table[(addr >> 16) & 0xFFFF].ints;
      const ofs = addr & 0xFFFF;
      const v = ops.value[i];
      iv[ofs] = v;
      iv[ofs + 1] = v;
      iv[ofs + 2] = v;
    }
  } else if (name === "clear one entity") {
    for (let i = 0; i < n; i++) table[ops.edict[i]].ints.fill(0);
  } else {
    throw new Error(name);
  }
  return sink;
}

function runSoa(name, table, ops, out) {
  const n = ops.edict.length;
  const colOf = table.colOf;
  const compOf = table.compOf;
  const strideOf = table.strideOf;
  const cols = table.ints;
  let sink = 0;
  if (name === "scalar load") {
    for (let i = 0; i < n; i++) {
      const ofs = ops.scalar[i];
      const ed = ops.edict[i];
      sink += cols[colOf[ofs]][ed * strideOf[ofs] + compOf[ofs]];
    }
  } else if (name === "scalar store") {
    for (let i = 0; i < n; i++) {
      const ofs = ops.scalar[i];
      cols[colOf[ofs]][ops.edict[i] * strideOf[ofs] + compOf[ofs]] =
        ops.value[i];
    }
  } else if (name === "vector load") {
    for (let i = 0; i < n; i++) {
      const ofs = ops.vector[i];
      const base = ops.edict[i] * 3;
      const fv = table.floats[colOf[ofs]];
      out[0] = fv[base];
      out[1] = fv[base + 1];
      out[2] = fv[base + 2];
      sink += out[0];
    }
  } else if (name === "vector store") {
    for (let i = 0; i < n; i++) {
      const ofs = ops.vector[i];
      const base = ops.edict[i] * 3;
      const iv = cols[colOf[ofs]];
      const v = ops.value[i];
      iv[base] = v;
      iv[base + 1] = v;
      iv[base + 2] = v;
    }
  } else if (name === "storep scalar") {
    for (let i = 0; i < n; i++) {
      const addr = ops.addr[i];
      const ofs = addr & 0xFFFF;
      const ed = (addr >> 16) & 0xFFFF;
      cols[colOf[ofs]][ed * strideOf[ofs] + compOf[ofs]] = ops.value[i];
    }
  } else if (name === "storep vector") {
    for (let i = 0; i < n; i++) {
      const addr = ops.vaddr[i];
      const ofs = addr & 0xFFFF;
      const ed = (addr >> 16) & 0xFFFF;
      const base = ed * 3 + compOf[ofs];
      const iv = cols[colOf[ofs]];
      const v = ops.value[i];
      iv[base] = v;
      iv[base + 1] = v;
      iv[base + 2] = v;
    }
  } else if (name === "clear one entity") {
    const nCols = cols.length;
    const vec = table.vectorCol;
    for (let i = 0; i < n; i++) {
      const ed = ops.edict[i];
      for (let c = 0; c < nCols; c++) {
        if (vec[c] === 1) {
          const base = ed * 3;
          cols[c][base] = 0;
          cols[c][base + 1] = 0;
          cols[c][base + 2] = 0;
        } else {
          cols[c][ed] = 0;
        }
      }
    }
  } else {
    throw new Error(name);
  }
  return sink;
}

function planOps(edictCount, scalars, vectors, n) {
  const edict = new Int32Array(n);
  const scalar = new Int32Array(n);
  const vector = new Int32Array(n);
  const value = new Int32Array(n);
  const addr = new Int32Array(n);
  const vaddr = new Int32Array(n);
  let seed = 0xC0FFEE;
  const next = () => {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return (t ^ t >>> 14) >>> 0;
  };
  for (let i = 0; i < n; i++) {
    const ed = next() % edictCount;
    const s = scalars[next() % scalars.length];
    const v = vectors[next() % vectors.length];
    edict[i] = ed;
    scalar[i] = s;
    vector[i] = v;
    value[i] = next() & 0xFFFF;
    addr[i] = (ed << 16) | s;
    vaddr[i] = (ed << 16) | v;
  }
  return { edict, scalar, vector, value, addr, vaddr };
}

function buildAos(edictCount, slots) {
  const table = new Array(edictCount);
  for (let i = 0; i < edictCount; i++) {
    const buffer = new ArrayBuffer(slots * 4);
    table[i] = {
      ints: new Int32Array(buffer),
      floats: new Float32Array(buffer),
    };
  }
  return table;
}

function buildSoa(edictCount, slots, fieldList) {
  const colOf = new Int32Array(slots);
  const compOf = new Uint8Array(slots);
  const strideOf = new Uint8Array(slots);
  const ints = [];
  const floats = [];
  const vectorCol = [];
  const covered = new Uint8Array(slots);
  for (const field of fieldList) {
    if (field.vector === false) continue;
    const buffer = new ArrayBuffer(edictCount * 3 * 4);
    const index = ints.length;
    ints.push(new Int32Array(buffer));
    floats.push(new Float32Array(buffer));
    vectorCol.push(1);
    for (let k = 0; k < 3; k++) {
      const ofs = field.ofs + k;
      if (ofs >= slots) break;
      colOf[ofs] = index;
      compOf[ofs] = k;
      strideOf[ofs] = 3;
      covered[ofs] = 1;
    }
  }
  for (let ofs = 0; ofs < slots; ofs++) {
    if (covered[ofs] === 1) continue;
    const buffer = new ArrayBuffer(edictCount * 4);
    const index = ints.length;
    ints.push(new Int32Array(buffer));
    floats.push(new Float32Array(buffer));
    vectorCol.push(0);
    colOf[ofs] = index;
    compOf[ofs] = 0;
    strideOf[ofs] = 1;
  }
  return { colOf, compOf, strideOf, ints, floats, vectorCol };
}

function checkSame(aos, soa, fieldList) {
  const scalar = fieldList.find((f) => f.vector === false);
  const vector = fieldList.find((f) => f.vector === true);
  if (scalar === undefined || vector === undefined) throw new Error("fields");
  aos[1].ints[scalar.ofs] = 7;
  const c0 = soa.colOf[scalar.ofs];
  soa.ints[c0][1 * soa.strideOf[scalar.ofs] + soa.compOf[scalar.ofs]] = 7;
  if (soa.ints[c0][1] !== 7) throw new Error("scalar column");
  const base = 2 * 3;
  const cv = soa.colOf[vector.ofs];
  if (soa.strideOf[vector.ofs] !== 3) throw new Error("vector stride");
  soa.floats[cv][base] = 1.5;
  soa.floats[cv][base + 1] = 2.5;
  soa.floats[cv][base + 2] = 3.5;
  if (aos[2].floats[vector.ofs] === soa.floats[cv][base]) {
    throw new Error("layouts must not alias");
  }
  aos[1].ints.fill(0);
  soa.ints[c0][1] = 0;
  soa.floats[cv][base] = 0;
  soa.floats[cv][base + 1] = 0;
  soa.floats[cv][base + 2] = 0;
  if (aos[1].ints[scalar.ofs] !== 0 || soa.ints[c0][1] !== 0) {
    throw new Error("clear");
  }
}

function pakEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== "PACK") throw new Error("not a pak");
  const dirOfs = view.getInt32(4, true);
  const dirLen = view.getInt32(8, true);
  const out = new Map();
  for (let at = 0; at < dirLen; at += 64) {
    const start = dirOfs + at;
    let name = "";
    for (let i = 0; i < 56 && bytes[start + i] !== 0; i++) {
      name += String.fromCharCode(bytes[start + i]);
    }
    const pos = view.getInt32(start + 56, true);
    const len = view.getInt32(start + 60, true);
    out.set(name, bytes.subarray(pos, pos + len));
  }
  return out;
}

function readHeader(progs) {
  const view = new DataView(progs.buffer, progs.byteOffset, progs.byteLength);
  return {
    version: view.getInt32(0, true),
    entityfields: view.getInt32(14 * 4, true),
    ofsFielddefs: view.getInt32(6 * 4, true),
    numfielddefs: view.getInt32(7 * 4, true),
  };
}

function readFields(progs, header) {
  const view = new DataView(progs.buffer, progs.byteOffset, progs.byteLength);
  const out = [];
  const seen = new Set();
  for (let i = 0; i < header.numfielddefs; i++) {
    const at = header.ofsFielddefs + i * 8;
    const type = view.getUint16(at, true) & ~DEF_SAVEGLOBAL;
    const ofs = view.getUint16(at + 2, true);
    if (ofs >= header.entityfields) continue;
    if (seen.has(ofs)) continue;
    seen.add(ofs);
    out.push({ ofs, vector: type === EV_VECTOR });
  }
  return out;
}

function countEntities(bsp) {
  const view = new DataView(bsp.buffer, bsp.byteOffset, bsp.byteLength);
  const lumpOfs = view.getInt32(4, true);
  const lumpLen = view.getInt32(8, true);
  let braces = 0;
  const end = lumpOfs + lumpLen;
  for (let i = lumpOfs; i < end; i++) {
    if (bsp[i] === 123) braces++;
  }
  return braces;
}
