// The error that a promise is rejected with.

import { assertInstanceOf } from "./assert.ts";

/** The Error `promise` is rejected with, or null if it resolves */
export function rejection(promise: Promise<unknown>): Promise<Error | null> {
  return promise.then(() => null, (error: unknown) => {
    assertInstanceOf(error, Error);
    return error;
  });
}
