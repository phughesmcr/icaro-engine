// Origin: Icaro
// Where the mixer hears from. Types only: the client fills one
// (src/client/frame.ts clListener).

import type { Model } from "../sim/model/types.ts";

/** Filled by the client before sUpdate (wire/client_setup.ts updateAudio). */
export interface SoundListener {
  readonly origin: Float32Array; // [3]
  readonly forward: Float32Array; // [3]
  readonly right: Float32Array; // [3]
  readonly up: Float32Array; // [3]
  readonly viewentity: number; // cl.viewentity: its sounds aren't spatialized
  readonly worldmodel: Model | null; // listener's leaf; null unless connected
  readonly frametime: number; // hostFrametime (ambient fade)
  readonly forceunderwater: boolean; // cl.forceunderwater (//v_water)
}
