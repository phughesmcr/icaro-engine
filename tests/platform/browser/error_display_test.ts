// The crash screen (src/platform/browser/error_display.ts): shown as text, what
// Copy details gives away, and which uncaught errors show it.

import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "@std/assert";
import {
  CRASH_ISSUES_URL,
  crashPageStarted,
  crashScrub,
  crashWatchPage,
  sysBrowserErrorDisplay,
} from "../../../src/platform/browser/error_display.ts";
import { SysError } from "../../../src/platform/sys.ts";

class FakeElement {
  children: FakeElement[] = [];
  attributes: Record<string, string> = {};
  listeners: Record<string, () => unknown> = {};
  style = { cssText: "" };
  textContent = "";
  value = "";
  href = "";
  id = "";
  open = false;
  selected = false;
  isConnected = false;
  readonly tag: string;
  constructor(tag: string) {
    this.tag = tag;
  }
  append(child: FakeElement) {
    this.children.push(child);
  }
  replaceChildren(...children: FakeElement[]) {
    this.children = children;
    for (const child of children) child.isConnected = true;
  }
  set innerHTML(html: string) {
    throw new Error("parsed as HTML: " + html);
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  addEventListener(type: string, listener: () => unknown) {
    this.listeners[type] = listener;
  }
  focus() {}
  select() {
    this.selected = true;
  }
  *all(): Generator<FakeElement> {
    yield this;
    for (const child of this.children) yield* child.all();
  }
}

const SEARCH = "?room=ABCD2345&name=Ranger&map=start";

/** Runs fn with a fake page; console errors are swallowed */
async function withPage(
  clipboard: { writeText(text: string): Promise<void> } | undefined,
  fn: (body: FakeElement) => void | Promise<void>,
) {
  const body = new FakeElement("body");
  const globals = {
    document: {
      body,
      createElement: (tag: string) => new FakeElement(tag),
      querySelector: () => ({
        getAttribute: () => "./assets/index-a1B2c3D4.js",
      }),
    },
    location: { pathname: "/icaro/", search: SEARCH, reload() {} },
    navigator: { userAgent: "TestBrowser/1.0.2.3", clipboard },
  };
  const saved = Object.keys(globals).map((key) =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const
  );
  const error = console.error;
  console.error = () => {};
  try {
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    await fn(body);
  } finally {
    console.error = error;
    // the page is gone: the next one's first error is shown
    for (const child of body.children) child.isConnected = false;
    for (const [key, descriptor] of saved) {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, descriptor);
    }
  }
}

function find(body: FakeElement, tag: string, text?: string): FakeElement {
  const found = [...body.all()].find((e) =>
    e.tag === tag && (text === undefined || e.textContent === text)
  );
  assert(found !== undefined, "no " + tag + " " + (text ?? ""));
  return found;
}

Deno.test("crash screen: shows the message as text, with its ways out", async () => {
  await withPage(undefined, (body) => {
    const name = '<b>&amp;</b><img src=x onerror="alert(1)">';
    sysBrowserErrorDisplay(name + " not found");
    assertEquals(
      find(body, "pre").textContent,
      "Sys_Error: " + name + " not found",
    );
    find(body, "h1", "The game stopped");
    find(body, "button", "Reload");
    assertEquals(
      find(body, "a", "Back to the launcher").href,
      "/icaro/?launcher=1",
    );
    assertEquals(
      find(body, "a", "Icaro's issues on GitHub").href,
      CRASH_ISSUES_URL,
    );
    assertEquals(find(body, "main").attributes.role, "alertdialog");

    // a later error follows from the first, which stays
    sysBrowserErrorDisplay("second");
    assertStringIncludes(find(body, "pre").textContent, "not found");

    // the game, if it still runs, gets no key or touch
    for (const type of ["keydown", "touchend", "mousedown"]) {
      const event = new Event(type, { cancelable: true });
      let stopped = false;
      event.stopPropagation = () => stopped = true;
      globalThis.dispatchEvent(event);
      assert(stopped, type);
      assertFalse(event.defaultPrevented, type);
    }
  });
});

Deno.test("crash screen: Copy details copies no room, name or address", async () => {
  let copied = "";
  const clipboard = {
    writeText: (text: string) => {
      copied = text;
      return Promise.resolve();
    },
  };
  await withPage(clipboard, async (body) => {
    sysBrowserErrorDisplay(
      "Ranger lost ws://10.0.0.2:26000 in room ABCD2345",
    );
    find(body, "button", "Copy details").listeners.click();
    await Promise.resolve();
    assertStringIncludes(
      copied,
      "Message: Sys_Error: <removed> lost <address> in room <removed>",
    );
    assertStringIncludes(copied, "Build: index-a1B2c3D4\n");
    assertStringIncludes(copied, "Renderer: none\n");
    assertStringIncludes(copied, "Browser: TestBrowser/1.0.2.3\n");
    assertFalse(/Ranger|ABCD2345|10\.0\.0\.2|map=start/.test(copied), copied);
    assertEquals(find(body, "p", "Copied.").attributes.role, "status");
  });
});

Deno.test("crash screen: without a clipboard the details are selected", async () => {
  await withPage(undefined, (body) => {
    sysBrowserErrorDisplay("no clipboard here");
    find(body, "button", "Copy details").listeners.click();
    const text = find(body, "textarea");
    assert(text.selected, "selected");
    assert(find(body, "details").open, "open");
    assertStringIncludes(text.value, "no clipboard here");
  });
});

Deno.test("crash screen: a page that can't build it still shows the message", async () => {
  await withPage(undefined, (body) => {
    Object.defineProperty(globalThis, "location", {
      configurable: true,
      value: undefined,
    });
    sysBrowserErrorDisplay("still here");
    assertEquals(find(body, "pre").textContent, "Sys_Error: still here");
    assertEquals(find(body, "pre").attributes.role, "alert");
  });
});

Deno.test("crash screen: scrubbing keeps stack paths and drops hosts and queries", () => {
  const scrub = (text: string) => crashScrub(text, "");
  assertEquals(
    scrub("at f (https://play.example:8443/assets/engine-a1.js?v=2:12:34567)"),
    "at f (/assets/engine-a1.js:12:34567)",
  );
  assertEquals(
    scrub("wss://lobby.example/?code=x and example.com:26000 and [fe80::1]:5"),
    "<address> and <address> and <address>",
  );
  assertEquals(scrub("192.168.1.20 2001:db8::8a2e"), "<address> <address>");
  assertEquals(scrub("engine.js:12345 R_Init::x"), "engine.js:12345 R_Init::x");
});

// the last two: crashPageStarted can't be undone
async function pageError(
  page: EventTarget,
  type: string,
  field: "error" | "reason",
  value: unknown,
) {
  const event = new Event(type);
  Object.defineProperty(event, field, { value });
  page.dispatchEvent(event);
  await new Promise((resolve) => setTimeout(resolve, 5));
}

Deno.test("crash screen: an uncaught error before main() runs shows it", async () => {
  const page = new EventTarget();
  crashWatchPage(page);
  await withPage(undefined, async (body) => {
    await pageError(page, "error", "error", null); // "Script error."
    await pageError(page, "error", "error", new SysError("shown already"));
    await pageError(page, "unhandledrejection", "reason", new Error("async"));
    assertEquals(body.children, []);
    await pageError(page, "error", "error", new TypeError("module broke"));
    assertEquals(find(body, "pre").textContent, "Sys_Error: module broke");
    const details = find(body, "textarea").value;
    assertStringIncludes(details, "TypeError: module broke");
    assertStringIncludes(details, "Error: async");
  });
});

Deno.test("crash screen: once main() runs, uncaught errors don't cover the game", async () => {
  const page = new EventTarget();
  crashWatchPage(page);
  crashPageStarted();
  await withPage(undefined, async (body) => {
    await pageError(page, "error", "error", new Error("harmless"));
    await pageError(page, "unhandledrejection", "reason", "harmless too");
    assertEquals(body.children, []);
  });
});
