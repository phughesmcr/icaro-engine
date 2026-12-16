/**
 * `deno task ref <name>`: where a function, cvar, command or builtin is defined
 * in the pinned reference engines and in this checkout.
 *
 * The references are the clones the quake-c-reference skill makes, in the same
 * places. Only commit objects are read (`git grep <sha>`, `git show`), so what a
 * clone has checked out doesn't change the answer.
 */

export interface Reference {
  label: string;
  /** Folder name in the cache, as in the quake-c-reference skill. */
  dir: string;
  url: string;
  commit: string;
}

export const REFERENCES: readonly Reference[] = [
  {
    label: "id Quake",
    dir: "idquake",
    url: "https://github.com/id-Software/Quake.git",
    commit: "bf4ac424ce754894ac8f1dae6a3981954bc9852d",
  },
  {
    label: "QuakeSpasm",
    dir: "quakespasm",
    url: "https://github.com/sezero/quakespasm.git",
    commit: "13f16f2b28f288ba29a0222c28bcf1e41d60cc5a",
  },
  {
    label: "Ironwail",
    dir: "ironwail",
    url: "https://github.com/andrei-drexler/ironwail.git",
    commit: "3fa96fe3a2119b17c7be4f7b747ea3e7c3c455aa",
  },
];

export interface Definition {
  /** "port" is an `@see` line that cites the C name. */
  kind: "function" | "cvar" | "command" | "builtin" | "port";
  line: number;
  /** A cvar's default, or a builtin's number. */
  value?: string;
  /** A cvar's identifier in the source. */
  variable?: string;
  /** A cvar's or command's registered name. */
  name?: string;
}

export interface Hit extends Definition {
  path: string;
}

export interface Found {
  definitions: Hit[];
  /** `path:line` of every line with the name as a word. */
  mentions: string[];
}

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type Git = (args: string[]) => Promise<GitResult>;

const STRING = String.raw`"(?:\\.|[^"\\\n])*"`;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function unquote(token: string): string {
  return token.startsWith('"') ? token.slice(1, -1) : token;
}

function lineAt(text: string, index: number): number {
  let line = 1;
  for (
    let at = text.indexOf("\n");
    at !== -1 && at < index;
    at = text.indexOf("\n", at + 1)
  ) line++;
  return line;
}

/** Blanks comments in C or TypeScript, keeping every line where it was. */
export function stripComments(text: string): string {
  const token = new RegExp(
    String.raw`\\[\s\S]|${STRING}|'(?:\\.|[^'\\\n])*'|` +
      "`(?:\\\\[\\s\\S]|[^`\\\\])*`" +
      String.raw`|//[^\n]*|/\*[\s\S]*?\*/`,
    "g",
  );
  return text.replace(
    token,
    (match) => match.startsWith("/") ? match.replace(/[^\n]/g, " ") : match,
  );
}

/** Builtin table rows and `= #n` comments; only the builtin files have them. */
function findBuiltins(raw: string, name: string): Definition[] {
  const n = escapeRegExp(name);
  const patterns = [
    // pfSetorigin, // void(entity e, vector o) setorigin = #2;
    new RegExp(
      String.raw`//[^\n]*\)[ \t]*${n}[ \t]*=[ \t]*#[ \t]*(\d+)`,
      "g",
    ),
    // {"setorigin", PF_SSQC(pfSetorigin), 2}, or ["sin", pfSin, 60]
    new RegExp(
      String.raw`[{\[]\s*"${n}"\s*,\s*(?=[\w.]*(?:PF_|pf[A-Z]))` +
        String.raw`(?:[\w.]+(?:\([^()]*\))?\s*,\s*){1,2}(\d+)\s*[,}\]]`,
      "g",
    ),
  ];
  const byLine = new Map<number, Definition>();
  for (const pattern of patterns) {
    for (const match of raw.matchAll(pattern)) {
      const line = lineAt(raw, match.index);
      byLine.set(line, { kind: "builtin", line, value: match[1] });
    }
  }
  return [...byLine.values()];
}

function cvarsAndCommands(
  code: string,
  name: string,
  cvarPatterns: RegExp[],
): Definition[] {
  const found: Definition[] = [];
  for (const pattern of cvarPatterns) {
    for (const match of code.matchAll(pattern)) {
      const { variable, cvar, value } = match.groups!;
      if (cvar !== name && variable !== name) continue;
      found.push({
        kind: "cvar",
        line: lineAt(code, match.index),
        name: cvar,
        variable,
        value: value === undefined ? undefined : unquote(value.trim()),
      });
    }
  }
  const command = new RegExp(
    String.raw`\b(?:Cmd_AddCommand|cmdAddCommand)\w*\s*\(\s*"${
      escapeRegExp(name)
    }"\s*,`,
    "g",
  );
  for (const match of code.matchAll(command)) {
    found.push({ kind: "command", line: lineAt(code, match.index), name });
  }
  return found;
}

function matchLines(
  code: string,
  pattern: RegExp,
  kind: Definition["kind"],
): Definition[] {
  return [...code.matchAll(pattern)].map((match) => ({
    kind,
    line: lineAt(code, match.index),
  }));
}

/** Definitions of `name` in a `.c` or `.h` file. */
export function findInC(
  path: string,
  text: string,
  name: string,
): Definition[] {
  const source = text.replaceAll("\r", "");
  const code = stripComments(source);
  const cvar = new RegExp(
    String.raw`\bcvar_t\s+(?<variable>\w+)\s*=\s*\{\s*"(?<cvar>[^"\n]*)"` +
      String.raw`(?:\s*,\s*(?<value>${STRING}|[^,{}"]+))?`,
    "g",
  );
  // Calls inside a body are indented; a definition starts at column 0, with
  // the return type before it or on the line above. A prototype ends in ";".
  const definition = new RegExp(
    String.raw`^(?:[A-Za-z_][\w \t*]*[ \t*])?${escapeRegExp(name)}` +
      String.raw`[ \t]*\([^;{}]*\)\s*\{`,
    "gm",
  );
  return [
    ...cvarsAndCommands(code, name, [cvar]),
    ...matchLines(code, definition, "function"),
    ...(/(^|\/)pr_\w*\.c$/.test(path) ? findBuiltins(source, name) : []),
  ];
}

/** Definitions of `name` in one of Icaro's `.ts` or `.js` files. */
export function findInTs(
  path: string,
  text: string,
  name: string,
): Definition[] {
  const source = text.replaceAll("\r", "");
  const code = stripComments(source);
  const target = String
    .raw`(?:\b(?<variable>\w+)(?:\s*:\s*[\w.]+)?\s*=\s*)?`;
  const constructed = new RegExp(
    target +
      String.raw`\bnew\s+Cvar\(\s*"(?<cvar>[^"\n]*)"` +
      String.raw`(?:\s*,\s*(?<value>${STRING}|[^,()"]+))?`,
    "g",
  );
  // A plain CvarDesc object, in either field order.
  const literal = new RegExp(
    target +
      String.raw`\{(?=[^{}]*\bname:\s*"(?<cvar>[^"\n]*)")` +
      String.raw`(?=[^{}]*\bstring:\s*(?<value>${STRING}))`,
    "g",
  );
  const n = escapeRegExp(name);
  const declared = new RegExp(
    String.raw`^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?` +
      String.raw`function\b[ \t*]*${n}\s*[<(]`,
    "gm",
  );
  const assigned = new RegExp(
    String.raw`^[ \t]*(?:export\s+)?(?:const|let)\s+${n}\b[^=;\n]*=\s*` +
      String.raw`(?:async\s*)?(?:function\b|\([^()]*\)\s*(?::[^=;{]+)?=>|` +
      String.raw`\w+\s*=>)`,
    "gm",
  );
  const cited = new RegExp(String.raw`@see\s[^\n]*\b${n}\b`, "g");
  return [
    ...cvarsAndCommands(code, name, [constructed, literal]),
    ...matchLines(code, declared, "function"),
    ...matchLines(code, assigned, "function"),
    ...matchLines(source, cited, "port"),
    ...(/(server\/builtins\/server_builtins|client\/csqc\/program|vm\/builtins\/core)\.ts$/
        .test(path) ?
      findBuiltins(source, name) :
      []),
  ];
}

/** `git grep` exits 1 for no match; anything higher means it didn't look. */
async function grep(git: Git, args: string[]): Promise<string[]> {
  const result = await git(args);
  if (result.code === 1) return [];
  if (result.code !== 0) {
    throw new Error(`git grep failed: ${result.stderr.trim()}`);
  }
  return result.stdout.split("\n").filter((line) => line !== "");
}

async function search(
  lines: string[],
  name: string,
  read: (path: string) => Promise<string>,
  find: typeof findInC,
): Promise<Found> {
  const mentions = lines.map((line) => {
    const [path, number] = line.split(":", 2);
    return `${path}:${number}`;
  });
  const paths = new Set(mentions.map((at) => at.slice(0, at.lastIndexOf(":"))));
  const definitions: Hit[] = [];
  for (const path of paths) {
    for (const hit of find(path, await read(path), name)) {
      definitions.push({ path, ...hit });
    }
  }
  definitions.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  return { definitions, mentions };
}

const GREP = ["grep", "-n", "-I", "-w", "-F"];

/** Searches the C of one commit in the clone at `dir`. */
export async function searchReference(
  git: Git,
  dir: string,
  commit: string,
  name: string,
): Promise<Found> {
  const lines = await grep(git, [
    "-C",
    dir,
    ...GREP,
    "-e",
    name,
    commit,
    "--",
    "*.c",
    "*.h",
  ]);
  const prefix = `${commit}:`;
  return await search(
    lines.map((line) => line.slice(prefix.length)),
    name,
    async (path) => {
      const result = await git(["-C", dir, "show", `${commit}:${path}`]);
      if (result.code !== 0) {
        throw new Error(`git show failed: ${result.stderr.trim()}`);
      }
      return result.stdout;
    },
    findInC,
  );
}

/** Searches the engine and server sources of the checkout at `root`. */
export async function searchIcaro(
  git: Git,
  root: string,
  name: string,
  read: (path: string) => Promise<string>,
): Promise<Found> {
  const lines = await grep(git, [
    "-C",
    root,
    ...GREP,
    "--untracked",
    "-e",
    name,
    "--",
    "src/*.ts",
    "src/*.js",
    "apps/*.ts",
    "apps/*.js",
  ]);
  return await search(lines, name, (path) => read(`${root}/${path}`), findInTs);
}

export interface Cache {
  git: Git;
  exists(path: string): Promise<boolean>;
  /** Folders that may hold the clones, in the order the skill tries them. */
  bases: string[];
}

/**
 * The clone of a reference that holds its pinned commit: the skill's copy if it
 * is there, else a new one made as the skill makes it.
 */
export async function ensureReference(
  reference: Reference,
  cache: Cache,
): Promise<string> {
  const { git } = cache;
  let dir: string | null = null;
  for (const base of cache.bases) {
    const candidate = `${base}/${reference.dir}`;
    if (await cache.exists(`${candidate}/.git`)) {
      dir = candidate;
      break;
    }
  }
  if (dir === null) {
    const errors: string[] = [];
    for (const base of cache.bases) {
      const candidate = `${base}/${reference.dir}`;
      const cloned = await git([
        "clone",
        "-q",
        "--depth",
        "1",
        reference.url,
        candidate,
      ]);
      if (cloned.code === 0) {
        dir = candidate;
        break;
      }
      errors.push(cloned.stderr.trim());
    }
    if (dir === null) throw new Error(`can't clone: ${errors.join("; ")}`);
  }
  const has = ["-C", dir, "cat-file", "-e", `${reference.commit}^{commit}`];
  if ((await git(has)).code === 0) return dir;
  // A full clone stays full: --depth would cut its history.
  const shallow = await git([
    "-C",
    dir,
    "rev-parse",
    "--is-shallow-repository",
  ]);
  const fetched = await git([
    "-C",
    dir,
    "fetch",
    "-q",
    ...(shallow.stdout.trim() === "true" ? ["--depth", "1"] : []),
    reference.url,
    reference.commit,
  ]);
  if (fetched.code !== 0 || (await git(has)).code !== 0) {
    throw new Error(
      `${dir} lacks ${reference.commit} and it can't be fetched: ` +
        fetched.stderr.trim(),
    );
  }
  return dir;
}

const SHOWN_MENTIONS = 3;

/** One source's part of the answer. */
export function formatFound(title: string, found: Found): string {
  const { definitions, mentions } = found;
  const lines = [title];
  for (const hit of definitions) {
    let text = `  ${hit.kind.padEnd(8)} ${hit.path}:${hit.line}`;
    if (hit.kind === "cvar") {
      text += `  "${hit.name}" default "${hit.value ?? ""}" (${
        hit.variable ?? "unnamed"
      })`;
    } else if (hit.kind === "builtin") {
      text += `  #${hit.value}`;
    }
    lines.push(text);
  }
  if (definitions.length === 0) {
    if (mentions.length === 0) {
      lines.push("  not there: no line has the name");
    } else {
      const shown = mentions.slice(0, SHOWN_MENTIONS).join(", ");
      lines.push(
        `  no definition found; ${mentions.length} line(s) mention it: ${shown}${
          mentions.length > SHOWN_MENTIONS ? ", ..." : ""
        }`,
      );
    }
  }
  return lines.join("\n");
}

async function runGit(args: string[]): Promise<GitResult> {
  const output = await new Deno.Command("git", {
    args,
    stdin: "null",
    // Fail rather than wait for a password if a URL stops being public.
    env: { GIT_TERMINAL_PROMPT: "0" },
  }).output();
  const decoder = new TextDecoder();
  return {
    code: output.code,
    stdout: decoder.decode(output.stdout),
    stderr: decoder.decode(output.stderr),
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

async function main(args: string[]): Promise<number> {
  if (args.length !== 1 || args[0] === "") {
    console.error("usage: deno task ref <function, cvar, command or builtin>");
    return 2;
  }
  const name = args[0];
  const tmp = Deno.env.get("TMPDIR")?.replace(/\/+$/, "");
  const cache: Cache = {
    git: runGit,
    exists,
    bases: tmp === undefined ? ["/tmp"] : ["/tmp", tmp],
  };
  let status = 0;
  const failed = (title: string, error: unknown) => {
    status = 1;
    const reason = error instanceof Error ? error.message : String(error);
    console.log(`${title}\n  unavailable (not searched): ${reason}`);
  };
  for (const reference of REFERENCES) {
    const title = `${reference.label} ${reference.commit.slice(0, 7)}`;
    try {
      const dir = await ensureReference(reference, cache);
      const found = await searchReference(
        runGit,
        dir,
        reference.commit,
        name,
      );
      console.log(formatFound(`${title} (${dir})`, found));
    } catch (error) {
      failed(title, error);
    }
  }
  try {
    const root = `${import.meta.dirname}/../..`;
    const found = await searchIcaro(runGit, root, name, Deno.readTextFile);
    console.log(formatFound("Icaro (this checkout)", found));
  } catch (error) {
    failed("Icaro", error);
  }
  console.log(
    "Read a reference file at its commit: git -C <clone> show <commit>:<path>",
  );
  return status;
}

if (import.meta.main) Deno.exit(await main(Deno.args));
