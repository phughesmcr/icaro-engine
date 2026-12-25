// Origin: Icaro
// Reading JSON the engine didn't just write itself: a server's reply, or what
// the browser stored for an earlier build. It is unknown until each field has
// been checked.

/** A JSON object whose fields haven't been checked. */
export type JsonObject = Readonly<Record<string, unknown>>;

/** The value `text` holds, or undefined when it isn't JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Whether `value` is a JSON object: not null, and not an array. */
export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` is a usable number: JSON.parse reads 1e999 as Infinity. */
export function isFiniteNumber(value: unknown): value is number {
  return Number.isFinite(value);
}
