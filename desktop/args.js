/**
 * The desktop build's command line (no C source of its own: WinQuake takes
 * these in sys_win.c, and common.c COM_InitArgv reads them). Spike
 * prototype, docs/desktop-spike.md.
 *
 * The page reads its settings from URL parameters (src/url_config.js), so
 * this turns arguments into that allowlist. url_config.js checks every value
 * again. What the allowlist can't express is reported and dropped.
 */

const MISSION_PACKS = ["-hipnotic", "-rogue", "-quoth"];

/**
 * Parses argv (Deno.args). Returns { query, basedir, lqmirror, messages }:
 * query is the page's URLSearchParams, basedir the folder holding id1/ (or
 * null), lqmirror a folder holding LibreQuake's release zips (or null).
 */
export function Desktop_ParseArgs(argv) {
  const query = new URLSearchParams();
  const messages = [];
  let basedir = null;
  let lqmirror = null;

  let i = 0;
  // the value after argv[i], or null when the next word is another option
  const value = () => {
    const next = argv[i + 1];
    if (next === undefined || /^[-+][A-Za-z]/.test(next)) return null;
    i++;
    return next;
  };
  const set = (name, flag) => {
    const v = value();
    if (v === null) messages.push(flag + " needs a value");
    else query.set(name, v);
  };

  for (; i < argv.length; i++) {
    const arg = argv[i];
    const lower = arg.toLowerCase();
    if (MISSION_PACKS.includes(lower)) {
      query.set("game", lower.slice(1));
    } else if (lower === "-game") {
      set("game", arg);
    } else if (lower === "-base") {
      set("base", arg);
    } else if (lower === "-particles") {
      set("particles", arg);
    } else if (lower === "-listen") {
      query.set("listen", value() ?? "");
    } else if (lower === "-basedir") {
      basedir = value();
      if (basedir === null) messages.push(arg + " needs a folder");
    } else if (lower === "-lqmirror") {
      lqmirror = value();
      if (lqmirror === null) messages.push(arg + " needs a folder");
    } else if (lower === "+map") {
      set("map", arg);
    } else if (lower === "+skill") {
      set("skill", arg);
    } else if (arg.startsWith("+") && arg.length > 1) {
      set("cfg." + lower.slice(1), arg);
    } else {
      messages.push("Ignoring argument " + arg);
    }
  }

  // -basedir is id1's layout on disk, which the page calls ?base=id1
  if (basedir !== null && query.has("base") === false) {
    query.set("base", "id1");
  }
  return { query, basedir, lqmirror, messages };
}
