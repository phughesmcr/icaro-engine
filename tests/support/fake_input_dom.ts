// A fake page for the input tests: event-target elements, and the document,
// window and matchMedia globals that inInit and touch.ts read.
// @ts-nocheck: converted from JavaScript, not typed yet

/** An element that records its listeners and children; `fire` runs them. */
export function makeElement(tag = "DIV") {
  const listeners = new Map();
  return {
    tagName: tag,
    id: "",
    style: {},
    children: [],
    parent: null,
    listeners,
    textContent: "",
    attributes: {},
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains: () => false,
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    appendChild(child) {
      child.parent = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parent = this;
      const i = this.children.indexOf(ref);
      if (i < 0) this.children.push(child);
      else this.children.splice(i, 0, child);
      return child;
    },
    remove() {
      if (this.parent === null) return;
      const list = this.parent.children;
      list.splice(list.indexOf(this), 1);
      this.parent = null;
    },
    contains(other) {
      for (let n = other; n !== null && n !== undefined; n = n.parent) {
        if (n === this) return true;
      }
      return false;
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      const list = listeners.get(type);
      if (!list.includes(listener)) list.push(listener);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type);
      if (list !== undefined && list.includes(listener)) {
        list.splice(list.indexOf(listener), 1);
      }
    },
    getBoundingClientRect() {
      return {
        left: 0,
        top: 0,
        right: 640,
        bottom: 480,
        width: 640,
        height: 480,
      };
    },
    fire(type, event) {
      for (const l of (listeners.get(type) ?? []).slice()) l(event);
    },
  };
}

/** A visible, unlocked, windowed 640×480 page. */
export function makeInputDom() {
  const document = makeElement("DOCUMENT");
  const body = makeElement("BODY");
  document.body = body;
  document.activeElement = null;
  document.pointerLockElement = null;
  document.visibilityState = "visible";
  document.fullscreenElement = null;
  document.createElement = (tag) => makeElement(tag.toUpperCase());
  const window = makeElement("WINDOW");
  window.innerWidth = 640;
  window.innerHeight = 480;
  return { document, window, body };
}

/**
 * Runs `fn( dom )` with the page installed as the globals, then restores them;
 * after the returned promise settles if `fn` is async. `pointer` is the one
 * media query that matches: by default a desktop with a mouse.
 */
export function withFakeGlobals(
  dom,
  fn,
  { pointer = "(any-pointer: fine)" } = {},
) {
  const fakes = {
    document: dom.document,
    window: dom.window,
    matchMedia: (query) => ({ matches: query === pointer }),
  };
  const saved = {};
  for (const name in fakes) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value: fakes[name],
    });
  }

  return settle(() => fn(dom), () => {
    for (const name in saved) {
      if (saved[name] === undefined) delete globalThis[name];
      else Object.defineProperty(globalThis, name, saved[name]);
    }
  });
}

/**
 * `withFakeGlobals` around `input.inInit( dom.body )`, with `input` the
 * test's web_input.ts. inShutdown follows `fn` unless `shutdown` is false.
 */
export function withInputDom(
  input,
  fn,
  { dom = makeInputDom(), shutdown = true } = {},
) {
  return withFakeGlobals(dom, () => {
    input.inInit(dom.body);
    return settle(() => fn(dom), () => {
      if (shutdown) input.inShutdown();
    });
  });
}

function settle(run, cleanup) {
  let result;
  try {
    result = run();
  } catch (e) {
    cleanup();
    throw e;
  }

  if (typeof result?.then === "function") return result.finally(cleanup);
  cleanup();
  return result;
}
