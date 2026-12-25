/**
 * Temporary folders for the dev tools. Web-only: no C counterpart.
 */

/** A folder that `await using` removes, with what it holds, if it is still there */
export type DevTempDir = AsyncDisposable & { path: string };

/** Makes a temporary folder whose name starts with prefix */
export async function dev_temp_dir(prefix: string): Promise<DevTempDir> {
  const path = await Deno.makeTempDir({ prefix });
  return {
    path,
    [Symbol.asyncDispose]: async () => {
      try {
        await Deno.remove(path, { recursive: true });
      } catch (error) {
        // thrown here, it would hide the error the run ended with
        if (!(error instanceof Deno.errors.NotFound)) throw error;
      }
    },
  };
}
