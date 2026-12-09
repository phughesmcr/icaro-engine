// Origin: Icaro
/**
 * The registration the platform ports share: a driver hands its hooks to a
 * port object whose fields start as no-op defaults.
 * @module
 */

/** Thrown by Port_Register for a hook its port has no field for. */
export class UnknownPortHookError extends Error {
  constructor(port: string, key: string) {
    super(port + ": unknown hook " + key);
    this.name = "UnknownPortHookError";
  }
}

/**
 * Copies each hook that is set into port. A hook the port has no field for is
 * skipped, or throws UnknownPortHookError when name is given (the error says
 * which port).
 */
export function Port_Register<T extends object>(
  port: T,
  hooks: Partial<T>,
  name: string | null = null,
): void {
  for (const key of Object.keys(hooks) as (keyof T & string)[]) {
    if (Object.hasOwn(port, key) === false) {
      if (name !== null) throw new UnknownPortHookError(name, key);
      continue;
    }
    const val = hooks[key];
    if (val !== undefined) port[key] = val;
  }
}
