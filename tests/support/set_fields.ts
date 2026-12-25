// Fields of the engine's state set for as long as a test needs them.
// Origin: Icaro

/** Sets `fields` on `target` and returns what puts the old values back */
export function setFields<T extends object>(
  target: T,
  fields: Partial<NoInfer<T>>,
): () => void {
  const saved = Object.fromEntries(
    Object.keys(fields).map((key) => [key, Reflect.get(target, key)]),
  );
  Object.assign(target, fields);
  return () => {
    Object.assign(target, saved);
  };
}
