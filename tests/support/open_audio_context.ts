// A fake audio context where the code takes an AudioContext.

/** `ctx`, a fake with the parts the code under test uses, as an AudioContext */
export const openAudioContext = (ctx: object): AudioContext =>
  ctx as AudioContext;
