// Origin: Icaro
//
// Field-layout spike, not an engine change and not a tools/bench entry.
// tools/bench benches carry checksums (docs/wiki/perf.md); this file must
// not, so bench-ab does not run it.
//
// Four layouts, same progs and the same planned indices:
//   per-edict  Edict's ArrayBuffer (src/core/progs/progs.ts) and the
//              OP_LOAD_* / OP_STOREP_* / OP_ADDRESS paths in pr_exec.ts
//   row        one Int32Array/Float32Array, index ed * entityfields + ofs,
//              clear is one fill of that row (C's sv.edicts)
//   field      one pair, index ofs * edicts + ed; one entity is not contiguous
//   columns    one typed array per field; a vector is three contiguous words
//
// Per-edict versus columns mixes layout with "one object and two views per
// edict". Row versus field drops that, so the table can tell them apart.
//
//   deno run --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE \
//       tools/spikes/column_fields.js

import { DataDir_Get } from "../../gamedata/data_dir.ts";

const EV_VECTOR = 3;
const DEF_SAVEGLOBAL = 1 << 15;
const RUNS = 15;
const ITERS = 1_000_000;
const EXTRA_EDICTS = 8000;
const KINDS = ["per-edict", "row", "columns", "field"];
const OP_NAMES = [
  "scalar load",
  "scalar store",
  "vector load",
  "vector store",
  "address",
  "storep scalar",
  "storep vector",
  "clear one entity",
];

const dir = DataDir_Get();
const pakPath = dir + "librequake/id1/pak0.pak";
const pak = await Deno.readFile(pakPath);
const files = pakEntries(pak);

const progsBytes = files.get("progs.dat");
if (progsBytes === undefined) throw new Error("pak0 has no progs.dat");
const header = readHeader(progsBytes);
const parsed = readFields(progsBytes, header);
const fields = classify(parsed, header.entityfields);

const mapName = ["maps/lq_e1m1.bsp", "maps/e1m1.bsp", "maps/lqdm2.bsp"]
  .find((name) => files.has(name));
if (mapName === undefined) {
  throw new Error("pak0 has none of the expected maps");
}
const mapEdicts = countEntities(files.get(mapName));
if (mapEdicts < 2) throw new Error(mapName + " has " + mapEdicts + " entities");

const scalarPool = fields.scalarOfs.concat(fields.componentOfs);
const addressOfs = scalarPool.concat(fields.vectorOfs);
if (scalarPool.length === 0 || fields.vectorOfs.length === 0) {
  throw new Error("progs has no scalar or no vector field");
}

const scratch = new Float32Array(3);
let kept = 0;
const counts = mapEdicts === EXTRA_EDICTS ?
  [mapEdicts] :
  [mapEdicts, EXTRA_EDICTS];

console.log("LibreQuake " + pakPath);
console.log(
  "progs.dat entityfields=" + header.entityfields +
    " fielddefs=" + header.numfielddefs,
);
console.log(
  "vector fields=" + fields.vectorOfs.length +
    " (" + fields.vectorExample + ")",
);
console.log(
  "scalar fielddefs=" + fields.scalarOfs.length +
    " component fielddefs=" + fields.componentOfs.length +
    " (" + fields.componentNamed + " named _y/_z, " +
    fields.componentOther + " other)",
);
console.log(
  "non-vector fielddefs=" + scalarPool.length +
    " = scalars + components; uncovered slots=" + fields.uncovered,
);
if (fields.componentOtherNames.length > 0) {
  console.log(
    "components not named _y/_z: " + fields.componentOtherNames.join(", "),
  );
}
if (fields.scalarYz.length > 0) {
  console.log(
    "scalars named _y/_z: " + fields.scalarYz.join(", "),
  );
}
console.log(
  "ops=" + ITERS + " runs=" + RUNS +
    " median ms per 1e6 ops, which is ns per op",
);
console.log(
  "address forms the pointer from a progs field offset inside the loop.",
);
console.log(
  "storep writes that pointer, formed before the timed loop, as a global would hold it.",
);

for (const edictCount of counts) {
  const label = edictCount === mapEdicts ?
    edictCount + " from " + mapName :
    edictCount + " (same progs, not the map lump)";
  const tables = buildAll(edictCount, header.entityfields, parsed);
  check(tables, scalarPool, fields.vectorOfs, header.entityfields);
  const plan = planOps(
    edictCount,
    scalarPool,
    fields.vectorOfs,
    addressOfs,
    ITERS,
  );
  const results = timeAll(tables, plan, header.entityfields, edictCount);
  report(label, results);
}

if (Number.isFinite(kept) === false) throw new Error("sink");

function report(label, results) {
  console.log("");
  console.log("edicts=" + label);
  console.log(
    "op\tper-edict\trow\tcolumns\tfield",
  );
  for (const name of OP_NAMES) {
    const row = results[name];
    console.log(
      name + "\t" + KINDS.map((kind) => row[kind].toFixed(3)).join("\t"),
    );
  }
  const clear = results["clear one entity"];
  console.log(
    "clear µs/entity\t" +
      KINDS.map((kind) => (clear[kind] / 1000).toFixed(4)).join("\t"),
  );
  for (
    const name of ["scalar load", "scalar store", "vector load", "address"]
  ) {
    const row = results[name];
    console.log(
      name + " ns, other - row\t" +
        "per-edict " + (row["per-edict"] - row.row).toFixed(3) +
        "\tcolumns " + (row.columns - row.row).toFixed(3) +
        "\tfield " + (row.field - row.row).toFixed(3),
    );
  }
  const address = results.address;
  const storep = results["storep scalar"];
  console.log(
    "address+storep scalar (sum of medians, ns)\t" +
      KINDS.map((kind) => (address[kind] + storep[kind]).toFixed(3)).join(
        "\t",
      ),
  );
}

function timeAll(tables, plan, slots, edictCount) {
  const results = {};
  const pointers = {};
  for (const kind of KINDS) {
    const addr = new Int32Array(plan.edict.length);
    const vaddr = new Int32Array(plan.edict.length);
    for (let i = 0; i < plan.edict.length; i++) {
      addr[i] = wordIndex(
        kind,
        plan.edict[i],
        plan.scalar[i],
        slots,
        edictCount,
      );
      vaddr[i] = wordIndex(
        kind,
        plan.edict[i],
        plan.vector[i],
        slots,
        edictCount,
      );
    }
    pointers[kind] = { addr, vaddr };
  }
  for (const name of OP_NAMES) {
    results[name] = {};
    for (const kind of KINDS) {
      plan.addr = pointers[kind].addr;
      plan.vaddr = pointers[kind].vaddr;
      const table = tables[kind];
      results[name][kind] = timeIt(() => {
        kept += run(kind, name, table, plan, scratch);
      });
    }
  }
  return results;
}

function timeIt(fn) {
  fn();
  const samples = [];
  for (let run = 0; run < RUNS; run++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  return samples[samples.length >> 1];
}

function run(kind, name, table, ops, out) {
  if (kind === "per-edict") return runPerEdict(name, table, ops, out);
  if (kind === "row") return runRow(name, table, ops, out);
  if (kind === "columns") return runColumns(name, table, ops, out);
  if (kind === "field") return runField(name, table, ops, out);
  throw new Error(kind);
}

function runPerEdict(name, table, ops, out) {
  const n = ops.edict.length;
  const edict = ops.edict;
  let sink = 0;
  if (name === "scalar load") {
    const scalar = ops.scalar;
    for (let i = 0; i < n; i++) {
      sink += table[edict[i]].ints[scalar[i]];
    }
  } else if (name === "scalar store") {
    const scalar = ops.scalar;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      table[edict[i]].ints[scalar[i]] = value[i];
    }
  } else if (name === "vector load") {
    const vector = ops.vector;
    for (let i = 0; i < n; i++) {
      const fv = table[edict[i]].floats;
      const ofs = vector[i];
      out[0] = fv[ofs];
      out[1] = fv[ofs + 1];
      out[2] = fv[ofs + 2];
      sink += out[0];
    }
  } else if (name === "vector store") {
    const vector = ops.vector;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const iv = table[edict[i]].ints;
      const ofs = vector[i];
      const v = value[i];
      iv[ofs] = v;
      iv[ofs + 1] = v;
      iv[ofs + 2] = v;
    }
  } else if (name === "address") {
    // pr_exec.ts OP_ADDRESS. The offset is a progs field, not a packed pointer.
    const field = ops.field;
    for (let i = 0; i < n; i++) {
      const ed = table[edict[i]];
      sink += (ed.index << 16) | (field[i] & 0xFFFF);
    }
  } else if (name === "storep scalar") {
    const addr = ops.addr;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const packed = addr[i];
      table[(packed >> 16) & 0xFFFF].ints[packed & 0xFFFF] = value[i];
    }
  } else if (name === "storep vector") {
    const addr = ops.vaddr;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const packed = addr[i];
      const iv = table[(packed >> 16) & 0xFFFF].ints;
      const ofs = packed & 0xFFFF;
      const v = value[i];
      iv[ofs] = v;
      iv[ofs + 1] = v;
      iv[ofs + 2] = v;
    }
  } else if (name === "clear one entity") {
    for (let i = 0; i < n; i++) table[edict[i]].ints.fill(0);
  } else {
    throw new Error(name);
  }
  return sink;
}

function runRow(name, table, ops, out) {
  const n = ops.edict.length;
  const ints = table.ints;
  const floats = table.floats;
  const slots = table.slots;
  const edict = ops.edict;
  let sink = 0;
  if (name === "scalar load") {
    const scalar = ops.scalar;
    for (let i = 0; i < n; i++) {
      sink += ints[edict[i] * slots + scalar[i]];
    }
  } else if (name === "scalar store") {
    const scalar = ops.scalar;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      ints[edict[i] * slots + scalar[i]] = value[i];
    }
  } else if (name === "vector load") {
    const vector = ops.vector;
    for (let i = 0; i < n; i++) {
      const base = edict[i] * slots + vector[i];
      out[0] = floats[base];
      out[1] = floats[base + 1];
      out[2] = floats[base + 2];
      sink += out[0];
    }
  } else if (name === "vector store") {
    const vector = ops.vector;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const base = edict[i] * slots + vector[i];
      const v = value[i];
      ints[base] = v;
      ints[base + 1] = v;
      ints[base + 2] = v;
    }
  } else if (name === "address") {
    const field = ops.field;
    for (let i = 0; i < n; i++) {
      sink += edict[i] * slots + field[i];
    }
  } else if (name === "storep scalar") {
    const addr = ops.addr;
    const value = ops.value;
    for (let i = 0; i < n; i++) ints[addr[i]] = value[i];
  } else if (name === "storep vector") {
    const addr = ops.vaddr;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const base = addr[i];
      const v = value[i];
      ints[base] = v;
      ints[base + 1] = v;
      ints[base + 2] = v;
    }
  } else if (name === "clear one entity") {
    for (let i = 0; i < n; i++) {
      const base = edict[i] * slots;
      ints.fill(0, base, base + slots);
    }
  } else {
    throw new Error(name);
  }
  return sink;
}

function runField(name, table, ops, out) {
  const n = ops.edict.length;
  const ints = table.ints;
  const floats = table.floats;
  const count = table.edicts;
  const edict = ops.edict;
  let sink = 0;
  if (name === "scalar load") {
    const scalar = ops.scalar;
    for (let i = 0; i < n; i++) {
      sink += ints[scalar[i] * count + edict[i]];
    }
  } else if (name === "scalar store") {
    const scalar = ops.scalar;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      ints[scalar[i] * count + edict[i]] = value[i];
    }
  } else if (name === "vector load") {
    const vector = ops.vector;
    for (let i = 0; i < n; i++) {
      const base = vector[i] * count + edict[i];
      out[0] = floats[base];
      out[1] = floats[base + count];
      out[2] = floats[base + count * 2];
      sink += out[0];
    }
  } else if (name === "vector store") {
    const vector = ops.vector;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const base = vector[i] * count + edict[i];
      const v = value[i];
      ints[base] = v;
      ints[base + count] = v;
      ints[base + count * 2] = v;
    }
  } else if (name === "address") {
    const field = ops.field;
    for (let i = 0; i < n; i++) {
      sink += field[i] * count + edict[i];
    }
  } else if (name === "storep scalar") {
    const addr = ops.addr;
    const value = ops.value;
    for (let i = 0; i < n; i++) ints[addr[i]] = value[i];
  } else if (name === "storep vector") {
    const addr = ops.vaddr;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const base = addr[i];
      const v = value[i];
      ints[base] = v;
      ints[base + count] = v;
      ints[base + count * 2] = v;
    }
  } else if (name === "clear one entity") {
    const slots = table.slots;
    for (let i = 0; i < n; i++) {
      const ed = edict[i];
      for (let ofs = 0; ofs < slots; ofs++) ints[ofs * count + ed] = 0;
    }
  } else {
    throw new Error(name);
  }
  return sink;
}

function runColumns(name, table, ops, out) {
  const n = ops.edict.length;
  const colOf = table.colOf;
  const compOf = table.compOf;
  const strideOf = table.strideOf;
  const cols = table.ints;
  const edict = ops.edict;
  let sink = 0;
  if (name === "scalar load") {
    const scalar = ops.scalar;
    for (let i = 0; i < n; i++) {
      const ofs = scalar[i];
      sink += cols[colOf[ofs]][edict[i] * strideOf[ofs] + compOf[ofs]];
    }
  } else if (name === "scalar store") {
    const scalar = ops.scalar;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const ofs = scalar[i];
      cols[colOf[ofs]][edict[i] * strideOf[ofs] + compOf[ofs]] = value[i];
    }
  } else if (name === "vector load") {
    const vector = ops.vector;
    const floats = table.floats;
    for (let i = 0; i < n; i++) {
      const base = edict[i] * 3;
      const fv = floats[colOf[vector[i]]];
      out[0] = fv[base];
      out[1] = fv[base + 1];
      out[2] = fv[base + 2];
      sink += out[0];
    }
  } else if (name === "vector store") {
    const vector = ops.vector;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const base = edict[i] * 3;
      const iv = cols[colOf[vector[i]]];
      const v = value[i];
      iv[base] = v;
      iv[base + 1] = v;
      iv[base + 2] = v;
    }
  } else if (name === "address") {
    // Same packed pointer as today. The column tables are read by load/storep.
    const field = ops.field;
    for (let i = 0; i < n; i++) {
      sink += (edict[i] << 16) | (field[i] & 0xFFFF);
    }
  } else if (name === "storep scalar") {
    const addr = ops.addr;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const packed = addr[i];
      const ofs = packed & 0xFFFF;
      const ed = (packed >> 16) & 0xFFFF;
      cols[colOf[ofs]][ed * strideOf[ofs] + compOf[ofs]] = value[i];
    }
  } else if (name === "storep vector") {
    const addr = ops.vaddr;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const packed = addr[i];
      const ofs = packed & 0xFFFF;
      const ed = (packed >> 16) & 0xFFFF;
      const base = ed * 3 + compOf[ofs];
      const iv = cols[colOf[ofs]];
      const v = value[i];
      iv[base] = v;
      iv[base + 1] = v;
      iv[base + 2] = v;
    }
  } else if (name === "clear one entity") {
    const nCols = cols.length;
    const vec = table.vectorCol;
    for (let i = 0; i < n; i++) {
      const ed = edict[i];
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

function wordIndex(kind, ed, ofs, slots, edictCount) {
  if (kind === "per-edict" || kind === "columns") {
    return (ed << 16) | (ofs & 0xFFFF);
  }
  if (kind === "row") return ed * slots + ofs;
  if (kind === "field") return ofs * edictCount + ed;
  throw new Error(kind);
}

function buildAll(edictCount, slots, fieldList) {
  return {
    "per-edict": buildPerEdict(edictCount, slots),
    row: buildFlat(edictCount, slots, "row"),
    field: buildFlat(edictCount, slots, "field"),
    columns: buildColumns(edictCount, slots, fieldList),
  };
}

function buildPerEdict(edictCount, slots) {
  const table = new Array(edictCount);
  for (let i = 0; i < edictCount; i++) {
    const buffer = new ArrayBuffer(slots * 4);
    table[i] = {
      index: i,
      ints: new Int32Array(buffer),
      floats: new Float32Array(buffer),
    };
  }
  return table;
}

function buildFlat(edictCount, slots, kind) {
  const buffer = new ArrayBuffer(edictCount * slots * 4);
  return {
    kind,
    slots,
    edicts: edictCount,
    ints: new Int32Array(buffer),
    floats: new Float32Array(buffer),
  };
}

function buildColumns(edictCount, slots, fieldList) {
  const colOf = new Int32Array(slots);
  const compOf = new Uint8Array(slots);
  const strideOf = new Uint8Array(slots);
  const ints = [];
  const floats = [];
  const vectorCol = [];
  const covered = new Uint8Array(slots);
  for (const field of fieldList) {
    if ((field.type & ~DEF_SAVEGLOBAL) !== EV_VECTOR) continue;
    if (field.ofs + 2 >= slots) continue;
    if (covered[field.ofs] === 1) continue;
    const buffer = new ArrayBuffer(edictCount * 3 * 4);
    const index = ints.length;
    ints.push(new Int32Array(buffer));
    floats.push(new Float32Array(buffer));
    vectorCol.push(1);
    for (let k = 0; k < 3; k++) {
      const ofs = field.ofs + k;
      if (covered[ofs] === 1) throw new Error("column overlap " + ofs);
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
  return {
    colOf,
    compOf,
    strideOf,
    ints,
    floats,
    vectorCol,
    slots,
    edicts: edictCount,
  };
}

function check(tables, scalars, vectors, slots) {
  const s = scalars[0];
  const v = vectors[0];
  const ed = 1;
  const per = tables["per-edict"];
  const row = tables.row;
  const field = tables.field;
  const columns = tables.columns;
  if (row.ints.buffer === field.ints.buffer) throw new Error("flats alias");
  if (per[ed].ints.buffer === row.ints.buffer) {
    throw new Error("per aliases row");
  }

  per[ed].floats[s] = 1.25;
  if (per[ed].ints[s] === 0) throw new Error("per-edict views do not alias");
  per[ed].ints.fill(0);
  row.floats[ed * slots + s] = 1.25;
  if (row.ints[ed * slots + s] === 0) throw new Error("row views do not alias");
  field.floats[s * field.edicts + ed] = 1.25;
  if (field.ints[s * field.edicts + ed] === 0) {
    throw new Error("field views do not alias");
  }
  const col = columns.colOf[v];
  if (columns.strideOf[v] !== 3 || columns.compOf[v + 1] !== 1) {
    throw new Error("vector column");
  }
  columns.floats[col][ed * 3] = 1.25;
  if (columns.ints[col][ed * 3] === 0) {
    throw new Error("column views do not alias");
  }

  row.ints[(ed + 1) * slots + s] = 9;
  row.ints.fill(0, ed * slots, (ed + 1) * slots);
  if (row.ints[ed * slots + s] !== 0) throw new Error("row clear");
  if (row.ints[(ed + 1) * slots + s] !== 9) {
    throw new Error("row clear spilled");
  }
  row.ints[(ed + 1) * slots + s] = 0;

  field.ints[s * field.edicts + (ed + 1)] = 9;
  for (let ofs = 0; ofs < slots; ofs++) field.ints[ofs * field.edicts + ed] = 0;
  if (field.ints[s * field.edicts + (ed + 1)] !== 9) {
    throw new Error("field clear spilled");
  }
  field.ints[s * field.edicts + (ed + 1)] = 0;

  const formed = {
    edict: Int32Array.of(ed),
    field: Int32Array.of(s),
    scalar: Int32Array.of(s),
    vector: Int32Array.of(v),
    value: Int32Array.of(123),
    addr: new Int32Array(1),
    vaddr: new Int32Array(1),
  };
  for (const kind of KINDS) {
    formed.addr[0] = wordIndex(kind, ed, s, slots, tables.row.edicts);
    formed.vaddr[0] = wordIndex(kind, ed, v, slots, tables.row.edicts);
    const got = run(kind, "address", tables[kind], formed, scratch);
    const expect = kind === "per-edict" ?
      (per[ed].index << 16) | (s & 0xFFFF) :
      wordIndex(kind, ed, s, slots, tables.row.edicts);
    if (got !== expect) {
      throw new Error(kind + " address " + got + " != " + expect);
    }
    run(kind, "storep scalar", tables[kind], formed, scratch);
    if (run(kind, "scalar load", tables[kind], formed, scratch) !== 123) {
      throw new Error(kind + " storep scalar");
    }
    run(kind, "storep vector", tables[kind], formed, scratch);
    if (readX(kind, tables, ed, v, slots) !== 123) {
      throw new Error(kind + " storep vector");
    }
  }
  if (row.ints[ed * slots + v + 1] !== 123) {
    throw new Error("row vector contiguous");
  }
  if (field.ints[(v + 1) * field.edicts + ed] !== 123) {
    throw new Error("field vector strided");
  }
  per[ed].ints.fill(0);
  row.ints.fill(0);
  field.ints.fill(0);
  for (const col of columns.ints) col.fill(0);
}

function readX(kind, tables, ed, v, slots) {
  if (kind === "per-edict") return tables["per-edict"][ed].ints[v];
  if (kind === "row") return tables.row.ints[ed * slots + v];
  if (kind === "field") {
    return tables.field.ints[v * tables.field.edicts + ed];
  }
  const columns = tables.columns;
  return columns.ints[columns.colOf[v]][ed * 3 + columns.compOf[v]];
}

function planOps(edictCount, scalars, vectors, fieldsOfs, n) {
  const edict = new Int32Array(n);
  const scalar = new Int32Array(n);
  const vector = new Int32Array(n);
  const field = new Int32Array(n);
  const value = new Int32Array(n);
  let seed = 0xC0FFEE;
  const next = () => {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return (t ^ t >>> 14) >>> 0;
  };
  const nScalar = scalars.length;
  const nVector = vectors.length;
  const nField = fieldsOfs.length;
  for (let i = 0; i < n; i++) {
    edict[i] = next() % edictCount;
    scalar[i] = scalars[next() % nScalar];
    vector[i] = vectors[next() % nVector];
    field[i] = fieldsOfs[next() % nField];
    value[i] = next() & 0xFFFF;
  }
  return { edict, scalar, vector, field, value, addr: null, vaddr: null };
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
    ofsStrings: view.getInt32(10 * 4, true),
  };
}

function readFields(progs, header) {
  const view = new DataView(progs.buffer, progs.byteOffset, progs.byteLength);
  const out = [];
  for (let i = 0; i < header.numfielddefs; i++) {
    const at = header.ofsFielddefs + i * 8;
    const type = view.getUint16(at, true) & ~DEF_SAVEGLOBAL;
    const ofs = view.getUint16(at + 2, true);
    const nameAt = header.ofsStrings + view.getInt32(at + 4, true);
    out.push({ ofs, type, name: cString(progs, nameAt) });
  }
  return out;
}

function cString(bytes, at) {
  let name = "";
  if (at < 0 || at >= bytes.length) return name;
  for (let i = at; i < bytes.length && bytes[i] !== 0; i++) {
    name += String.fromCharCode(bytes[i]);
  }
  return name;
}

function classify(fieldList, slots) {
  const vectorOfs = [];
  const vectorSeen = new Set();
  const nameOf = new Map();
  for (const field of fieldList) {
    if (nameOf.has(field.ofs) === false && field.ofs < slots) {
      nameOf.set(field.ofs, field.name);
    }
    if (field.type !== EV_VECTOR || field.ofs + 2 >= slots) continue;
    if (vectorSeen.has(field.ofs)) continue;
    vectorSeen.add(field.ofs);
    vectorOfs.push(field.ofs);
  }
  const componentSlots = new Set();
  for (const ofs of vectorOfs) {
    if (ofs + 1 < slots) componentSlots.add(ofs + 1);
    if (ofs + 2 < slots) componentSlots.add(ofs + 2);
  }
  const scalarOfs = [];
  const componentOfs = [];
  const componentOtherNames = [];
  const scalarYz = [];
  let componentNamed = 0;
  let componentOther = 0;
  const seen = new Set();
  for (const field of fieldList) {
    if (field.ofs >= slots || seen.has(field.ofs)) continue;
    seen.add(field.ofs);
    if (vectorSeen.has(field.ofs)) continue;
    const yz = field.name.endsWith("_y") || field.name.endsWith("_z");
    if (componentSlots.has(field.ofs)) {
      componentOfs.push(field.ofs);
      if (yz === true) componentNamed++;
      else {
        componentOther++;
        if (componentOtherNames.length < 8) {
          componentOtherNames.push(field.name + "@" + field.ofs);
        }
      }
    } else {
      scalarOfs.push(field.ofs);
      if (yz === true && scalarYz.length < 8) {
        scalarYz.push(field.name + "@" + field.ofs);
      }
    }
  }
  const covered = new Uint8Array(slots);
  for (const ofs of vectorOfs) {
    covered[ofs] = 1;
    if (ofs + 1 < slots) covered[ofs + 1] = 1;
    if (ofs + 2 < slots) covered[ofs + 2] = 1;
  }
  for (const ofs of scalarOfs) covered[ofs] = 1;
  let uncovered = 0;
  for (let i = 0; i < slots; i++) if (covered[i] === 0) uncovered++;
  let vectorExample = "";
  const origin = vectorOfs.find((ofs) => nameOf.get(ofs) === "origin");
  const shown = origin !== undefined ? origin : vectorOfs[0];
  if (shown !== undefined) {
    vectorExample = nameOf.get(shown) + " @" + shown;
    const y = nameOf.get(shown + 1);
    const z = nameOf.get(shown + 2);
    if (y !== undefined) vectorExample += ", " + y;
    if (z !== undefined) vectorExample += ", " + z;
  }
  return {
    vectorOfs,
    scalarOfs,
    componentOfs,
    componentNamed,
    componentOther,
    componentOtherNames,
    scalarYz,
    uncovered,
    vectorExample,
  };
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
