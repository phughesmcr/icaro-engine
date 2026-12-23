// Origin: Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c
// Custom stats: clientstat and globalstat, and the registration they share.

import { svCustomstats } from "../state.ts";
import { MAX_CL_STATS } from "../../sim/limits.ts";
import {
  ev_entity,
  ev_ext_integer,
  ev_float,
  ev_string,
  ev_vector,
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
} from "../../vm/opcodes.ts";
import { conWarning } from "../../console/print.ts";
import { edFindGlobal } from "../../vm/edict.ts";
import { prGlobalFloat, prGlobalInt } from "../../vm/progs.ts";
import { prGlobalString } from "../../vm/progs_strings.ts";
import { qFloatToInt } from "../../vm/qc_sprintf.ts";

/**
 * Registers stat `idx` to send the field at `fld`, or the global at `glob`.
 * Deviation: a number that already sends something else is replaced with a
 * warning, where the references say nothing.
 * @see Ironwail Quake/pr_cmds.c PR_CustomStat
 */
function prCustomStat(
  builtin: string,
  idx: number,
  type: number,
  fld: number,
  glob: number | undefined,
): void {
  if (idx < 0 || idx >= MAX_CL_STATS) {
    return;
  }
  // Ironwail's test below; the switch has already refused strings
  const isString = type === ev_string;
  switch (type) {
    case ev_ext_integer:
    case ev_float:
    case ev_vector:
    case ev_entity:
      break;
    default:
      return;
  }

  let i;
  for (i = 0; i < svCustomstats.length; i++) {
    const stat = svCustomstats[i];
    if (
      stat.idx === idx && (stat.type === ev_string) === isString
    ) {
      break;
    }
  }
  if (i === svCustomstats.length) {
    svCustomstats.push({ idx: 0, type: 0, fld: 0 });
  } else if (svCustomstats[i].fld !== fld || svCustomstats[i].glob !== glob) {
    conWarning(
      "%s: stat %i was already in use, and now sends only the new value\n",
      builtin,
      idx,
    );
  }
  const stat = svCustomstats[i];
  stat.idx = idx;
  stat.type = type;
  stat.fld = fld;
  stat.glob = glob;
}

/**
 * void(float num, float type, .__variant fld) clientstat = #232
 *
 * As in Ironwail, QuakeSpasm-Spiked and QuakeSpasm, ev_string is refused,
 * although Arcane Dimensions asks for string stats.
 * @see Ironwail Quake/pr_cmds.c PF_clientstat
 */
export function pfClientstat(): void {
  const idx = qFloatToInt(prGlobalFloat(OFS_PARM0));
  const type = qFloatToInt(prGlobalFloat(OFS_PARM1));
  prCustomStat("clientstat", idx, type, prGlobalInt(OFS_PARM2), undefined);
}

/**
 * void(float num, float type, string name) globalstat = #233 (EXT_CSQC_1):
 * a stat that reads the global `name`, the same for every client. A name the
 * progs has no global of registers nothing, as Quakespasm-Spiked's.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_globalstat
 */
export function pfGlobalstat(): void {
  const idx = qFloatToInt(prGlobalFloat(OFS_PARM0));
  const type = qFloatToInt(prGlobalFloat(OFS_PARM1));
  const def = edFindGlobal(prGlobalString(OFS_PARM2));
  if (def === null) {
    return;
  }
  prCustomStat("globalstat", idx, type, 0, def.ofs);
}

// server/client stuff
