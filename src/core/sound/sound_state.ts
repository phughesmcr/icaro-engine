/**
 * The sound globals `snd_dma.ts` owns, as the fields of one object under their
 * C names.
 *
 * Origin: WinQuake/snd_dma.c; WinQuake/sound.h
 *
 * @module
 */

export interface sound_state_t {
  /** the channels in use: ambients, dynamics, then statics (S_StaticSound) */
  total_channels: number;
  /**
   * the play clock in SND_SPEED sample frames; the port takes it from the
   * AudioContext clock (S_UpdatePaintedtime), as it has no mixer
   */
  paintedtime: number;
  /** S_BlockSound / S_UnblockSound nesting count; > 0 while suspended */
  snd_blocked: number;
}

export const sound_state: sound_state_t = {
  total_channels: 0,
  paintedtime: 0,
  snd_blocked: 0,
};
