// Origin: FTEQW engine/client/pr_clcmd.c; FTEQW engine/client/pr_csqc.c
/**
 * The client program's audio builtins that FTEQW has and QSS has not:
 * `queueaudio` and `getqueuedaudiotime` (snd_stream.ts) and `setup_reverb`
 * (snd_reverb.ts). All three are bound by name.
 *
 * The data and the reverb's properties are read from the program's memory by
 * a pointer, as FTEQW does. A version 6 program's memory is its string table,
 * and a string's value is an offset into it, so that is a pointer here; a
 * later PR (version 7 programs) gives the VM more memory behind the same
 * check.
 *
 * @module
 */

import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_RETURN,
} from "../progs/pr_comp.ts";
import { prRunError } from "../progs/pr_exec.ts";
import {
  prGlobalFloat,
  prGlobalInt,
  prSetGlobalFloat,
} from "../progs/progs.ts";
import { type Builtin, qcvm } from "../progs/progs_state.ts";
import { sReverbClear, sReverbSetup } from "../sound/snd_reverb.ts";
import {
  sStreamQueue,
  sStreamQueued,
  sStreamSampleBytes,
  sStreamStop,
  STREAM_MAX_FRAMES,
} from "../sound/snd_stream.ts";

/**
 * Bytes of the program's memory at a pointer, which must lie wholly inside it
 * @see FTEQW engine/common/pr_bgcmd.c PR_GetReadQCPtr
 */
function csqcReadPointer(
  who: string,
  pointer: number,
  size: number,
): Uint8Array {
  if (
    pointer < 0 || size < 0 || pointer + size > qcvm.prStringsSize
  ) {
    prRunError(`${who}: invalid pointer`);
  }
  return qcvm.prStringsData.subarray(pointer, pointer + size);
}

/**
 * queueaudio (by name): (int hz, int channels, int type, void *data, int
 * frames) plays frames of samples after what is already queued. type is 8
 * (unsigned bytes), -8, -16 (signed, little-endian) or 288 (floats). Returns 1,
 * -1 for a bad rate, channel count or frame count, -2 for a type that is not
 * supported, and 0 when the queue is full (a deviation, see snd_stream.ts).
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_queueaudio
 */
function pfQueueaudio(): void {
  const hz = prGlobalInt(OFS_PARM0);
  const channels = prGlobalInt(OFS_PARM1);
  const type = prGlobalInt(OFS_PARM2);
  const pointer = prGlobalInt(OFS_PARM3);
  const frames = prGlobalInt(OFS_PARM4);

  // FTEQW checks these before it reads the pointer
  if (
    hz < 1 || (channels !== 1 && channels !== 2) || frames <= 0 ||
    frames > STREAM_MAX_FRAMES
  ) {
    prSetGlobalFloat(OFS_RETURN, -1);
    return;
  }
  const width = sStreamSampleBytes(type);
  if (width === 0) {
    prSetGlobalFloat(OFS_RETURN, -2);
    return;
  }

  const bytes = csqcReadPointer(
    "PF_cl_queueaudio",
    pointer,
    frames * channels * width,
  );
  prSetGlobalFloat(
    OFS_RETURN,
    sStreamQueue(hz, channels, type, bytes, frames),
  );
}

/**
 * getqueuedaudiotime (by name): () the seconds of audio queued and not yet
 * played
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_getqueuedaudiotime
 */
function pfGetqueuedaudiotime(): void {
  prSetGlobalFloat(OFS_RETURN, sStreamQueued());
}

/**
 * setup_reverb (by name): (float slot, void *properties, int size) sets what
 * a slot sounds like, from the EAX reverb struct (snd_reverb.ts); a size
 * under the struct's leaves the rest zero, and a size over it is cut. A slot
 * past 1023 is ignored. Pick the slot with SetListener's fifth argument.
 * @see FTEQW engine/client/pr_csqc.c PF_cs_setupreverb
 */
function pfSetupReverb(): void {
  const slot = prGlobalFloat(OFS_PARM0) | 0;
  const pointer = prGlobalInt(OFS_PARM1);
  const size = prGlobalInt(OFS_PARM2);
  const bytes = csqcReadPointer("PF_cs_setupreverb", pointer, size);
  sReverbSetup(slot, bytes, size);
}

/** The audio builtins, all by name */
export const csqcAudioRows: [string, Builtin, number][] = [
  ["queueaudio", pfQueueaudio, 0],
  ["getqueuedaudiotime", pfGetqueuedaudiotime, 0],
  ["setup_reverb", pfSetupReverb, 0],
];

/** Drops what a program left: its queued audio and its reverbs */
export function csqcAudioClear(): void {
  sStreamStop();
  sReverbClear();
}
