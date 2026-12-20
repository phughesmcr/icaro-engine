// Origin: Ironwail Quake/sv_main.c
// The stats QuakeC registers for clients.

import {
  msgWriteByte,
  msgWriteLong,
  msgWriteString,
} from "../net/msg_write.ts";
import {
  MAX_CL_BASE_STATS,
  MAX_CL_STATS,
  STAT_NONCLIENT,
} from "../sim/limits.ts";
import {
  ev_entity,
  ev_ext_integer,
  ev_float,
  ev_string,
  ev_vector,
} from "../vm/opcodes.ts";
import { qFloatToInt, qFormatFloat } from "../vm/qc_sprintf.ts";
import {
  svc_stufftext,
  svc_updatestat,
} from "../net/protocol/protocol_defs.ts";
import { Client, svCustomstats } from "./state.ts";
import { prGetString } from "../vm/progs_strings.ts";
import { prHostError, qcvm } from "../vm/progs.ts";
import { prNumForEdict, prProgToEdict } from "../vm/edict_mem.ts";

/**
 * The longest //sts string sent, so its line fits the client's 1023
 * character stuffcmd buffer: a longer one would lose its newline there.
 */
const MAX_STAT_STRING = 1000;

// SV_CalcStats' results (Ironwail's stack arrays)
const svStatsi = new Int32Array(MAX_CL_STATS);

const svStatsf = new Float32Array(MAX_CL_STATS);

const svStatss = new Array<string>(MAX_CL_STATS).fill("");

/**
 * Ironwail sv_main.c SV_CalcStats, the custom stats only: the built-in ones
 * go in svc_clientdata, and svWriteStats sends nothing below STAT_NONCLIENT.
 * A field outside the edict, which reads stray memory in C, is skipped.
 * @see Ironwail Quake/sv_main.c SV_CalcStats
 */
function svCalcStats(client: Client): void {
  const ent = client.edict!;
  svStatsi.fill(0);
  svStatsf.fill(0);
  svStatss.fill("");

  for (let i = 0; i < svCustomstats.length; i++) {
    const stat = svCustomstats[i];
    const idx = stat.idx;
    // globalstat reads a global, the same for every client
    const global = stat.glob !== undefined;
    const floats = global ? qcvm.prGlobalsFloat : ent._floatView;
    const ints = global ? qcvm.prGlobalsInt : ent._intView;
    const fld = global ? stat.glob! : stat.fld;
    if (fld < 0 || fld + (stat.type === ev_vector ? 3 : 1) > ints.length) {
      continue;
    }
    switch (stat.type) {
      case ev_ext_integer:
        svStatsi[idx] = ints[fld];
        break;
      case ev_entity: {
        // C's NUM_FOR_EDICT range check: a number past the edicts would
        // otherwise be a TypeError here
        const e = prProgToEdict(ints[fld]);
        if (e === undefined) {
          prHostError("prNumForEdict: bad pointer");
        }
        svStatsi[idx] = prNumForEdict(e);
        break;
      }
      case ev_float:
        svStatsf[idx] = floats[fld];
        break;
      case ev_vector:
        // past the last stat C writes beyond the arrays; these drop it
        svStatsf[idx] = floats[fld];
        svStatsf[idx + 1] = floats[fld + 1];
        svStatsf[idx + 2] = floats[fld + 2];
        break;
      case ev_string: // clientstat refuses it, as in Ironwail
        svStatss[idx] = prGetString(ints[fld]);
        break;
    }
  }
}

/**
 * Ironwail sv_main.c SV_WriteStats: the custom stats that changed, as
 * svc_updatestat below MAX_CL_BASE_STATS and otherwise as the stuffed text
 * "//st" and "//sts", which clients parse and other engines skip as comments.
 * @see Ironwail Quake/sv_main.c SV_WriteStats
 */
export function svWriteStats(client: Client): void {
  svCalcStats(client);

  for (let i = STAT_NONCLIENT; i < MAX_CL_STATS; i++) {
    // small cleanup
    if (svStatsi[i] === 0) {
      svStatsi[i] = qFloatToInt(svStatsf[i]);
    } else {
      svStatsf[i] = 0;
    }
    const statsi = svStatsi[i];
    const statsf = svStatsf[i];

    if (statsi !== client.oldstatsI[i] || statsf !== client.oldstatsF[i]) {
      client.oldstatsI[i] = statsi;
      client.oldstatsF[i] = statsf;

      if (statsi !== statsf && statsf !== 0) {
        // didn't round nicely, so send as a float
        msgWriteByte(client.message, svc_stufftext);
        msgWriteString(
          client.message,
          "//st " + i + " " + qFormatFloat("g", 0, -1, -1, statsf) + "\n",
        );
      } else if (i < MAX_CL_BASE_STATS) {
        msgWriteByte(client.message, svc_updatestat);
        msgWriteByte(client.message, i);
        msgWriteLong(client.message, statsi);
      } else {
        msgWriteByte(client.message, svc_stufftext);
        msgWriteString(client.message, "//st " + i + " " + statsi + "\n");
      }
    }

    if (svStatss[i] !== client.oldstatsS[i]) {
      client.oldstatsS[i] = svStatss[i];
      // Deviation: Ironwail sends the string as it is. A quote would end it
      // early and a long one would not fit the client's buffer.
      const value = svStatss[i].replaceAll('"', "'")
        .substring(0, MAX_STAT_STRING);
      msgWriteByte(client.message, svc_stufftext);
      msgWriteString(client.message, "//sts " + i + ' "' + value + '"\n');
    }
  }
}
