// `deno test --preload`: gives each test file its own empty localStorage.
// Deno's own persists to disk and is shared by every test worker, so an
// archived cvar one file sets (Cvar_SaveToStorage) is what another file reads
// at registration, in the same run or a later one.

const items = new Map<string, string>();

Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => items.get(String(key)) ?? null,
    setItem: (key: string, value: string) => {
      items.set(String(key), String(value));
    },
    removeItem: (key: string) => {
      items.delete(String(key));
    },
    clear: () => items.clear(),
    key: (index: number) => [...items.keys()][index] ?? null,
    get length() {
      return items.size;
    },
  },
  configurable: true,
  writable: true,
});
