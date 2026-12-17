// Fingers on the touch controls of a fake page (fake_input_dom.ts): elements
// get boxes from their styles, as the layout sets them, and pointer events go
// to the controls' overlay, which is where real ones bubble to.
// @ts-nocheck: the fake page is untyped
import { makeInputDom, withFakeGlobals } from "./fake_input_dom.ts";

/** The element with id `id` under `root`, or null */
export function byId(root, id) {
  if (root.id === id) return root;
  for (const c of root.children ?? []) {
    const found = byId(c, id);
    if (found !== null) return found;
  }
  return null;
}

// A length from the element's style, else its cssText, in CSS px of `full`
// (safe-area insets count as 0)
function length(el, name, full) {
  const css = el.style.cssText ?? "";
  const value = el.style[name] ??
    css.match(new RegExp("(?:^|[\\s;])" + name + ":\\s*([^;]+);"))?.[1] ?? "";
  if (value === "") return null;
  if (value.endsWith("%")) return parseFloat(value) * full / 100;
  return parseFloat(value.match(/(-?[\d.]+)(px)?\)?$/)?.[1] ?? "0");
}

/** The box `el`'s style puts it in on a width x height page */
export function styleBox(el, width = 640, height = 480) {
  const w = length(el, "width", width) ?? 0;
  const h = length(el, "height", height) ?? 0;
  const right = length(el, "right", width);
  const bottom = length(el, "bottom", height);
  const left = length(el, "left", width) ??
    (right === null ? 0 : width - right - w);
  const top = length(el, "top", height) ??
    (bottom === null ? 0 : height - bottom - h);
  return { left, top, width: w, height: h, right: left + w, bottom: top + h };
}

function setBoxes(el, width, height) {
  el.getBoundingClientRect = () => styleBox(el, width, height);
  for (const c of el.children ?? []) setBoxes(c, width, height);
}

/** A touch PointerEvent; `extra` overrides any field */
export function pointerEvent(type, id, x, y, extra) {
  return Object.assign({
    type,
    pointerId: id,
    pointerType: "touch",
    isPrimary: false,
    clientX: x,
    clientY: y,
    timeStamp: 0,
    target: null,
    preventDefault() {},
  }, extra);
}

/** Fingers on the game controls under `body` */
export function fingers(body, width = 640, height = 480) {
  const at = new Map(); // where each pointer last was
  const overlay = () => byId(body, "touch-controls");
  const fire = (type, id, x, y, extra) => {
    at.set(id, [x, y]);
    overlay().fire(
      type,
      pointerEvent(type, id, x, y, { target: overlay(), ...extra }),
    );
  };
  const centre = (elementId) => {
    const el = byId(body, elementId);
    if (el === null) throw new Error("no element " + elementId);
    setBoxes(overlay(), width, height);
    const r = el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  };
  const down = (id, x, y, extra) => {
    setBoxes(overlay(), width, height);
    fire("pointerdown", id, x, y, extra);
  };
  return {
    centre,
    down,
    /** Puts pointer `id` on the middle of the element `elementId` */
    downOn(id, elementId, extra) {
      const [x, y] = centre(elementId);
      down(id, x, y, extra);
    },
    move: (id, x, y, extra) => fire("pointermove", id, x, y, extra),
    up(id, x = at.get(id)?.[0], y = at.get(id)?.[1]) {
      fire("pointerup", id, x, y);
    },
    cancel: (id) => fire("pointercancel", id, ...at.get(id)),
    lose: (id) => fire("lostpointercapture", id, ...at.get(id)),
  };
}

let page = null;

/**
 * Runs `fn` with the game controls up on a fresh 640x480 page, default layout
 * and look and stick settings, and `cvars` set for the call
 */
export async function withTouchControls(cvars, fn) {
  const touch = await import("../../src/platform/browser/touch/touch.ts");
  const tl = await import("../../src/platform/browser/touch/touch_layout.ts");
  const c = await import("../../src/platform/browser/touch/touch_cvars.ts");
  const { wireInput } = await import("../../src/wire/client.ts");
  wireInput(null);
  page ??= makeInputDom(); // the controls are built once
  const dom = page;
  await withFakeGlobals(dom, () => {
    const saved = Object.keys(cvars).map((n) => [n, c[n].string]);
    const set = (name, value) => {
      c[name].string = value;
      c[name].value = Number(value);
    };
    try {
      for (const [n, v] of Object.entries(cvars)) set(n, v);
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
