// A fake audio context where the code takes an AudioContext.

import { stubGlobal } from "./stub_global.ts";

/** `ctx`, as the page's AudioContext constructor would give it */
export function openAudioContext(ctx: object): AudioContext {
  using _constructor = stubGlobal("AudioContext", function () {
    return ctx;
  });
  return new AudioContext();
}
