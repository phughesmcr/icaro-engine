// Origin: Ironwail Quake/snd_mix.c
// Ironwail snd_mix.c S_UnderwaterFilter (3fa96fe), the one-pole
// low-pass over the sound effects while the listener is in a liquid.
//
// Deviation (web-only): there is no software mixer and so no paintbuffer, and
// no native WebAudio node can follow the filter's ramp (a BiquadFilterNode is
// second order, an IIRFilterNode's coefficients are fixed). So the C's loop
// runs here, in an AudioWorklet that snd_dma.ts puts after masterGain. The
// samples are floats, where the C truncates its fixed point to int.
//
// Loaded with audioWorklet.addModule, so it imports nothing.

/** The AudioWorkletGlobalScope's globals, absent outside a worklet */
const scope = globalThis as unknown as {
  registerProcessor?: (name: string, processor: unknown) => void;
  AudioWorkletProcessor?: new () => object;
};

export const WATERFX_PROCESSOR_NAME = "icaro-snd-waterfx";

/**
 * Filters count samples of one side. accum[side] carries over between blocks.
 * input is null while nothing plays: the C's paintbuffer is then silence, and
 * the filter's tail still rings out. alpha 1 is the C's zero intensity: the
 * samples pass through and accum follows the last of them.
 * @see Ironwail Quake/snd_mix.c S_UnderwaterFilter
 */
export function sUnderwaterFilter(
  accum: Float64Array,
  side: number,
  input: Float32Array | null,
  output: Float32Array,
  count: number,
  alpha: number,
): void {
  if (alpha >= 1) {
    for (let i = 0; i < count; i++) {
      output[i] = input !== null ? input[i] : 0;
    }
    if (count > 0) accum[side] = output[count - 1];
    return;
  }

  let a = accum[side];
  for (let i = 0; i < count; i++) {
    a += alpha * ((input !== null ? input[i] : 0) - a);
    output[i] = a;
  }
  // a decaying tail must not linger in denormals
  accum[side] = Math.abs(a) < 1e-20 ? 0 : a;
}

if (
  typeof scope.registerProcessor === "function" &&
  typeof scope.AudioWorkletProcessor === "function"
) {
  scope.registerProcessor(
    WATERFX_PROCESSOR_NAME,
    class extends scope.AudioWorkletProcessor {
      static get parameterDescriptors() {
        return [{
          name: "alpha",
          defaultValue: 1,
          minValue: 0,
          maxValue: 1,
          automationRate: "k-rate",
        }];
      }

      accum = new Float64Array(2);

      process(
        inputs: Float32Array[][],
        outputs: Float32Array[][],
        parameters: Record<string, Float32Array>,
      ): boolean {
        const input = inputs[0];
        const output = outputs[0];
        const alpha = parameters.alpha[0];

        for (let side = 0; side < output.length; side++) {
          const out = output[side];
          sUnderwaterFilter(
            this.accum,
            side,
            side < input.length ? input[side] : null,
            out,
            out.length,
            alpha,
          );
        }

        return true;
      }
    },
  );
}
