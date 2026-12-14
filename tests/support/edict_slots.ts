// The rule that keeps an edict table and its Miski world in step: a slot is
// live in Miski exactly when it is below numEdicts and not free
// (docs/design/stage-7-entity-store.md, "Alloc, free, clear").

import { edLive } from "../../src/vm/edict.ts";
import { type Edict, edRows } from "../../src/vm/progs.ts";

/** Throws, naming the first slot, if the table and its world disagree */
export function assertSlotsInStep(
  table: { edicts: Edict[] | null; numEdicts: number },
  what = "slots",
): void {
  const rows = edRows(table.edicts!);
  if (rows === null) throw new Error(what + ": the table has no Miski world");
  for (let i = 0; i < rows.handles.length; i++) {
    const e = rows[i];
    const expected = i < table.numEdicts && e !== undefined && e.free === false;
    if (edLive(rows, i) !== expected) {
      throw new Error(
        `${what}: slot ${i} is ${expected ? "not " : ""}live in Miski ` +
          `(numEdicts ${table.numEdicts}, free ${e?.free})`,
      );
    }
  }
}
