/**
 * Temporary folders for the dev tools. Web-only: no C counterpart.
 */

/** A folder that `await using` removes, with what it holds */
export type DevTempDir = AsyncDisposable & { path: string };

/** Makes a temporary folder whose name starts with prefix */
export async function dev_temp_dir(prefix: string): Promise<DevTempDir> {
  const path = await Deno.makeTempDir({ prefix });
  return {
    path,
    [Symbol.asyncDispose]: () => Deno.remove(path, { recursive: true }),
  };
}
