// Origin: Icaro
//
// Field-layout spike, not an engine change and not a tools/bench entry.
// tools/bench benches carry checksums (docs/wiki/perf.md); this file must
// not, so bench-ab does not run it.
//
// Five layouts, same progs and the same planned indices:
//   per-edict  Edict's ArrayBuffer (src/vm/progs.ts) and the
//              OP_LOAD_* / OP_STOREP_* / OP_ADDRESS paths in pr_exec.ts
//   row        one Int32Array/Float32Array, index ed * entityfields + ofs,
//              clear is one fill of that row (C's sv.edicts)
//   field      one pair, index ofs * edicts + ed; one entity is not contiguous
//   columns    one typed array per field, a vector three contiguous words,
//              found through three offset tables (colOf, strideOf, compOf)
//   direct     one typed array per field word, cols[ofs][ed], no tables
//
// Per-edict versus columns mixes layout with "one object and two views per
// edict". Row versus field drops that, so the table can tell them apart.
// Columns versus direct on the scalar rows is what the offset tables cost. A
// vector in direct is three arrays, so its vector rows are a different layout.
//
// Two edict patterns: random (every op picks an edict) and run N (N ops in a
// row on one edict, as QuakeC does with self.*). Single-op rows draw fields
// uniformly. The mix rows run MIX below and draw fields by how often this
// progs.dat names them in a statement, which is not a count of what runs.
//
//   deno run --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE \
//       tools/spikes/column_fields.js

import { DataDir_Get } from "../../src/platform/deno/data_dir.ts";

const EV_VECTOR = 3;
const DEF_SAVEGLOBAL = 1 << 15;
const SWEEPS = 7;
const RUNS = 5;
const ITERS = 1_000_000;
const CLEAR_ITERS = 100_000;
const RUN_LENGTHS = [1, 8];
const MIX_RUN_LENGTHS = [1, 4, 8, 16];
const EXTRA_EDICTS = 8000;
const KINDS = ["per-edict", "row", "field", "columns", "direct"];
const OP_NAMES = [
  "scalar load",
  "scalar store",
  "vector load",
  "vector store",
  "address",
  "storep scalar",
  "storep vector",
];
// One block of eight field ops. l = load, s = OP_ADDRESS then OP_STOREP,
// F = one word, V = vector. In proportion to the statement counts in
// LibreQuake's progs.dat, which the spike prints; an s counts as one op.
const MIX = "lF sF lF lV sF lF sV sF";
const MIX_CLASSES = ["lF", "lV", "sF", "sV"];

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
/** The global OP_ADDRESS writes and OP_STOREP reads */
const pointer = new Int32Array(1);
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
const refs = readFieldRefs(progsBytes, header, fields.vectorOfs);
console.log(
  "field statements: " +
    MIX_CLASSES.map((c) => c + " " + refs[c].length).join(", ") +
    "; mix block: " + MIX,
);
console.log(
  "ns per op, median (min-max) of " + SWEEPS + " sweeps, each the median of " +
    RUNS + " runs of " + ITERS + " ops (clear: " + CLEAR_ITERS + ")",
);

const cases = [];
for (const edictCount of counts) {
  const tables = buildAll(edictCount, header.entityfields, parsed);
  check(tables, scalarPool, fields.vectorOfs, header.entityfields);
  const rows = [];
  for (const runLength of MIX_RUN_LENGTHS) {
    const plan = planOps(
      edictCount,
      runLength,
      scalarPool,
      fields.vectorOfs,
      addressOfs,
      refs,
    );
    const pointers = formPointers(plan, header.entityfields, edictCount);
    const pattern = runLength === 1 ? "random" : "run " + runLength;
    if (RUN_LENGTHS.includes(runLength)) {
      for (const name of OP_NAMES) {
        rows.push({ pattern, name, plan, pointers, iters: ITERS });
      }
    }
    rows.push({ pattern, name: "mix", plan, pointers, iters: ITERS });
    if (runLength === 1) {
      rows.push({
        pattern,
        name: "clear one entity",
        plan,
        pointers,
        iters: CLEAR_ITERS,
      });
    }
  }
  for (const row of rows) {
    row.samples = Object.fromEntries(KINDS.map((kind) => [kind, []]));
  }
  cases.push({ edictCount, tables, rows });
}

// Sweep -1 is warmup: every layout and op has run before any is timed. The
// sweeps are the outer loop so that drift lands on every layout alike, and the
// layout order rotates so that none always follows the same neighbour.
for (let sweep = -1; sweep < SWEEPS; sweep++) {
  for (const { tables, rows } of cases) {
    for (const row of rows) {
      for (let k = 0; k < KINDS.length; k++) {
        const kind = KINDS[(k + sweep + KINDS.length) % KINDS.length];
        const ns = timeCell(kind, row, tables[kind]);
        if (sweep >= 0) row.samples[kind].push(ns);
      }
    }
  }
}

for (const { edictCount, rows } of cases) {
  report(
    edictCount === mapEdicts ?
      edictCount + " from " + mapName :
      edictCount + " (same progs, not the map lump)",
    rows,
  );
}

if (Number.isFinite(kept) === false) throw new Error("sink");

function report(label, rows) {
  console.log("");
  console.log("### " + label + " edicts");
  console.log("");
  console.log("| pattern | op | " + KINDS.join(" | ") + " |");
  console.log("| --- | --- |" + " ---: |".repeat(KINDS.length));
  for (const row of rows) {
    const cells = KINDS.map((kind) => {
      const sorted = row.samples[kind].toSorted((a, b) => a - b);
      const digits = row.name === "clear one entity" ? 0 : 2;
      return sorted[sorted.length >> 1].toFixed(digits) + " (" +
        sorted[0].toFixed(digits) + "-" +
        sorted[sorted.length - 1].toFixed(digits) + ")";
    });
    console.log(
      "| " + row.pattern + " | " + row.name + " | " + cells.join(" | ") + " |",
    );
  }
}

function formPointers(plan, slots, edictCount) {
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
  return pointers;
}

/** Median ns per op of RUNS runs of one layout on one row */
function timeCell(kind, row, table) {
  const { plan, name, iters } = row;
  plan.addr = row.pointers[kind].addr;
  plan.vaddr = row.pointers[kind].vaddr;
  plan.n = iters;
  return timeIt(() => {
    kept += run(kind, name, table, plan, scratch);
  }) * 1e6 / iters;
}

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

function run(kind, name, table, ops, out) {
  if (kind === "per-edict") return runPerEdict(name, table, ops, out);
  if (kind === "row") return runRow(name, table, ops, out);
  if (kind === "columns") return runColumns(name, table, ops, out);
  if (kind === "field") return runField(name, table, ops, out);
  if (kind === "direct") return runDirect(name, table, ops, out);
  throw new Error(kind);
}

function runPerEdict(name, table, ops, out) {
  const n = ops.n;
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
  } else if (name === "mix") {
    const scalar = ops.mixScalar;
    const vector = ops.mixVector;
    const value = ops.value;
    for (let i = 0; i < n; i += 8) {
      sink += table[edict[i + 0]].ints[scalar[i + 0]];
      {
        pointer[0] = (table[edict[i + 1]].index << 16) | scalar[i + 1];
        const p = pointer[0];
        table[(p >> 16) & 0xFFFF].ints[p & 0xFFFF] = value[i + 1];
      }
      sink += table[edict[i + 2]].ints[scalar[i + 2]];
      {
        const fv = table[edict[i + 3]].floats;
        const ofs = vector[i + 3];
        out[0] = fv[ofs];
        out[1] = fv[ofs + 1];
        out[2] = fv[ofs + 2];
        sink += out[0];
      }
      {
        pointer[0] = (table[edict[i + 4]].index << 16) | scalar[i + 4];
        const p = pointer[0];
        table[(p >> 16) & 0xFFFF].ints[p & 0xFFFF] = value[i + 4];
      }
      sink += table[edict[i + 5]].ints[scalar[i + 5]];
      {
        pointer[0] = (table[edict[i + 6]].index << 16) | vector[i + 6];
        const p = pointer[0];
        const iv = table[(p >> 16) & 0xFFFF].ints;
        const ofs = p & 0xFFFF;
        const v = value[i + 6];
        iv[ofs] = v;
        iv[ofs + 1] = v;
        iv[ofs + 2] = v;
      }
      {
        pointer[0] = (table[edict[i + 7]].index << 16) | scalar[i + 7];
        const p = pointer[0];
        table[(p >> 16) & 0xFFFF].ints[p & 0xFFFF] = value[i + 7];
      }
    }
  } else if (name === "clear one entity") {
    for (let i = 0; i < n; i++) table[edict[i]].ints.fill(0);
  } else {
    throw new Error(name);
  }
  return sink;
}

function runRow(name, table, ops, out) {
  const n = ops.n;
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
  } else if (name === "mix") {
    const scalar = ops.mixScalar;
    const vector = ops.mixVector;
    const value = ops.value;
    for (let i = 0; i < n; i += 8) {
      sink += ints[edict[i + 0] * slots + scalar[i + 0]];
      {
        pointer[0] = edict[i + 1] * slots + scalar[i + 1];
        ints[pointer[0]] = value[i + 1];
      }
      sink += ints[edict[i + 2] * slots + scalar[i + 2]];
      {
        const base = edict[i + 3] * slots + vector[i + 3];
        out[0] = floats[base];
        out[1] = floats[base + 1];
        out[2] = floats[base + 2];
        sink += out[0];
      }
      {
        pointer[0] = edict[i + 4] * slots + scalar[i + 4];
        ints[pointer[0]] = value[i + 4];
      }
      sink += ints[edict[i + 5] * slots + scalar[i + 5]];
      {
        pointer[0] = edict[i + 6] * slots + vector[i + 6];
        const base = pointer[0];
        const v = value[i + 6];
        ints[base] = v;
        ints[base + 1] = v;
        ints[base + 2] = v;
      }
      {
        pointer[0] = edict[i + 7] * slots + scalar[i + 7];
        ints[pointer[0]] = value[i + 7];
      }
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
  const n = ops.n;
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
  } else if (name === "mix") {
    const scalar = ops.mixScalar;
    const vector = ops.mixVector;
    const value = ops.value;
    for (let i = 0; i < n; i += 8) {
      sink += ints[scalar[i + 0] * count + edict[i + 0]];
      {
        pointer[0] = scalar[i + 1] * count + edict[i + 1];
        ints[pointer[0]] = value[i + 1];
      }
      sink += ints[scalar[i + 2] * count + edict[i + 2]];
      {
        const base = vector[i + 3] * count + edict[i + 3];
        out[0] = floats[base];
        out[1] = floats[base + count];
        out[2] = floats[base + count * 2];
        sink += out[0];
      }
      {
        pointer[0] = scalar[i + 4] * count + edict[i + 4];
        ints[pointer[0]] = value[i + 4];
      }
      sink += ints[scalar[i + 5] * count + edict[i + 5]];
      {
        pointer[0] = vector[i + 6] * count + edict[i + 6];
        const base = pointer[0];
        const v = value[i + 6];
        ints[base] = v;
        ints[base + count] = v;
        ints[base + count * 2] = v;
      }
      {
        pointer[0] = scalar[i + 7] * count + edict[i + 7];
        ints[pointer[0]] = value[i + 7];
      }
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
  const n = ops.n;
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
  } else if (name === "mix") {
    const scalar = ops.mixScalar;
    const vector = ops.mixVector;
    const value = ops.value;
    for (let i = 0; i < n; i += 8) {
      {
        const ofs = scalar[i + 0];
        sink += cols[colOf[ofs]][edict[i + 0] * strideOf[ofs] + compOf[ofs]];
      }
      {
        pointer[0] = (edict[i + 1] << 16) | scalar[i + 1];
        const p = pointer[0];
        const ofs = p & 0xFFFF;
        const ed = (p >> 16) & 0xFFFF;
        cols[colOf[ofs]][ed * strideOf[ofs] + compOf[ofs]] = value[i + 1];
      }
      {
        const ofs = scalar[i + 2];
        sink += cols[colOf[ofs]][edict[i + 2] * strideOf[ofs] + compOf[ofs]];
      }
      {
        const base = edict[i + 3] * 3;
        const fv = table.floats[colOf[vector[i + 3]]];
        out[0] = fv[base];
        out[1] = fv[base + 1];
        out[2] = fv[base + 2];
        sink += out[0];
      }
      {
        pointer[0] = (edict[i + 4] << 16) | scalar[i + 4];
        const p = pointer[0];
        const ofs = p & 0xFFFF;
        const ed = (p >> 16) & 0xFFFF;
        cols[colOf[ofs]][ed * strideOf[ofs] + compOf[ofs]] = value[i + 4];
      }
      {
        const ofs = scalar[i + 5];
        sink += cols[colOf[ofs]][edict[i + 5] * strideOf[ofs] + compOf[ofs]];
      }
      {
        pointer[0] = (edict[i + 6] << 16) | vector[i + 6];
        const p = pointer[0];
        const ofs = p & 0xFFFF;
        const base = ((p >> 16) & 0xFFFF) * 3 + compOf[ofs];
        const iv = cols[colOf[ofs]];
        const v = value[i + 6];
        iv[base] = v;
        iv[base + 1] = v;
        iv[base + 2] = v;
      }
      {
        pointer[0] = (edict[i + 7] << 16) | scalar[i + 7];
        const p = pointer[0];
        const ofs = p & 0xFFFF;
        const ed = (p >> 16) & 0xFFFF;
        cols[colOf[ofs]][ed * strideOf[ofs] + compOf[ofs]] = value[i + 7];
      }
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

function runDirect(name, table, ops, out) {
  const n = ops.n;
  const cols = table.ints;
  const floats = table.floats;
  const edict = ops.edict;
  let sink = 0;
  if (name === "scalar load") {
    const scalar = ops.scalar;
    for (let i = 0; i < n; i++) sink += cols[scalar[i]][edict[i]];
  } else if (name === "scalar store") {
    const scalar = ops.scalar;
    const value = ops.value;
    for (let i = 0; i < n; i++) cols[scalar[i]][edict[i]] = value[i];
  } else if (name === "vector load") {
    const vector = ops.vector;
    for (let i = 0; i < n; i++) {
      const ofs = vector[i];
      const ed = edict[i];
      out[0] = floats[ofs][ed];
      out[1] = floats[ofs + 1][ed];
      out[2] = floats[ofs + 2][ed];
      sink += out[0];
    }
  } else if (name === "vector store") {
    const vector = ops.vector;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const ofs = vector[i];
      const ed = edict[i];
      const v = value[i];
      cols[ofs][ed] = v;
      cols[ofs + 1][ed] = v;
      cols[ofs + 2][ed] = v;
    }
  } else if (name === "address") {
    const field = ops.field;
    for (let i = 0; i < n; i++) {
      sink += (edict[i] << 16) | (field[i] & 0xFFFF);
    }
  } else if (name === "storep scalar") {
    const addr = ops.addr;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const packed = addr[i];
      cols[packed & 0xFFFF][(packed >> 16) & 0xFFFF] = value[i];
    }
  } else if (name === "storep vector") {
    const addr = ops.vaddr;
    const value = ops.value;
    for (let i = 0; i < n; i++) {
      const packed = addr[i];
      const ofs = packed & 0xFFFF;
      const ed = (packed >> 16) & 0xFFFF;
      const v = value[i];
      cols[ofs][ed] = v;
      cols[ofs + 1][ed] = v;
      cols[ofs + 2][ed] = v;
    }
  } else if (name === "mix") {
    const scalar = ops.mixScalar;
    const vector = ops.mixVector;
    const value = ops.value;
    for (let i = 0; i < n; i += 8) {
      sink += cols[scalar[i + 0]][edict[i + 0]];
      {
        pointer[0] = (edict[i + 1] << 16) | scalar[i + 1];
        const p = pointer[0];
        cols[p & 0xFFFF][(p >> 16) & 0xFFFF] = value[i + 1];
      }
      sink += cols[scalar[i + 2]][edict[i + 2]];
      {
        const ofs = vector[i + 3];
        const ed = edict[i + 3];
        out[0] = floats[ofs][ed];
        out[1] = floats[ofs + 1][ed];
        out[2] = floats[ofs + 2][ed];
        sink += out[0];
      }
      {
        pointer[0] = (edict[i + 4] << 16) | scalar[i + 4];
        const p = pointer[0];
        cols[p & 0xFFFF][(p >> 16) & 0xFFFF] = value[i + 4];
      }
      sink += cols[scalar[i + 5]][edict[i + 5]];
      {
        pointer[0] = (edict[i + 6] << 16) | vector[i + 6];
        const p = pointer[0];
        const ofs = p & 0xFFFF;
        const ed = (p >> 16) & 0xFFFF;
        const v = value[i + 6];
        cols[ofs][ed] = v;
        cols[ofs + 1][ed] = v;
        cols[ofs + 2][ed] = v;
      }
      {
        pointer[0] = (edict[i + 7] << 16) | scalar[i + 7];
        const p = pointer[0];
        cols[p & 0xFFFF][(p >> 16) & 0xFFFF] = value[i + 7];
      }
    }
  } else if (name === "clear one entity") {
    const nCols = cols.length;
    for (let i = 0; i < n; i++) {
      const ed = edict[i];
      for (let c = 0; c < nCols; c++) cols[c][ed] = 0;
    }
  } else {
    throw new Error(name);
  }
  return sink;
}

function wordIndex(kind, ed, ofs, slots, edictCount) {
  if (kind === "per-edict" || kind === "columns" || kind === "direct") {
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
    direct: buildDirect(edictCount, slots),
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

function buildDirect(edictCount, slots) {
  const ints = [];
  const floats = [];
  for (let ofs = 0; ofs < slots; ofs++) {
    const buffer = new ArrayBuffer(edictCount * 4);
    ints.push(new Int32Array(buffer));
    floats.push(new Float32Array(buffer));
  }
  return { ints, floats };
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

  const direct = tables.direct;
  direct.floats[s][ed] = 1.25;
  if (direct.ints[s][ed] === 0) throw new Error("direct views do not alias");

  const formed = {
    n: 1,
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
    if (readWord(kind, tables, ed, v, slots) !== 123) {
      throw new Error(kind + " storep vector");
    }
  }
  if (row.ints[ed * slots + v + 1] !== 123) {
    throw new Error("row vector contiguous");
  }
  if (field.ints[(v + 1) * field.edicts + ed] !== 123) {
    throw new Error("field vector strided");
  }
  // One mix block, distinct fields per op: every layout must load the same
  // sum and leave the stored words where its own index formula puts them.
  const block = {
    n: 8,
    edict: new Int32Array(8).fill(ed),
    mixScalar: new Int32Array(8),
    mixVector: new Int32Array(8),
    value: Int32Array.from({ length: 8 }, (_, k) => 100 + k),
  };
  for (let k = 0; k < 8; k++) {
    block.mixScalar[k] = scalars[k];
    block.mixVector[k] = vectors[k];
  }
  let first;
  for (const kind of KINDS) {
    clearTable(tables[kind], kind);
    const sum = run(kind, "mix", tables[kind], block, scratch);
    first ??= sum;
    if (sum !== first) throw new Error(kind + " mix loads " + sum);
    if (readWord(kind, tables, ed, scalars[1], slots) !== 101) {
      throw new Error(kind + " mix scalar store");
    }
    if (readWord(kind, tables, ed, vectors[6] + 2, slots) !== 106) {
      throw new Error(kind + " mix vector store");
    }
    clearTable(tables[kind], kind);
  }
}

function clearTable(table, kind) {
  if (kind === "per-edict") {
    for (const edict of table) edict.ints.fill(0);
  } else if (kind === "row" || kind === "field") {
    table.ints.fill(0);
  } else {
    for (const col of table.ints) col.fill(0);
  }
}

function readWord(kind, tables, ed, ofs, slots) {
  if (kind === "per-edict") return tables["per-edict"][ed].ints[ofs];
  if (kind === "row") return tables.row.ints[ed * slots + ofs];
  if (kind === "field") {
    return tables.field.ints[ofs * tables.field.edicts + ed];
  }
  if (kind === "direct") return tables.direct.ints[ofs][ed];
  if (kind !== "columns") throw new Error(kind);
  const columns = tables.columns;
  const stride = columns.strideOf[ofs];
  return columns.ints[columns.colOf[ofs]][ed * stride + columns.compOf[ofs]];
}

function planOps(
  edictCount,
  runLength,
  scalars,
  vectors,
  fieldsOfs,
  refs,
) {
  const edict = new Int32Array(ITERS);
  const scalar = new Int32Array(ITERS);
  const vector = new Int32Array(ITERS);
  const field = new Int32Array(ITERS);
  const value = new Int32Array(ITERS);
  const mixScalar = new Int32Array(ITERS);
  const mixVector = new Int32Array(ITERS);
  const mix = MIX.split(" ");
  let seed = 0xC0FFEE;
  const next = () => {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return (t ^ t >>> 14) >>> 0;
  };
  const pick = (pool) => pool[next() % pool.length];
  let held = 0;
  for (let i = 0; i < ITERS; i++) {
    if (i % runLength === 0) held = next() % edictCount;
    edict[i] = held;
    scalar[i] = pick(scalars);
    vector[i] = pick(vectors);
    field[i] = pick(fieldsOfs);
    value[i] = next() & 0xFFFF;
    // Each mix slot reads only the array for its own class.
    const op = mix[i % mix.length];
    if (op.endsWith("F")) mixScalar[i] = pick(refs[op]);
    else mixVector[i] = pick(refs[op]);
  }
  return {
    n: ITERS,
    edict,
    scalar,
    vector,
    field,
    value,
    mixScalar,
    mixVector,
    addr: null,
    vaddr: null,
  };
}

/**
 * The field offset of every load and every OP_ADDRESS/OP_STOREP pair in the
 * statements, one entry per statement, by mix class. An offset is the value the
 * progs file gives the statement's field global; zero is skipped, because a
 * field held in a parameter or local is zero there.
 */
function readFieldRefs(progs, head, vectorOfs) {
  const view = new DataView(progs.buffer, progs.byteOffset, progs.byteLength);
  const statement = (i) => {
    const at = head.ofsStatements + i * 8;
    return {
      op: view.getUint16(at, true),
      b: view.getUint16(at + 4, true),
      c: view.getUint16(at + 6, true),
    };
  };
  const refs = { lF: [], lV: [], sF: [], sV: [] };
  const vectorSet = new Set(vectorOfs);
  for (let i = 0; i < head.numStatements; i++) {
    const { op, b, c } = statement(i);
    const load = op >= 24 && op <= 29;
    if (load === false && op !== 30) continue;
    const ofs = view.getInt32(head.ofsGlobals + b * 4, true);
    if (ofs <= 0 || ofs >= head.entityfields) continue;
    let vector = op === 25;
    if (load === false) {
      // The OP_STOREP_* that takes this pointer says how wide the store is.
      let j = i + 1;
      while (j < head.numStatements) {
        const later = statement(j++);
        if (later.op >= 37 && later.op <= 42 && later.b === c) {
          vector = later.op === 38;
          break;
        }
      }
    }
    if (vector && vectorSet.has(ofs) === false) continue;
    refs[(load ? "l" : "s") + (vector ? "V" : "F")].push(ofs);
  }
  for (const name of MIX_CLASSES) {
    if (refs[name].length === 0) throw new Error("no " + name + " statements");
  }
  return refs;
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
    ofsStatements: view.getInt32(2 * 4, true),
    numStatements: view.getInt32(3 * 4, true),
    ofsGlobals: view.getInt32(12 * 4, true),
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
