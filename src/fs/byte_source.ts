/**
 * Where `PakFileSystem` gets bytes from. A path is the player's storage, this
 * machine's disk (Deno) or a web server, and everything that depends on which
 * is decided here: a read, the names at the top of a folder, and a stat. What
 * to ask for (listings, probes, search order) stays with the caller.
 *
 * Origin: Icaro
 *
 * @module
 */

/** A path's kind and size on disk, as `Deno.statSync` reports them. */
export interface DiskStat {
  isFile: boolean;
  isDirectory: boolean;
  size: number;
}

/**
 * Whether a web server's answer to a request for a file nobody listed is its
 * fallback page, not the file. A single-page host answers every missing path
 * with 200 and its `index.html`, and a proxy may answer 200 with nothing: a
 * missing file would then count as found. A reply typed `text/html`, an empty
 * body, or a body that starts with `<` (as HTML does, when the host sends no
 * type or a `text/*` one) is no game file: none of Quake's formats starts with
 * `<` and a binary type, and a real 0-byte file is no `progs.dat`. Applied
 * where Icaro asks for a name on a guess (probes), never to a file a listing,
 * the disk or the player's storage names.
 */
export function isFallbackPage(
  contentType: string | null,
  bytes: Uint8Array,
): boolean {
  const type = contentType === null ? "" : contentType.toLowerCase();
  if (type.startsWith("text/html")) return true;
  if (bytes.length === 0) return true;
  return bytes[0] === 0x3c /* '<' */ &&
    (type === "" || type.startsWith("text/"));
}

/** Whether `e` says a file on disk is not there. */
export function isDiskNotFound(e: unknown): boolean {
  return typeof Deno !== "undefined" && e instanceof Deno.errors.NotFound;
}

/** How many folders deep `ByteSource.walk` goes */
const MAX_WALK_DEPTH = 8;

/** Reads bytes from the player's storage, the disk or a web server. */
export class ByteSource {
  readonly #fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly #stored: (url: string) => Blob | undefined;

  /**
   * `fetch` makes a web request; `stored` returns the player's stored copy of
   * a lower-case path, or `undefined`.
   */
  constructor(
    fetch: (url: string, init?: RequestInit) => Promise<Response>,
    stored: (url: string) => Blob | undefined,
  ) {
    this.#fetch = fetch;
    this.#stored = stored;
  }

  /** Whether `url` names a file on this machine's disk (Deno, not a URL). */
  isDisk(url: string): boolean {
    return typeof Deno !== "undefined" && !/^https?:/.test(url);
  }

  /**
   * What `path` is on disk, or `null` when it isn't there, or isn't a disk
   * path.
   */
  stat(path: string): DiskStat | null {
    if (!this.isDisk(path)) return null;
    try {
      return Deno.statSync(path);
    } catch {
      return null;
    }
  }

  /** The size of the disk file `path`; throws when it isn't there. */
  diskSize(path: string): number {
    return Deno.statSync(path).size;
  }

  /**
   * The names at the top of the disk folder `path` that are regular files
   * (`"file"`), anything but a folder (`"notdir"`) or folders (`"dir"`); none
   * when it isn't there, or isn't a disk path.
   */
  list(path: string, kind: "file" | "notdir" | "dir"): string[] {
    if (!this.isDisk(path)) return [];
    const names: string[] = [];
    try {
      for (const entry of Deno.readDirSync(path)) {
        const wanted = kind === "file" ?
          entry.isFile :
          kind === "dir" ?
          entry.isDirectory :
          !entry.isDirectory;
        if (wanted) names.push(entry.name);
      }
    } catch {
      // no such directory
    }
    return names;
  }

  /**
   * The regular files under the disk folder `root` whose path from it (with
   * `/`) `accept` takes, with their sizes, in name order within a folder.
   * Symbolic links and names that start with `.` are not followed or listed.
   * It looks at no more than
   * `budget.left` folder entries, which it spends, and goes no deeper than
   * `MAX_WALK_DEPTH` folders; `deep` false stays in `root`. None when it
   * isn't there, or isn't a disk path.
   */
  walk(
    root: string,
    accept: (relative: string) => boolean,
    budget: { left: number },
    deep: boolean,
  ): [string, number][] {
    const found: [string, number][] = [];
    if (!this.isDisk(root)) return found;
    const visit = (folder: string, prefix: string, depth: number): void => {
      const files: string[] = [];
      const subs: string[] = [];
      try {
        for (const entry of Deno.readDirSync(folder)) {
          // hidden paths: as Quakespasm-Spiked's COM_ListFiles and the web
          // listing (Serve_ListLooseFiles) skip them
          if (entry.name.charCodeAt(0) === 46) continue;
          if (budget.left <= 0) break;
          budget.left--;
          if (entry.isDirectory) {
            subs.push(entry.name);
          } else if (entry.isFile && accept(prefix + entry.name)) {
            files.push(entry.name);
          }
        }
      } catch {
        return; // no such directory, or not readable
      }
      files.sort(); // the disk gives them in an order of its own
      for (const name of files) {
        try {
          found.push([
            prefix + name,
            Deno.statSync(folder + "/" + name).size,
          ]);
        } catch {
          // gone since it was listed
        }
      }
      if (deep === false || depth >= MAX_WALK_DEPTH) return;
      subs.sort();
      for (const name of subs) {
        visit(folder + "/" + name, prefix + name + "/", depth + 1);
      }
    };
    visit(root.replace(/\/+$/, ""), "", 0);
    return found;
  }

  /** The bytes of the disk file `path` now, or `null`; as C opens it. */
  readDiskSync(path: string): Uint8Array | null {
    try {
      return Deno.readFileSync(path);
    } catch {
      return null;
    }
  }

  /**
   * A file's bytes, or throws: the disk's for a disk path, else the web
   * server's (an error naming the HTTP status when it says no). Not the
   * player's storage.
   */
  async readWhole(url: string): Promise<Uint8Array> {
    if (this.isDisk(url)) return await Deno.readFile(url);
    const response = await this.#fetch(url);
    if (!response.ok) throw new Error("HTTP " + response.status);
    return new Uint8Array(await response.arrayBuffer());
  }

  /**
   * A loose file's bytes, or `null` when it can't be had: the player's stored
   * copy, the disk's, or the web server's. With `probe`, a web server's
   * fallback page is no file (`isFallbackPage`); a stored or disk file is real
   * whatever it holds.
   */
  async read(url: string, probe = false): Promise<Uint8Array | null> {
    try {
      const stored = this.#stored(url.toLowerCase());
      if (stored !== undefined) {
        return new Uint8Array(await stored.arrayBuffer());
      }
      if (this.isDisk(url)) return await Deno.readFile(url);
      const response = await this.#fetch(url);
      if (!response.ok) return null;
      const data = new Uint8Array(await response.arrayBuffer());
      if (probe && isFallbackPage(response.headers.get("content-type"), data)) {
        return null;
      }
      return data;
    } catch {
      return null;
    }
  }

  /**
   * A file's text (UTF-8), or `null` when it can't be had: the player's
   * stored copy (which rejects if unreadable), the disk's (a leading byte
   * order mark stays, as `Deno.readTextFile` leaves it) or the web server's.
   */
  async readText(url: string): Promise<string | null> {
    const stored = this.#stored(url.toLowerCase());
    if (stored !== undefined) return await stored.text();
    try {
      if (this.isDisk(url)) return await Deno.readTextFile(url);
      const response = await this.#fetch(url);
      return response.ok ? await response.text() : null;
    } catch {
      return null;
    }
  }
}
