// Security policy helpers for the sandboxed Electron desktop host.
// Pure web/JS module: builds and validates hardened BrowserWindow
// webPreferences, finds dangerous Chromium switches on the command line,
// constructs the strict desktop CSP, and validates loopback Host/Origin +
// per-launch bearer tokens.

/** Chromium switches that weaken sandboxing or expose remote debugging. */
export const DESKTOP_DANGEROUS_SWITCHES = Object.freeze([
  "--remote-debugging-port",
  "--remote-debugging-pipe",
  "--no-sandbox",
  "--disable-web-security",
  "--allow-running-insecure-content",
  "--ignore-certificate-errors",
  "--disable-site-isolation-trials",
  "--inspect",
  "--inspect-brk",
]);

const VALUE_TAKING_DANGEROUS_SWITCHES = new Set([
  "--remote-debugging-port",
  "--inspect",
  "--inspect-brk",
]);

/**
 * Removes dangerous Chromium/Node debugging and sandbox-disabling switches
 * from a raw CLI argv array before the Quake argument parser sees it. Returns
 * { safeArgv, stripped }. This does not undo them: Chromium and Node read
 * the process command line at startup, before any of this code runs, so a
 * stripped switch is already in effect and the host can only warn about it.
 */
export function Desktop_StripDangerousSwitches(argv) {
  const safeArgv = [];
  const stripped = [];
  for (let i = 0; i < argv.length; i++) {
    const raw = String(argv[i]);
    const lower = raw.toLowerCase();
    const eqIdx = lower.indexOf("=");
    const flagName = eqIdx >= 0 ? lower.slice(0, eqIdx) : lower;
    if (DESKTOP_DANGEROUS_SWITCHES.includes(flagName)) {
      stripped.push(raw);
      if (
        eqIdx < 0 &&
        VALUE_TAKING_DANGEROUS_SWITCHES.has(flagName) &&
        i + 1 < argv.length &&
        String(argv[i + 1]).startsWith("-") === false
      ) {
        stripped.push(String(argv[i + 1]));
        i++;
      }
      continue;
    }
    safeArgv.push(raw);
  }
  return { safeArgv, stripped };
}

/** Generates a 256-bit cryptographically random hex token per launch. */
export function Desktop_CreateLaunchToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/** Constant-time equality comparison for ASCII/UTF-8 secret tokens. */
export function Desktop_ConstantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Builds hardened Electron BrowserWindow webPreferences with mandatory
 * contextIsolation, OS sandbox, disabled Node integration, and webSecurity.
 */
export function Desktop_BuildWebPreferences(preloadPath) {
  if (typeof preloadPath !== "string" || preloadPath.length === 0) {
    throw new Error("Desktop_BuildWebPreferences: preloadPath is required");
  }
  return Object.freeze({
    preload: preloadPath,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    enableRemoteModule: false,
    spellcheck: false,
  });
}

/**
 * Asserts that an Electron webPreferences object satisfies mandatory desktop
 * security invariants. Throws an Error if any invariant is violated.
 */
export function Desktop_ValidateWebPreferences(prefs) {
  if (prefs === null || typeof prefs !== "object") {
    throw new Error("webPreferences must be an object");
  }
  if (prefs.contextIsolation !== true) {
    throw new Error("webPreferences.contextIsolation must be true");
  }
  if (prefs.sandbox !== true) {
    throw new Error("webPreferences.sandbox must be true");
  }
  if (prefs.nodeIntegration !== false) {
    throw new Error("webPreferences.nodeIntegration must be false");
  }
  if (prefs.nodeIntegrationInWorker === true) {
    throw new Error("webPreferences.nodeIntegrationInWorker must be false");
  }
  if (prefs.nodeIntegrationInSubFrames === true) {
    throw new Error("webPreferences.nodeIntegrationInSubFrames must be false");
  }
  if (prefs.webSecurity !== true) {
    throw new Error("webPreferences.webSecurity must be true");
  }
  if (prefs.allowRunningInsecureContent !== false) {
    throw new Error("webPreferences.allowRunningInsecureContent must be false");
  }
  if (prefs.webviewTag === true) {
    throw new Error("webPreferences.webviewTag must be false");
  }
  return true;
}

// The Turnstile widget's script and iframe (src/turnstile.ts), as in the
// client Worker's CSP (cloudflare/client/bundle.js CSP_SCRIPT_HOSTS and
// CSP_FRAME_HOSTS); tests/desktop_test.js checks the two agree.
const CSP_TURNSTILE_HOST = "https://challenges.cloudflare.com";

/** Builds the strict Content-Security-Policy for the desktop loopback origin. */
export function Desktop_BuildCSP() {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' " + CSP_TURNSTILE_HOST,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "worker-src 'self'",
    "connect-src 'self' https: wss: ws://127.0.0.1:* ws://localhost:*",
    "frame-src " + CSP_TURNSTILE_HOST,
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Standard security response headers for the desktop loopback server. */
export function Desktop_SecurityHeaders() {
  return [
    ["Content-Security-Policy", Desktop_BuildCSP()],
    ["X-Content-Type-Options", "nosniff"],
    ["X-Frame-Options", "DENY"],
    ["Referrer-Policy", "no-referrer"],
    ["Cross-Origin-Opener-Policy", "same-origin"],
    [
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    ],
  ];
}

const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost):(\d{1,5})$/;

/** Whether host is a valid loopback host:port (127.0.0.1:<port> or localhost:<port>). */
export function Desktop_IsLoopbackHost(host) {
  if (typeof host !== "string") return false;
  const m = LOOPBACK_HOST_RE.exec(host);
  if (m === null) return false;
  const port = Number(m[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * Validates an incoming loopback HTTP request against exact Host, optional
 * Origin, and optional per-launch random bearer/header token.
 */
export function Desktop_ValidateRequest(request, { host, token = null }) {
  if (Desktop_IsLoopbackHost(host) === false) {
    return { ok: false, status: 403, reason: "Invalid configured host" };
  }
  if (request.headers.get("host") !== host) {
    return { ok: false, status: 403, reason: "Wrong host" };
  }

  const origin = request.headers.get("origin");
  if (origin !== null && origin !== "http://" + host) {
    return { ok: false, status: 403, reason: "Wrong origin" };
  }

  if (token !== null) {
    const headerToken = request.headers.get("x-icaro-token");
    const auth = request.headers.get("authorization");
    const bearerToken = auth !== null && auth.startsWith("Bearer ") ?
      auth.slice(7) :
      null;
    const supplied = headerToken !== null ? headerToken : bearerToken;
    if (
      supplied === null ||
      Desktop_ConstantTimeEqual(supplied, token) === false
    ) {
      return { ok: false, status: 403, reason: "Missing or invalid token" };
    }
  }

  return { ok: true, status: 200, reason: "" };
}

/** Whether a navigation URL stays strictly within the desktop loopback origin. */
export function Desktop_IsAllowedNavigation(url, allowedOrigin) {
  try {
    return new URL(url).origin === allowedOrigin;
  } catch {
    return false;
  }
}
