// `deno test --preload`: gives each test file its own empty localStorage.
// Deno's own persists to disk and is shared by every test worker, so an
// archived cvar one file sets (Cvar_SaveToStorage) is what another file reads
// at registration, in the same run or a later one.
// @ts-nocheck: converted from JavaScript, not typed yet

const items = new Map();

Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key) => items.get(String(key)) ?? null,
    setItem: (key, value) => {
      items.set(String(key), String(value));
    },
    removeItem: (key) => {
      items.delete(String(key));
    },
    clear: () => items.clear(),
    key: (index) => [...items.keys()][index] ?? null,
    get length() {
      return items.size;
    },
  },
  configurable: true,
  writable: true,
});
