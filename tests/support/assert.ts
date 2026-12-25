// Assertions shared by the tests. The names below are the ones call sites use.
// They stay wrappers because @std/assert means something else:
//
// - assert requires cond === true. std assert() treats any truthy value as
//   passing, and throws AssertionError.
// - assertEqual uses !== (identity). std assertEquals walks values; std
//   assertStrictEquals uses Object.is, so NaN equals NaN, and Object.is
//   separates +0 from -0. These wrappers throw a plain Error whose message
//   starts with the caller's text.
// - assertJson compares JSON.stringify. assertEquals treats a missing key
//   and a key whose value is undefined as the same, and does not depend on
//   key order the way JSON.stringify does.
// - assertNear matches assertAlmostEquals' tolerance (abs(actual-expected)
//   <= epsilon) but requires a finite actual, rejects a non-number epsilon,
//   and throws a plain Error.
// - assertThrows and assertRejects take a RegExp of the message. std takes
//   an error class and a substring, and throws AssertionError.
//
// The std functions are re-exported under their own names for new tests.
//
// assert returns void, not `asserts cond`: a test that asserts state.x === 1,
// changes it and asserts state.x === 2 would not type-check, as the compiler
// keeps the first narrowing. To rule out null, use assertExists.

export {
  assertAlmostEquals,
  assertEquals,
  assertExists,
  assertFalse,
  assertInstanceOf,
  AssertionError,
  assertStrictEquals,
} from "@std/assert";

/** Shows a value in a failure message: strings and objects as JSON. */
function show(value: unknown): string {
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
export function assert(cond: unknown, message = "assertion failed"): void {
  if (cond !== true) throw new Error(message);
}

/** Throws unless `actual === expected`; objects compare by identity. */
export function assertEqual(
  actual: unknown,
  expected: unknown,
  message = "not equal",
): void {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${show(expected)}, got ${show(actual)}`,
    );
  }
}

/** Throws unless `actual` and `expected` have the same JSON. */
export function assertJson(
  actual: unknown,
  expected: unknown,
  message = "not the same JSON",
): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message}: expected ${e}, got ${a}`);
}

/** Throws unless `actual` is finite and within `epsilon` of `expected`. */
export function assertNear(
  actual: number,
  expected: number,
  epsilon: number,
  message = "not near",
): void {
  // A message passed as epsilon would make the comparison always false; most
  // callers are not type-checked yet.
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

/**
 * Throws unless `fn` throws an error whose message matches `pattern`, so a
 * TypeError from a broken fixture doesn't pass for the expected rejection.
 */
export function assertThrows(
  fn: () => unknown,
  pattern: RegExp,
  message = "expected a throw",
): void {
  try {
    fn();
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (pattern.test(text) !== true) {
      throw new Error(`${message}: threw ${show(text)}, not ${pattern}`);
    }
    return;
  }
  throw new Error(`${message}: didn't throw`);
}

/** assertThrows for an async `fn`: it must reject, as `pattern` says. */
export async function assertRejects(
  fn: () => unknown,
  pattern: RegExp,
  message = "expected a rejection",
): Promise<void> {
  try {
    await fn();
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (pattern.test(text) !== true) {
      throw new Error(`${message}: rejected ${show(text)}, not ${pattern}`);
    }
    return;
  }
  throw new Error(`${message}: didn't reject`);
}
