// Origin: Icaro
// Exhaustiveness check for switches (web-only, no C counterpart)

/**
 * The default of a switch that handles every case: a case added to the type
 * but not to the switch fails to compile, and a value from outside the type
 * throws. Where such a value has its own handling, write
 * `value satisfies never;` instead.
 */
export function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${JSON.stringify(value)}`);
}
