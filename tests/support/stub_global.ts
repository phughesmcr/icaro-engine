// A global replaced for as long as a test needs it.
// Origin: Icaro

/**
 * Makes `globalThis[name]` hold `value` until the result is disposed, which
 * puts back what was there. `value` is unknown as a fake has only the parts the
 * code under test reads; undefined hides a global.
 */
export function stubGlobal(
  name: keyof typeof globalThis,
  value: unknown,
): Disposable {
  const old = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    enumerable: true,
    writable: true,
  });
  return {
    [Symbol.dispose]() {
      if (old !== undefined) Object.defineProperty(globalThis, name, old);
      else Reflect.deleteProperty(globalThis, name);
    },
  };
}
