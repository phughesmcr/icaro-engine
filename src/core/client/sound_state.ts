// Origin: WinQuake/snd_dma.c; WinQuake/sound.h
// The sound globals snd_dma.c defines and sound.h extern's. In C each is a
// plain global; here they are the fields of one object the sound subsystem
// (sound.ts, snd_dma.ts) owns, under the C names, so the code still reads
// against the reference.
//
// This module imports only types, so snd_dma.ts, snd_mem.ts and the platform
// drivers can import it without changing which modules load, or in which
// order. The object is plain data, every field initialised here in a fixed
// order and none behind an accessor.

import type { dma_t } from "./sound.ts";

export interface sound_state_t {
  /** the channels in use: ambients, dynamics, then statics (S_StaticSound) */
  total_channels: number;
  /**
   * the play clock in shm->speed sample frames; the port takes it from the
   * AudioContext clock (S_UpdatePaintedtime), as it has no mixer
   */
  paintedtime: number;
  /** volatile dma_t * -- points to sn when initialized */
  shm: dma_t | null;
  snd_initialized: boolean;
  /** S_BlockSound / S_UnblockSound nesting count; > 0 while suspended */
  snd_blocked: number;
}

/** The sound state (WinQuake sound.h / snd_dma.c globals). */
export const sound_state: sound_state_t = {
  total_channels: 0,
  paintedtime: 0,
  shm: null,
  snd_initialized: false,
  snd_blocked: 0,
};
