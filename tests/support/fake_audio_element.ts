// The audio element that streamed music plays in.

import { assertExists } from "./assert.ts";

/** A stand-in for HTMLAudioElement */
export class FakeAudio {
  /** the last one made */
  static last: FakeAudio | null = null;
  src = "";
  loop = false;
  volume = 1;
  currentTime = 0;
  onerror: (() => void) | null = null;
  onended: (() => void) | null = null;
  error: { code: number } | null = null;
  readonly plays: string[] = [];
  pauses = 0;
  /** what the next play() does */
  next: "ok" | "blocked" | "missing" = "ok";

  constructor() {
    FakeAudio.last = this;
  }

  play() {
    this.plays.push(this.src);
    const outcome = this.next;
    if (outcome === "blocked") {
      const e = new Error("autoplay");
      e.name = "NotAllowedError";
      return Promise.reject(e);
    }

    if (outcome === "missing") {
      const e = new Error("no source");
      e.name = "NotSupportedError";
      return Promise.reject(e);
    }

    return Promise.resolve();
  }

  pause() {
    this.pauses++;
  }

  /** The current source fails to load, as the browser reports it */
  fail() {
    assertExists(this.onerror, "listens for errors");
    this.onerror();
  }
}

/** The element the music plays in */
export function element(): FakeAudio {
  assertExists(FakeAudio.last, "an element was made");
  return FakeAudio.last;
}
