// Origin: Icaro
//
// The text rewrite of the path map: module specifiers, path strings and the
// path tokens in comments and config. Pure: it is given the file list and the
// rows, and touches no disk. codemod.ts applies it.

import { type Node, Project, SyntaxKind } from "ts-morph";
import type { PathRow } from "./path_map.ts";

/**
 * Where a folder that splits goes, when a path names the folder, or something
 * untracked in it (`server/cert.pem`). A folder whose files all move together
 * needs no row: it is worked out from them.
 */
export const DIR_HOMES: Readonly<Record<string, string>> = {
  server: "apps/room-server",
  lobby: "apps/lobby",
  web: "apps/web",
  // the vendored libraries leave it for vendor/
  "web/static": "apps/web/static",
  /** Build output, never tracked. */
  "web/dist": "apps/web/dist",
  gamedata: "src/platform/deno",
  "gamedata/tests": "tests/platform/deno",
  "server/tests": "apps/room-server/tests",
  "src/app": "apps/web/src",
  "src/core": "src",
  "src/core/client": "src/client",
  "src/core/common": "src/sim",
  "src/core/console": "src/console",
  "src/core/draw": "src/ui",
  "src/core/host": "src/host",
  "src/core/model": "src/sim/model",
  "src/core/progs": "src/vm",
  "src/core/server": "src/server",
};

export interface Mover {
  /** A tracked file's new path; its old one when it stays. */
  file(path: string): string;
  /** The new path for any old path: a file, a folder, or untracked. */
  path(path: string): string;
  /** A tracked file or folder, or a DIR_HOMES entry. */
  exists(path: string): boolean;
  /** Old paths of the files that move. */
  moved: string[];
}

function dirname(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

export function createMover(files: string[], rows: PathRow[]): Mover {
  const dest = new Map<string, string>();
  for (const row of rows) {
    if (row.to !== null && row.to !== row.from) dest.set(row.from, row.to);
  }
  const file = (path: string) => dest.get(path) ?? path;

  const inDir = new Map<string, string[]>();
  const newDirs = new Set<string>();
  for (const f of files) {
    for (let d = dirname(f); d !== ""; d = dirname(d)) {
      const list = inDir.get(d);
      if (list === undefined) inDir.set(d, [f]);
      else list.push(f);
    }
    for (let d = dirname(file(f)); d !== ""; d = dirname(d)) newDirs.add(d);
  }
  const known = new Set(files);

  /** A folder's new path: one that all its files agree on, or its own. */
  const dir = (path: string): string => {
    if (Object.hasOwn(DIR_HOMES, path)) return DIR_HOMES[path];
    const targets = new Set<string>();
    for (const f of inDir.get(path) ?? []) {
      const sub = dirname(f).slice(path.length);
      const to = dirname(file(f));
      targets.add(
        to.endsWith(sub) ? to.slice(0, to.length - sub.length) : "?",
      );
    }
    const [only] = targets;
    if (targets.size === 1 && only !== "?") return only;
    if (newDirs.has(path)) return path;
    throw new Error(`${path}/ splits; give it a home in DIR_HOMES`);
  };

  const exists = (path: string) =>
    known.has(path) || inDir.has(path) || Object.hasOwn(DIR_HOMES, path);

  const move = (path: string): string => {
    if (path === "") return "";
    if (known.has(path)) return file(path);
    if (inDir.has(path) || Object.hasOwn(DIR_HOMES, path)) return dir(path);
    for (let a = dirname(path); a !== ""; a = dirname(a)) {
      if (inDir.has(a) || Object.hasOwn(DIR_HOMES, a)) {
        return dir(a) + path.slice(a.length);
      }
    }
    return path;
  };

  return { file, path: move, exists, moved: [...dest.keys()] };
}

/** `spec` resolved from `from`'s folder, or null if it leaves the repository. */
function resolveRel(from: string, spec: string): string | null {
  const parts = dirname(from) === "" ? [] : dirname(from).split("/");
  for (const seg of spec.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join("/");
}

function relativeSpec(fromFile: string, to: string, like: string): string {
  const a = dirname(fromFile) === "" ? [] : dirname(fromFile).split("/");
  const b = to === "" ? [] : to.split("/");
  let shared = 0;
  while (shared < a.length && shared < b.length && a[shared] === b[shared]) {
    shared++;
  }
  let rel = [
    ...new Array<string>(a.length - shared).fill(".."),
    ...b.slice(shared),
  ].join("/");
  if (rel === "") rel = ".";
  else if (rel !== ".." && rel.startsWith("../") === false) rel = "./" + rel;
  if (like.endsWith("/") && rel.endsWith("/") === false) rel += "/";
  return rel;
}

/**
 * How a string is used. A specifier or a `new URL(x, import.meta.url)` is a
 * path whatever it names; any other string only when it names something
 * tracked, so that a test's `"../escape"` stays as written.
 */
export type RefKind = "specifier" | "url" | "string";

const RELATIVE = /^\.\.?(\/|$)/;

/** What the string `spec` in `oldFile` becomes, or null when it stays. */
export function rewriteRef(
  oldFile: string,
  spec: string,
  kind: RefKind,
  mover: Mover,
): string | null {
  if (RELATIVE.test(spec)) {
    const target = resolveRel(oldFile, spec);
    if (target === null) return null;
    // "." and ".." are as often a separator or a test's input as a folder
    const bare = spec === "." || spec === "..";
    if (kind === "string" && (bare || target === "" || !mover.exists(target))) {
      return null;
    }
    const newFile = mover.file(oldFile);
    const next = relativeSpec(newFile, mover.path(target), spec);
    // the same place from the new folder: leave the spelling alone
    const before = relativeSpec(oldFile, target, spec);
    return next === before ? null : next;
  }
  if (spec.includes("/") === false) return null;
  const bare = spec.replace(/^\.\//, "").replace(/\/$/, "");
  // the dev tools name engine modules from src/
  if (bare.startsWith("core/") && mover.exists("src/" + bare)) {
    const to = mover.path("src/" + bare);
    return to.startsWith("src/") ? to.slice("src/".length) : "../" + to;
  }
  // an untracked path under web/ is a build output or a page's static file
  if (!mover.exists(bare) && !bare.startsWith("web/")) return null;
  const to = mover.path(bare);
  if (to === bare) return null;
  return (spec.startsWith("./") ? "./" : "") + to +
    (spec.endsWith("/") ? "/" : "");
}

interface Edit {
  start: number;
  end: number;
  text: string;
  specifier: boolean;
}

export interface RewriteResult {
  text: string;
  /** Module specifiers whose text changed. */
  specifiers: number;
  /** Other changed strings and tokens, as `before -> after`. */
  others: string[];
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const tokenCache = new WeakMap<Mover, RegExp>();

/** Full repo paths of moved files, wherever they appear. */
function fileTokens(mover: Mover): RegExp {
  let re = tokenCache.get(mover);
  if (re === undefined) {
    const paths = [...mover.moved].sort((a, b) => b.length - a.length);
    re = new RegExp(
      "(?<![A-Za-z0-9_.-])(?<![A-Za-z0-9_.-]/)(?<prefix>\\./)?(?<path>" +
        paths.map(escapeRe).join("|") +
        ")(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9])",
      "g",
    );
    tokenCache.set(mover, re);
  }
  return re;
}

function apply(text: string, edits: Edit[], others: string[]): RewriteResult {
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  let specifiers = 0;
  for (const edit of edits) {
    if (edit.specifier) specifiers++;
    else others.push(`${text.slice(edit.start, edit.end)} -> ${edit.text}`);
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return { text: out + text.slice(at), specifiers, others };
}

function addEdit(edits: Edit[], edit: Edit): void {
  if (edits.some((e) => edit.start < e.end && e.start < edit.end)) return;
  edits.push(edit);
}

/** Quoted strings, for text ts-morph does not parse. */
const QUOTED = /(["'`])([^"'`\n\\]+)\1/g;
/** Anything with a slash in it, for config files that hold untracked paths. */
const PATH_TOKEN = /[A-Za-z0-9_.*-]+(?:\/[A-Za-z0-9_.*-]*)+/g;

export type TextKind = "source" | "text" | "config";

/** Is `node` the path of `new URL(node, import.meta.url)`, or its start? */
function isUrlPath(node: Node): boolean {
  let path = node;
  let parent = path.getParent();
  // `"../../" + file`
  while (parent?.getKind() === SyntaxKind.BinaryExpression) {
    const sum = parent.asKindOrThrow(SyntaxKind.BinaryExpression);
    if (sum.getLeft() !== path) return false;
    path = parent;
    parent = path.getParent();
  }
  if (parent?.getKind() !== SyntaxKind.NewExpression) return false;
  const call = parent.asKindOrThrow(SyntaxKind.NewExpression);
  const args = call.getArguments();
  return call.getExpression().getText() === "URL" && args[0] === path &&
    args[1]?.getText() === "import.meta.url";
}

function refKind(node: Node): RefKind {
  if (isUrlPath(node)) return "url";
  const parent = node.getParent();
  if (parent === undefined) return "string";
  switch (parent.getKind()) {
    case SyntaxKind.ImportDeclaration:
    case SyntaxKind.ExportDeclaration:
    case SyntaxKind.ModuleDeclaration:
    case SyntaxKind.ExternalModuleReference:
      return "specifier";
    case SyntaxKind.LiteralType:
      return parent.getParent()?.getKind() === SyntaxKind.ImportType ?
        "specifier" :
        "string";
    case SyntaxKind.CallExpression: {
      const call = parent.asKindOrThrow(SyntaxKind.CallExpression);
      return call.getExpression().getKind() === SyntaxKind.ImportKeyword ?
        "specifier" :
        "string";
    }
    default:
      return "string";
  }
}

const project = new Project({
  useInMemoryFileSystem: true,
  skipAddingFilesFromTsConfig: true,
});

/**
 * Rewrites one file as it will read at its new path. `source` is parsed: its
 * specifiers and strings are resolved from the file's old folder. `text` and
 * `config` have their quoted strings treated the same way; `config` also has
 * every slashed token mapped.
 */
export function rewrite(
  oldPath: string,
  text: string,
  kind: TextKind,
  mover: Mover,
): RewriteResult {
  const edits: Edit[] = [];
  const string = (start: number, value: string, ref: RefKind) => {
    const next = rewriteRef(oldPath, value, ref, mover);
    if (next === null || next === value) return;
    addEdit(edits, {
      start,
      end: start + value.length,
      text: next,
      specifier: ref === "specifier",
    });
  };

  if (kind === "source") {
    const source = project.createSourceFile(oldPath, text, { overwrite: true });
    const literals = [
      ...source.getDescendantsOfKind(SyntaxKind.StringLiteral),
      ...source.getDescendantsOfKind(SyntaxKind.NoSubstitutionTemplateLiteral),
    ];
    const ranges: [number, number][] = [];
    for (const literal of literals) {
      const raw = literal.getText().slice(1, -1);
      const start = literal.getStart() + 1;
      ranges.push([start, start + raw.length]);
      string(start, raw, refKind(literal));
    }
    project.removeSourceFile(source);
    // `import("./x.ts")` in a JSDoc type is not a node
    for (const m of text.matchAll(/import\((["'])(\.[^"'\n]+)\1\)/g)) {
      const start = m.index + "import(".length + 1;
      if (ranges.some(([a, b]) => start >= a && start < b)) continue;
      string(start, m[2], "specifier");
    }
  } else {
    for (const m of text.matchAll(QUOTED)) {
      string(m.index + 1, m[2], "string");
    }
  }

  for (const m of text.matchAll(fileTokens(mover))) {
    const path = m.groups?.path as string;
    const start = m.index + (m.groups?.prefix?.length ?? 0);
    addEdit(edits, {
      start,
      end: start + path.length,
      text: mover.file(path),
      specifier: false,
    });
  }

  if (kind === "config") {
    for (const m of text.matchAll(PATH_TOKEN)) {
      const token = m[0];
      const bare = token.replace(/\/$/, "");
      const to = mover.path(bare);
      if (to === bare || RELATIVE.test(token)) continue;
      // `.../web/...` and URLs are not repository paths
      if (/[A-Za-z0-9_.*/-]/.test(text[m.index - 1] ?? "")) continue;
      addEdit(edits, {
        start: m.index,
        end: m.index + bare.length,
        text: to,
        specifier: false,
      });
    }
  }

  return apply(text, edits, []);
}

/** A path in prose, up to a suffix such as `:12`, a glob or a brace. */
const DOC_PATH =
  /(?<![\w.\/@-])(?:src|server|lobby|web|gamedata|base)\/(?:[\w.\/-]*[\w\/])?/g;

/**
 * Markdown with each inline code span's file paths moved. A path that is not a
 * file's (a folder, a glob, a gone file) or whose file is split stays, and is
 * reported.
 */
export function rewriteDoc(
  text: string,
  mover: Mover,
  files: ReadonlySet<string>,
  split: ReadonlySet<string>,
): { text: string; left: string[] } {
  const left: string[] = [];
  const out = text.replace(
    /`[^`\n]+`/g,
    (span) =>
      span.replace(DOC_PATH, (path, at: number) => {
        const glob = /^[*{<]/.test(span.slice(at + path.length));
        if (!glob && files.has(path) && !split.has(path)) {
          return mover.file(path);
        }
        left.push(path);
        return path;
      }),
  );
  return { text: out, left };
}
