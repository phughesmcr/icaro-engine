/// <reference lib="dom" />
/**
 * The device's half of a client program's reverbs (src/audio/reverb.ts): each
 * slot's impulse response plays through a ConvolverNode beside the master
 * gain, and a switch between slots fades.
 *
 * Origin: Icaro
 * @module
 */

import type {
  AudioReverbOut,
  ReverbImpulse,
} from "../../ports/audio_device.ts";
import type { WebAudioNodes } from "./web_audio_device.ts";

/** The slots whose convolvers are kept at once, the picked one included */
const REVERB_MAX_LIVE = 4;
/** Seconds a switch between slots takes */
const REVERB_FADE = 0.15;

/** What one slot has in the graph */
interface Tap {
  convolver: ConvolverNode;
  wet: GainNode;
  /** the slot's modification count when the response was made */
  version: number;
  /** the context time it stopped being the pick, or -1 while it is */
  leftAt: number;
}

/** The reverbs of one device's nodes */
export function createWebAudioReverb(nodes: WebAudioNodes): AudioReverbOut {
  /** The taps in the graph, by slot, with the one picked last */
  const taps = new Map<number, Tap>();
  let picked = 0;

  /** Takes a tap out of the graph */
  function drop(slot: number): void {
    const tap = taps.get(slot);
    if (tap === undefined) return;
    taps.delete(slot);
    tap.wet.disconnect();
    tap.convolver.disconnect();
  }

  /** Makes a slot's tap, and connects it beside the master gain */
  function makeTap(
    slot: number,
    version: number,
    props: Float32Array,
    impulse: ReverbImpulse,
  ): Tap {
    const { context, masterGain } = nodes;
    const [left, right] = impulse(props, context.sampleRate);
    const buffer = context.createBuffer(2, left.length, context.sampleRate);
    buffer.copyToChannel(left, 0);
    buffer.copyToChannel(right, 1);
    const convolver = context.createConvolver();
    convolver.normalize = false;
    convolver.buffer = buffer;
    const wet = context.createGain();
    wet.gain.value = 0;
    masterGain.connect(convolver);
    convolver.connect(wet);
    wet.connect(context.destination);
    const tap = { convolver, wet, version, leftAt: -1 };
    taps.set(slot, tap);
    return tap;
  }

  return {
    /** @see FTEQW engine/client/snd_al.c OpenAL_SetEnvironmentReverb */
    select: (slot, version, props, impulse) => {
      const now = nodes.context.currentTime;
      // the ones faded out are taken out of the graph, as a convolver costs
      // while it runs
      for (const [slotNumber, tap] of taps) {
        if (tap.leftAt >= 0 && now - tap.leftAt > REVERB_FADE * 4) {
          drop(slotNumber);
        }
      }

      if (slot === picked) {
        if (slot === 0) return;
      } else if (picked !== 0) {
        const old = taps.get(picked);
        if (old !== undefined) {
          old.wet.gain.setTargetAtTime(0, now, REVERB_FADE / 3);
          old.leftAt = now;
        }
      }
      picked = slot;
      if (slot === 0) return;

      let tap = taps.get(slot);
      if (tap !== undefined && tap.version !== version) {
        // its properties changed: a new response, as a convolver's can't be
        // swapped
        drop(slot);
        tap = undefined;
      }
      if (tap === undefined) {
        // keep few: drop the others
        for (const slotNumber of [...taps.keys()]) {
          if (taps.size < REVERB_MAX_LIVE) break;
          if (slotNumber !== slot) drop(slotNumber);
        }
        tap = makeTap(slot, version, props, impulse);
      } else {
        // a gain-node reset (the underwater filter's) drops the input; this
        // joins it again, and does nothing if it is joined
        nodes.masterGain.connect(tap.convolver);
      }
      tap.leftAt = -1;
      tap.wet.gain.setTargetAtTime(1, now, REVERB_FADE / 3);
    },

    clear: () => {
      for (const slot of [...taps.keys()]) drop(slot);
      picked = 0;
    },
  };
}
