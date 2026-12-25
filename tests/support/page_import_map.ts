// The import map that index.html gives the page.

import { required } from "./required.ts";

export interface PageImportMap {
  imports: Record<string, string>;
  /** Each vendored module's hash, by its URL from index.html */
  integrity: Record<string, string>;
}

export async function pageImportMap(): Promise<PageImportMap> {
  const html = await Deno.readTextFile(
    new URL("../../apps/web/index.html", import.meta.url),
  );
  const script = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html);
  return JSON.parse(required(script, "index.html's import map")[1]);
}
