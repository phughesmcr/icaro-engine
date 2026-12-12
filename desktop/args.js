// Native Quake CLI argument parser for the Electron desktop host.
// Produces structured boot config (native engine argv, trusted +cmd startup
// commands, basedir, lqMirror, base, renderer, trustedCertHashes) without
// lossy URL-parameter round-tripping.

const MISSION_PACKS = new Set(["-hipnotic", "-rogue", "-quoth"]);
const BOOLEAN_ENGINE_FLAGS = new Set([
  "-nosound",
  "-nomouse",
  "-condebug",
  "-nojoy",
  "-safe",
  "-developer",
]);
const VALUE_ENGINE_FLAGS = new Set([
  "-game",
  "-particles",
  "-max_edicts",
]);
// WinQuake flags that size C memory pools or pick a DOS/Windows driver. V8 has
// no such pools, so they are accepted and dropped, and an old launch script
// that passes them still runs.
const IGNORED_FLAGS = new Set([
  "-minmemory",
  "-nocdaudio",
  "-nolan",
  "-noudp",
  "-noipx",
  "-stdvid",
  "-dibonly",
]);
const IGNORED_VALUE_FLAGS = new Set([
  "-heapsize",
  "-zone",
  "-surfcachesize",
  "-cachedir",
]);
const RENDERER_BACKENDS = new Set(["webgpu", "webgl"]);

/**
 * Parses desktop CLI arguments (without executable path).
 * Returns { basedir, lqMirror, base, renderer, argv, startupCommands,
 * trustedCertHashes, messages }.
 */
export function Desktop_ParseArgs(rawArgs) {
  const engineFlags = [];
  const startupCommands = [];
  const trustedCertHashes = [];
  const messages = [];
  let basedir = null;
  let lqMirror = null;
  let base = null;
  let renderer = null;

  const isNextOption = (token) =>
    token === undefined || /^[-+][A-Za-z]/.test(token);

  let i = 0;
  const takeValue = () => {
    const next = rawArgs[i + 1];
    if (isNextOption(next)) return null;
    i++;
    return next;
  };

  for (; i < rawArgs.length; i++) {
    const arg = String(rawArgs[i]);
    const lower = arg.toLowerCase();

    if (MISSION_PACKS.has(lower)) {
      engineFlags.push(lower);
    } else if (BOOLEAN_ENGINE_FLAGS.has(lower)) {
      engineFlags.push(lower);
    } else if (IGNORED_FLAGS.has(lower)) {
      // Accepted, no effect
    } else if (IGNORED_VALUE_FLAGS.has(lower)) {
      takeValue();
    } else if (VALUE_ENGINE_FLAGS.has(lower)) {
      const val = takeValue();
      if (val === null) messages.push(arg + " needs a value");
      else engineFlags.push(lower, val);
    } else if (lower === "-listen") {
      const val = takeValue();
      if (val !== null) engineFlags.push("-listen", val);
      else engineFlags.push("-listen");
    } else if (lower === "-dedicated") {
      // The desktop host is the game window; a dedicated server is
      // server/game_server.ts. Take C's optional player count with it.
      if (/^[0-9]+$/.test(String(rawArgs[i + 1]))) i++;
      messages.push(
        "Ignoring -dedicated: the desktop app is a client; " +
          "run server/game_server.ts for a dedicated server",
      );
    } else if (lower === "-base") {
      const val = takeValue();
      if (val === null) messages.push(arg + " needs a value");
      else base = val;
    } else if (lower === "-basedir") {
      const val = takeValue();
      if (val === null) messages.push(arg + " needs a folder");
      else basedir = val;
    } else if (lower === "-lqmirror") {
      const val = takeValue();
      if (val === null) messages.push(arg + " needs a folder");
      else lqMirror = val;
    } else if (lower === "-renderer") {
      const val = takeValue();
      if (val === null) {
        messages.push(arg + " needs a value");
      } else {
        const normalized = val.toLowerCase();
        if (RENDERER_BACKENDS.has(normalized)) renderer = normalized;
        else {
          messages.push(
            'Ignoring renderer "' + val + '" (expected webgpu, webgl)',
          );
        }
      }
    } else if (lower === "-certhash") {
      const val = takeValue();
      if (val === null) messages.push(arg + " needs a SHA-256 hash");
      else trustedCertHashes.push(val);
    } else if (arg.startsWith("+") && arg.length > 1) {
      // Collect all tokens belonging to this +command up to the next -/+ flag.
      // Negative numeric values (e.g. +m_pitch -0.022) do not start with -[A-Za-z].
      const parts = [arg.slice(1)];
      while (i + 1 < rawArgs.length) {
        const next = String(rawArgs[i + 1]);
        if (isNextOption(next)) break;
        parts.push(next);
        i++;
      }
      startupCommands.push(parts.join(" "));
    } else {
      messages.push("Ignoring argument " + arg);
    }
  }

  // -basedir selects id1's layout on disk unless -base explicitly chose another.
  if (basedir !== null && base === null) {
    base = "id1";
  }

  return {
    basedir,
    lqMirror,
    base,
    renderer,
    argv: ["icaro", ...engineFlags],
    startupCommands,
    trustedCertHashes,
    messages,
  };
}
