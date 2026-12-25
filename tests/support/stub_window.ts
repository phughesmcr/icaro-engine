// Stands in for the page's window, which Deno has none of.

/** Puts `fields` in the page's window's place; returns what undoes it. */
export function stubWindow(fields: object): () => void {
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    value: fields,
    configurable: true,
    writable: true,
  });
  return () => {
    if (old !== undefined) Object.defineProperty(globalThis, "window", old);
    else Reflect.deleteProperty(globalThis, "window");
  };
}
