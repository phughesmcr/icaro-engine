// Origin: Icaro
// Files fetched during play, whose use can fail. C reads a file where it
// needs it, so a damaged model's Host_Error unwinds to the frame. After a
// fetch there is no frame to unwind to, so what uses the file waits for one.

import { comEnsureFile } from "./game_files.ts";

const arrived: (() => void)[] = [];

/**
 * Fetches a file, then calls done in the next frame, where a throw is caught
 * as any of that frame's is. A fetch that fails is a file that isn't found.
 */
export function comFetchThen(
  filename: string,
  done: (found: boolean) => void,
): void {
  const arrive = (found: boolean) => {
    arrived.push(() => done(found));
  };
  comEnsureFile(filename).then(arrive, () => arrive(false));
}

/**
 * Hands over the files that have arrived. Every host's frame calls it. After
 * a throw the rest wait for the next frame.
 */
export function comRunFetched(): void {
  while (arrived.length > 0) arrived.shift()!();
}
