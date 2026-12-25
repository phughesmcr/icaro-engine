// Narrows a value a test needs to be there.

import { assertExists } from "./assert.ts";

/** `value`, which fails the test when null or undefined */
export function required<T>(
  value: T,
  what = "a value the test needs",
): NonNullable<T> {
  assertExists(value, what);
  return value;
}
