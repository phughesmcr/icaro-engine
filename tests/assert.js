// Assertions shared by the tests. Each throws a plain Error whose message
// starts with the caller's message.

/** Shows a value in a failure message: strings and objects as JSON. */
function show(value) {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "object" && value !== null) {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Throws unless `cond` is exactly `true` (Golden Rule #2: no truthiness). */
export function assert(cond, message) {
  if (cond !== true) throw new Error(message);
}

/** Throws unless `actual === expected`; objects compare by identity. */
export function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${show(expected)}, got ${show(actual)}`,
    );
  }
}

/** Throws unless `actual` and `expected` have the same JSON. */
export function assertJson(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message}: expected ${e}, got ${a}`);
}

/** Throws unless `actual` is finite and within `epsilon` of `expected`. */
export function assertNear(actual, expected, epsilon, message) {
  // A message passed as epsilon would make the comparison always false.
  if (typeof epsilon !== "number") {
    throw new Error(`assertNear: epsilon is ${typeof epsilon}, not a number`);
  }
  if (
    Number.isFinite(actual) !== true ||
    Math.abs(actual - expected) > epsilon
  ) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}
