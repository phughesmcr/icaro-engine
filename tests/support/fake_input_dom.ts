/// <reference lib="dom" />
// A fake page for the input tests: event-target elements, and the document,
// window and matchMedia globals that inInit and touch.ts read.

import { stubGlobal } from "./stub_global.ts";

type Listener = (event: object) => void;

/** What an element, the document and the window have in common here */
class FakeNode {
  readonly tagName: string;
  id = "";
  readonly style: Record<string, string | undefined> = {};
  readonly children: FakeElement[] = [];
  parent: FakeNode | null = null;
  readonly listeners = new Map<string, Listener[]>();
  textContent: string | null = "";
  readonly attributes: Record<string, string> = {};
  readonly classList = {
    add() {},
    remove() {},
    toggle() {},
    contains: () => false,
  };

  constructor(tag: string) {
    this.tagName = tag;
  }

  setAttribute(name: string, value: unknown): void {
    this.attributes[name] = String(value);
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child: FakeElement, ref: FakeElement): FakeElement {
    child.parent = this;
    const i = this.children.indexOf(ref);
    if (i < 0) this.children.push(child);
    else this.children.splice(i, 0, child);
    return child;
  }

  remove(): void {
    if (this.parent === null) return;
    const list: FakeNode[] = this.parent.children;
    list.splice(list.indexOf(this), 1);
    this.parent = null;
  }

  contains(other: FakeNode | null | undefined): boolean {
    for (let n = other; n !== null && n !== undefined; n = n.parent) {
      if (n === this) return true;
    }
    return false;
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(type, list);
    if (!list.includes(listener)) list.push(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type);
    if (list !== undefined && list.includes(listener)) {
      list.splice(list.indexOf(listener), 1);
    }
  }

  getBoundingClientRect(): DOMRect {
    return new DOMRect(0, 0, 640, 480);
  }

  /** Runs the `type` listeners */
  fire(type: string, event: object): void {
    for (const l of (this.listeners.get(type) ?? []).slice()) l(event);
  }
}

/**
 * An element the engine takes for a real one. It has only FakeNode's members:
 * the rest of HTMLElement's are missing at run time.
 */
export type FakeElement = HTMLElement & FakeNode;

export interface FakePage {
  document: Document & FakeNode & {
    body: FakeElement;
    activeElement: Element | null;
    pointerLockElement: Element | null;
    visibilityState: DocumentVisibilityState;
    fullscreenElement: Element | null;
  };
  window: Window & FakeNode & { innerWidth: number; innerHeight: number };
  body: FakeElement;
}

/** An element that records its listeners and children; `fire` runs them. */
export function makeElement(tag = "DIV"): FakeElement {
  return new FakeNode(tag) as FakeElement;
}

/** A visible, unlocked, windowed 640×480 page. */
export function makeInputDom(): FakePage {
  const body = makeElement("BODY");
  const document = Object.assign(new FakeNode("DOCUMENT"), {
    body,
    activeElement: null,
    pointerLockElement: null,
    visibilityState: "visible",
    fullscreenElement: null,
    createElement: (tag: string) => makeElement(tag.toUpperCase()),
  }) as FakePage["document"];
  const window = Object.assign(new FakeNode("WINDOW"), {
    innerWidth: 640,
    innerHeight: 480,
  }) as FakePage["window"];
  return { document, window, body };
}

/**
 * Runs `fn( dom )` with the page installed as the globals, then restores them;
 * after the returned promise settles if `fn` is async. `pointer` is the one
 * media query that matches: by default a desktop with a mouse.
 */
export function withFakeGlobals<T>(
  dom: FakePage,
  fn: (dom: FakePage) => T,
  { pointer = "(any-pointer: fine)" } = {},
): T {
  const globals = new DisposableStack();
  globals.use(stubGlobal("document", dom.document));
  globals.use(stubGlobal("window", dom.window));
  globals.use(
    stubGlobal("matchMedia", (query: string) => ({
      matches: query === pointer,
    })),
  );
  return settle(() => fn(dom), () => globals.dispose());
}

/** What withInputDom calls of web_input.ts */
type InputModule = Pick<
  typeof import("../../src/platform/browser/web_input.ts"),
  "inInit" | "inShutdown"
>;

/**
 * `withFakeGlobals` around `input.inInit( dom.body )`, with `input` the
 * test's web_input.ts. inShutdown follows `fn` unless `shutdown` is false.
 */
export function withInputDom<T>(
  input: InputModule,
  fn: (dom: FakePage) => T,
  { dom = makeInputDom(), shutdown = true } = {},
): T {
  return withFakeGlobals(dom, () => {
    input.inInit(dom.body);
    return settle(() => fn(dom), () => {
      if (shutdown) input.inShutdown();
    });
  });
}

/** Runs `cleanup` after `run`, or once the promise it returns settles */
function settle<T>(run: () => T, cleanup: () => void): T {
  let result: T;
  try {
    result = run();
  } catch (e) {
    cleanup();
    throw e;
  }

  if (result instanceof Promise) return result.finally(cleanup) as T;
  cleanup();
  return result;
}
