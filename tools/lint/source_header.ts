// Lint rules for the source citations AGENTS.md asks of every `src/` file:
//   `icaro/origin-header`: a `// Origin:` (or ` * Origin:`) line within the
//     first 15 lines, listing `Icaro` or the ported sources, separated by `; `.
//   `icaro/see-cite`: an `@see` that names a reference engine gives the engine,
//     the source path and the C name: `@see WinQuake/sv_phys.c SV_Physics_Toss`,
//     `@see Ironwail Quake/cl_main.c CL_Init`.

/** Engines cited by name, then a path inside that engine's repository. */
const NAMED_ENGINES = [
  "QuakeSpasm",
  "Quakespasm-Spiked",
  "Ironwail",
  "FTEQW",
  "DarkPlaces",
];
/** id's Quake repository, cited by path alone (`WinQuake/`, `QW/`). */
const ID_PATH = /^(WinQuake|QW)\/\S+\.\w+$/;
const SOURCE_PATH = /^\S+\.\w+$/;
const C_NAME = /^[A-Za-z_]\w*/;
const ORIGIN = /^[\s*/]*Origin: (.*)$/m;
const ORIGIN_MAX_LINE = 15;

/** The canonical engine `word` spells, ignoring case, or null. */
function engineNamed(word: string): string | null {
  const lower = word.toLowerCase();
  const found = NAMED_ENGINES.find((e) => e.toLowerCase() === lower);
  return found !== undefined ? found : null;
}

/** Why `source`, one entry of an Origin line, is malformed, or null. */
function originEntryError(source: string): string | null {
  if (source === "Icaro" || ID_PATH.test(source)) return null;
  const space = source.indexOf(" ");
  const engine = space !== -1 ? source.slice(0, space) : source;
  if (engineNamed(engine) === null) {
    return `"${source}" is neither Icaro, a WinQuake/ or QW/ path, ` +
      `nor ${NAMED_ENGINES.join(", ")} and a path`;
  }
  if (engineNamed(engine) !== engine) {
    return `write ${engineNamed(engine)}, not ${engine}`;
  }
  if (space === -1 || !SOURCE_PATH.test(source.slice(space + 1))) {
    return `"${source}" needs the path of the source file`;
  }
  return null;
}

/**
 * Why the citation after `@see ` (the rest of that line) is malformed, or
 * null. A cite that names no reference engine (a symbol, a URL) is left alone.
 */
function seeError(rest: string): string | null {
  const words = rest.trim().split(/\s+/);
  const first = words[0];
  if (/^(WinQuake|QW)\//.test(first)) {
    if (!ID_PATH.test(first)) return `"${first}" needs a file extension`;
    if (words.length < 2 || !C_NAME.test(words[1])) {
      return `@see ${first} needs the C name after the path`;
    }
    return null;
  }
  const engine = engineNamed(first.replace(/[^\w-]+$/, ""));
  if (engine === null) return null;
  if (engine !== first) return `write ${engine}, not ${first}`;
  if (words.length < 2 || !SOURCE_PATH.test(words[1])) {
    return `@see ${engine} needs the source path, then the C name`;
  }
  if (words.length < 3 || !C_NAME.test(words[2])) {
    return `@see ${engine} ${words[1]} needs the C name after the path`;
  }
  return null;
}

/** The repository's `src/`, from this file's place in `tools/lint/`. */
const SRC_DIR = decodeURIComponent(
  new URL("../../src/", import.meta.url).pathname,
);

/** True for a file under the repository's `src/`. */
function isSourceFile(filename: string): boolean {
  return filename.replaceAll("\\", "/").startsWith(SRC_DIR);
}

const plugin: Deno.lint.Plugin = {
  name: "icaro-src",
  rules: {
    "origin-header": {
      create(context) {
        return {
          Program(node) {
            if (!isSourceFile(context.filename)) return;
            const text = context.sourceCode.text;
            for (const comment of context.sourceCode.getAllComments()) {
              const match = ORIGIN.exec(comment.value);
              if (match === null) continue;
              // The comment's text starts after its `//` or `/*`.
              const at = comment.range[0] + 2 + match.index +
                match[0].indexOf("Origin: ");
              const line = text.slice(0, at).split("\n").length;
              if (line > ORIGIN_MAX_LINE) {
                context.report({
                  range: comment.range,
                  message: `The Origin line is on line ${line}`,
                  hint: `Move it within the first ${ORIGIN_MAX_LINE} lines`,
                });
              }
              for (
                const entry of match[1].replace(/\s*\*\/$/, "").split("; ")
              ) {
                const error = originEntryError(entry.trim());
                if (error !== null) {
                  context.report({
                    range: comment.range,
                    message: `Origin: ${error}`,
                    hint: "Origin: Icaro, or engine and path " +
                      "(WinQuake/sv_phys.c; Ironwail Quake/cl_main.c)",
                  });
                }
              }
              return;
            }
            context.report({
              node,
              message: "No Origin line",
              hint: "Add `// Origin: Icaro`, or the sources the file ports, " +
                `within the first ${ORIGIN_MAX_LINE} lines`,
            });
          },
        };
      },
    },
    "see-cite": {
      create(context) {
        return {
          Program() {
            if (!isSourceFile(context.filename)) return;
            for (const comment of context.sourceCode.getAllComments()) {
              for (const m of comment.value.matchAll(/@see ([^\n]*)/g)) {
                const error = seeError(m[1]);
                if (error === null) continue;
                const start = comment.range[0] + 2 + m.index;
                context.report({
                  range: [start, start + m[0].length],
                  message: error,
                  hint: "@see WinQuake/sv_phys.c SV_Physics_Toss, or " +
                    "@see Ironwail Quake/cl_main.c CL_Init",
                });
              }
            }
          },
        };
      },
    },
  },
};

export default plugin;
