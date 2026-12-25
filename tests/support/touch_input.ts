// Fingers on the touch controls of a fake page (fake_input_dom.ts): elements
// get boxes from their styles, as the layout sets them, and pointer events go
// to the controls' overlay, which is where real ones bubble to.
import {
  type FakeElement,
  type FakePage,
  makeInputDom,
  withFakeGlobals,
} from "./fake_input_dom.ts";

/** The element with id `id` under `root`, or null */
export function byId(root: FakeElement, id: string): FakeElement | null {
  if (root.id === id) return root;
  for (const c of root.children) {
    const found = byId(c, id);
    if (found !== null) return found;
  }
  return null;
}

// A length from the element's style, else its cssText, in CSS px of `full`
// (safe-area insets count as 0)
function length(el: FakeElement, name: string, full: number): number | null {
  const css = el.style.cssText ?? "";
  const value = el.style[name] ??
    css.match(new RegExp("(?:^|[\\s;])" + name + ":\\s*([^;]+);"))?.[1] ?? "";
  if (value === "") return null;
  if (value.endsWith("%")) return parseFloat(value) * full / 100;
  return parseFloat(value.match(/(-?[\d.]+)(px)?\)?$/)?.[1] ?? "0");
}

/** The box `el`'s style puts it in on a width x height page */
export function styleBox(el: FakeElement, width = 640, height = 480) {
  const w = length(el, "width", width) ?? 0;
  const h = length(el, "height", height) ?? 0;
  const right = length(el, "right", width);
  const bottom = length(el, "bottom", height);
  const left = length(el, "left", width) ??
    (right === null ? 0 : width - right - w);
  const top = length(el, "top", height) ??
    (bottom === null ? 0 : height - bottom - h);
  return new DOMRect(left, top, w, h);
}

function setBoxes(el: FakeElement, width: number, height: number): void {
  el.getBoundingClientRect = () => styleBox(el, width, height);
  for (const c of el.children) setBoxes(c, width, height);
}

type PointerFields = Partial<PointerEvent>;

/** A touch PointerEvent; `extra` overrides any field */
export function pointerEvent(
  type: string,
  id: number,
  x: number,
  y: number,
  extra: PointerFields = {},
): PointerFields {
  return {
    type,
    pointerId: id,
    pointerType: "touch",
    isPrimary: false,
    clientX: x,
    clientY: y,
    timeStamp: 0,
    target: null,
    preventDefault() {},
    ...extra,
  };
}

/** Fingers on the game controls under `body` */
export function fingers(body: FakeElement, width = 640, height = 480) {
  // where each pointer last was
  const at = new Map<number, [x: number, y: number]>();
  const last = (id: number) => {
    const point = at.get(id);
    if (point === undefined) throw new Error("pointer " + id + " is not down");
    return point;
  };
  const element = (id: string) => {
    const el = byId(body, id);
    if (el === null) throw new Error("no element " + id);
    return el;
  };
  const overlay = () => element("touch-controls");
  const fire = (
    type: string,
    id: number,
    x: number,
    y: number,
    extra?: PointerFields,
  ) => {
    at.set(id, [x, y]);
    overlay().fire(
      type,
      pointerEvent(type, id, x, y, { target: overlay(), ...extra }),
    );
  };
  const centre = (elementId: string): [x: number, y: number] => {
    const el = element(elementId);
    setBoxes(overlay(), width, height);
    const r = el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  };
  const down = (id: number, x: number, y: number, extra?: PointerFields) => {
    setBoxes(overlay(), width, height);
    fire("pointerdown", id, x, y, extra);
  };
  return {
    centre,
    down,
    /** Puts pointer `id` on the middle of the element `elementId` */
    downOn(id: number, elementId: string, extra?: PointerFields) {
      const [x, y] = centre(elementId);
      down(id, x, y, extra);
    },
    move: (id: number, x: number, y: number, extra?: PointerFields) =>
      fire("pointermove", id, x, y, extra),
    up(id: number, x = last(id)[0], y = last(id)[1]) {
      fire("pointerup", id, x, y);
    },
    cancel: (id: number) => fire("pointercancel", id, ...last(id)),
    lose: (id: number) => fire("lostpointercapture", id, ...last(id)),
  };
}

type TouchCvars =
  typeof import("../../src/platform/browser/touch/touch_cvars.ts");
type TouchCvarName = Extract<keyof TouchCvars, `touch_${string}`>;

/** The page with the game controls up, and what drives them */
export interface TouchPage extends FakePage {
  touch: typeof import("../../src/platform/browser/touch/touch.ts");
  tl: typeof import("../../src/platform/browser/touch/touch_layout.ts");
  touched: ReturnType<typeof fingers>;
}

let page: FakePage | null = null;

/**
 * Runs `fn` with the game controls up on a fresh 640x480 page, default layout
 * and look and stick settings, and `cvars` set for the call
 */
export async function withTouchControls(
  cvars: Partial<Record<TouchCvarName, string>>,
  fn: (page: TouchPage) => unknown,
): Promise<void> {
  const touch = await import("../../src/platform/browser/touch/touch.ts");
  const tl = await import("../../src/platform/browser/touch/touch_layout.ts");
  const c = await import("../../src/platform/browser/touch/touch_cvars.ts");
  const { wireInput } = await import("../../src/wire/client.ts");
  wireInput(null);
  page ??= makeInputDom(); // the controls are built once
  const dom = page;
  await withFakeGlobals(dom, () => {
    const wanted = Object.entries(cvars) as [TouchCvarName, string][];
    const saved = wanted.map(([n]) => [n, c[n].string] as const);
    const set = (name: TouchCvarName, value: string) => {
      c[name].string = value;
      c[name].value = Number(value);
    };
    try {
      for (const [n, v] of wanted) set(n, v);
      tl.tlSetStore(tl.tlParse(null));
      touch.touchInit(dom.body);
      touch.touchEnable();
      touch.touchFrame();
      touch.touchGetLookDelta();
      return fn({ ...dom, touch, tl, touched: fingers(dom.body) });
    } finally {
      touch.touchDisable();
      for (const [n, v] of saved) set(n, v);
      tl.tlSetStore(tl.tlParse(null));
    }
  }, { pointer: "(pointer: coarse)" });
}
