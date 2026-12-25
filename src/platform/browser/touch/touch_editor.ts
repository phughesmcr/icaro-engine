/// <reference lib="dom" />
// Origin: Icaro
// Touch HUD layout editor
//
// Web-only. An HTML layer over the touch controls (opened
// with touch_editlayout, or Edit Layout on the Touch Controls page) where the
// player drags buttons to move them, picks one to resize, hide or bring it
// back, adds buttons that run any console command, and keeps several layouts
// as named profiles (touch_layout.ts). Where a button sits and how big it is
// changes only for the way up the screen is held, which the hint line names;
// turning it shows the other arrangement. touch_layout <name> switches profile
// from the console or a config.
//
// While it is open it takes every pointer and key event in the capture phase
// on window, before web_input.ts's document listeners: a mouse click would
// otherwise switch the page out of touch mode, and keys typed into a label
// would reach the game.

import { touchPort } from "../../ports/touch_port.ts";
import {
  TL_HIDE_ONLY,
  TL_MAX_COMMAND,
  TL_MAX_CUSTOM,
  TL_MAX_LABEL,
  TL_MAX_NAME,
  TL_MAX_PROFILES,
  TL_MAX_SIZE,
  TL_MIN_SIZE,
  TL_MOVABLE,
  tlActive,
  tlAddCustom,
  tlAddProfile,
  tlDeleteActive,
  tlHideButton,
  tlMovable,
  tlMoveButton,
  tlMoveCustom,
  tlRemoveCustom,
  tlRenameActive,
  tlResetButtons,
  tlSave,
  tlSetActive,
  tlSetCustom,
  tlSizeButton,
  tlSizeCustom,
  tlStickSide,
  tlStore,
} from "./touch_layout.ts";
import {
  type EditTarget,
  touchEditTargets,
  touchIsInitialized,
  touchLayoutMirrored,
  touchLayoutScale,
  touchRelayout,
  touchSetEditing,
  touchShownButton,
} from "./touch.ts";
import { touchUpright } from "./touch_cvars.ts";
import { gameButtons } from "./touch_controls.ts";

const cmdAddCommand = (name: string, fn: () => void) =>
  touchPort.cmdAddCommand(name, fn);
const cmdArgc = () => touchPort.cmdArgc();
const cmdArgv = (i: number) => touchPort.cmdArgv(i);
const conPrintf = (fmt: string, ...args: unknown[]) =>
  touchPort.conPrintf(fmt, ...args);

let open = false;

/** The editor's elements that change after they are built */
interface EditorElements {
  readonly layer: HTMLElement;
  readonly toolbar: HTMLElement;
  readonly profileSelect: HTMLSelectElement;
  readonly nameInput: HTMLInputElement;
  readonly deleteButton: HTMLButtonElement;
  readonly resetButton: HTMLButtonElement;
  readonly addButton: HTMLButtonElement;
  readonly selRow: HTMLElement;
  readonly selName: HTMLElement;
  readonly sizeInput: HTMLInputElement;
  readonly hideButton: HTMLButtonElement;
  readonly customRow: HTMLElement;
  readonly labelInput: HTMLInputElement;
  readonly commandInput: HTMLInputElement;
  readonly hintLine: HTMLElement;
  readonly wayLabel: HTMLElement;
}

/** Built the first time the editor opens, then kept */
let ui: EditorElements | null = null;

// The picked button: its element id and custom index (-1: built-in), or ""
let selId = "";
let selCustom = -1;

// A drag in progress: the pointer, where it started, and the button's centre
// then (layout units)
let dragPointer = -1;
const dragStart = { x: 0, y: 0, cx: 0, cy: 0, size: 0 };
const targets: EditTarget[] = [];

// The way up the editor last showed the buttons for
let upright = false;

// A second tap on Delete or Reset within this time confirms it
const CONFIRM_MS = 3000;
let confirmWhat: "" | "delete" | "reset" = "";
let confirmTime = 0;

/** Registers touch_editlayout and touch_layout */
export function teInit(): void {
  cmdAddCommand("touch_editlayout", teEditLayoutF);
  cmdAddCommand("touch_layout", teLayoutF);
}

function teEditLayoutF(): void {
  if (open) return;
  teOpen();
}

// touch_layout: list the profiles; touch_layout <name>: switch to one
function teLayoutF(): void {
  const s = tlStore();
  if (cmdArgc() < 2) {
    conPrintf("Touch layouts (* in use):\n");
    for (const p of s.profiles) {
      conPrintf((p.name === s.active ? " * " : "   ") + p.name + "\n");
    }
    return;
  }

  let name = cmdArgv(1);
  for (let i = 2; i < cmdArgc(); i++) name += " " + cmdArgv(i);
  if (!tlSetActive(name)) {
    conPrintf('No touch layout "' + name + '"\n');
    return;
  }
  if (touchIsInitialized()) touchRelayout();
  if (open) teRefresh();
}

/** Is the editor open */
export function teIsOpen(): boolean {
  return open;
}

/** Opens the editor over the touch controls */
export function teOpen(): void {
  if (open) return;
  if (!touchIsInitialized() || typeof document === "undefined") {
    conPrintf("touch_editlayout: this device has no touch controls\n");
    return;
  }

  if (ui === null) ui = teBuild();
  open = true;
  selId = "";
  selCustom = -1;
  dragPointer = -1;
  confirmWhat = "";
  upright = touchUpright();
  ui.layer.style.display = "block";
  teHint(HINT);
  touchSetEditing(true);

  for (const type of CAPTURED) {
    window.addEventListener(type, teOnEvent, {
      capture: true,
      passive: false,
    });
  }
  window.addEventListener("resize", teResize);
  teRefresh();
}

// The screen turned: shows the other way up's buttons. What was changed stays
// on the way up it was changed on, so a drag ends where it was and a Reset
// must be confirmed anew.
function teTurn(): void {
  if (touchUpright() === upright) return;
  upright = !upright;
  dragPointer = -1;
  confirmWhat = "";
  tlSave();
  teHint(HINT);
  touchRelayout();
  teRefresh();
}

function teResize(): void {
  teTurn();
  tePlaceToolbar();
}

// The toolbar's width (px) beside the top bar, on a screen on its side. From
// the bar's end on a 740 px wide phone it stops short of the ◀ button's centre
const SIDE_WIDTH = 304;

// Puts the toolbar clear of the top bar's buttons, which could not be picked
// under it: below them upright, beside them on a screen on its side, where
// there is no height to spare above the custom buttons. Measures the buttons
// itself: touchArea's bar is empty while the player uses a mouse or gamepad
function tePlaceToolbar(): void {
  if (ui === null) return;
  let left = window.innerWidth;
  let right = 0;
  let bottom = 0;
  for (const t of touchEditTargets(targets)) {
    if (!TL_HIDE_ONLY.some((b) => b.id === t.id)) continue;
    const r = t.el.getBoundingClientRect();
    left = Math.min(left, r.left);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }

  const style = ui.toolbar.style;
  if (upright) {
    style.top = bottom + 8 + "px";
    style.left = style.right = "8px";
    style.width = "fit-content";
    return;
  }
  const mirrored = touchLayoutMirrored();
  const barEnd = mirrored ? window.innerWidth - left : right;
  const start = Math.min(barEnd + 8, window.innerWidth - SIDE_WIDTH - 8);
  style.top = "calc(env(safe-area-inset-top, 0px) + 8px)";
  style.left = mirrored ? "auto" : start + "px";
  style.right = mirrored ? start + "px" : "auto";
  style.width = SIDE_WIDTH + "px";
}

/** Closes the editor and saves */
export function teClose(): void {
  if (!open || ui === null) return;
  open = false;
  dragPointer = -1;
  for (const type of CAPTURED) {
    window.removeEventListener(type, teOnEvent, { capture: true });
  }
  window.removeEventListener("resize", teResize);
  const active = document.activeElement as HTMLElement | null; // (an HTML document's)
  if (active !== null && ui.layer.contains(active)) active.blur();
  ui.layer.style.display = "none";
  tlSave();
  touchSetEditing(false);
}

// Events the editor keeps from the game while open
const CAPTURED = [
  "pointerdown",
  "pointermove",
  "pointerup",
  "pointercancel",
  "mousedown",
  "mouseup",
  "keydown",
  "keyup",
] as const;

function teOnEvent(e: Event): void {
  if (!open) return;
  e.stopPropagation();
  teTurn(); // an event can come between the turn and its resize event

  // e.type says which of these it is
  const ke = e as KeyboardEvent;
  const pe = e as PointerEvent;
  switch (e.type) {
    case "keydown":
      if (ke.key === "Escape") {
        e.preventDefault();
        teClose();
      }
      return;
    case "pointerdown":
      tePointerDown(pe);
      return;
    case "pointermove":
      tePointerMove(pe);
      return;
    case "pointerup":
    case "pointercancel":
      if (pe.pointerId === dragPointer) {
        dragPointer = -1;
        tlSave();
      }
      return;
  }
}

function tePointerDown(e: PointerEvent): void {
  // The toolbar's own controls work as usual (click, input, focus). The cast
  // is there because the DOM types target as EventTarget
  if (ui === null || ui.toolbar.contains(e.target as Node | null)) return;
  e.preventDefault();

  // The topmost button under the finger: custom ones are drawn last
  touchEditTargets(targets);
  let hit = null;
  for (let i = targets.length - 1; i >= 0; i--) {
    const t = targets[i];
    if (t.el.style.display === "none") continue;
    const r = t.el.getBoundingClientRect();
    if (
      e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top &&
      e.clientY <= r.bottom
    ) {
      hit = t;
      break;
    }
  }

  if (hit === null) {
    selId = "";
    selCustom = -1;
    teRefresh();
    return;
  }

  selId = hit.id;
  selCustom = hit.custom;
  teRefresh();

  if (!teMovable()) return;
  const b = touchShownButton(selId, selCustom);
  dragPointer = e.pointerId;
  dragStart.x = e.clientX;
  dragStart.y = e.clientY;
  dragStart.cx = b.cx;
  dragStart.cy = b.cy;
  dragStart.size = b.size;
}

function tePointerMove(e: PointerEvent): void {
  if (e.pointerId !== dragPointer) return;
  e.preventDefault();

  // Screen px to layout units: x is measured in from the action-side edge
  // (the right, unless mirrored; a stickSide button, from the other) and y up
  // from the bottom
  const scale = touchLayoutScale();
  const dx = (e.clientX - dragStart.x) / scale;
  const dy = (e.clientY - dragStart.y) / scale;
  const fromLeft = touchLayoutMirrored() !==
    (selCustom < 0 && tlStickSide(selId));
  let cx = dragStart.cx + (fromLeft ? dx : -dx);
  let cy = dragStart.cy - dy;

  // Keep the whole button on screen
  const half = dragStart.size / 2;
  const w = window.innerWidth / scale;
  const h = window.innerHeight / scale;
  cx = Math.min(Math.max(cx, half), Math.max(w - half, half));
  cy = Math.min(Math.max(cy, half), Math.max(h - half, half));

  if (selCustom >= 0) tlMoveCustom(selCustom, upright, cx, cy);
  else tlMoveButton(selId, upright, cx, cy);
  touchRelayout();
}

// Can the picked button move and resize (the bar's buttons only hide)
function teMovable(): boolean {
  return selCustom >= 0 || tlMovable(selId);
}

function teLabel(id: string): string {
  for (const d of TL_MOVABLE) if (d.id === id) return d.label;
  for (const b of gameButtons) if (b.id === id) return b.label;
  for (const d of TL_HIDE_ONLY) if (d.id === id) return d.label;
  return id;
}

// TOOLBAR

const CONTROL_CSS = `
	min-height: 36px;
	padding: 0 10px;
	border-radius: 8px;
	border: 1px solid rgba(255, 255, 255, 0.4);
	background: rgba(255, 255, 255, 0.12);
	color: #fff;
	font: 14px sans-serif;
`;

const TE_STYLE = `
@media (hover: hover) { #touch-layout-editor button:hover:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.12); } }
#touch-layout-editor button:active:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.25); }
`;

function teElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  css: string,
  parent: HTMLElement,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.style.cssText = css;
  parent.appendChild(el);
  return el;
}

function teButton(
  text: string,
  parent: HTMLElement,
  onClick: () => void,
): HTMLButtonElement {
  const el = teElement("button", CONTROL_CSS, parent);
  el.type = "button";
  el.textContent = text;
  el.addEventListener("click", onClick);
  return el;
}

// A text field: at least width, and more where its row has room
function teInput(
  parent: HTMLElement,
  maxLength: number,
  width: string,
): HTMLInputElement {
  const el = teElement(
    "input",
    CONTROL_CSS + `width: ${width}; flex-grow: 1;`,
    parent,
  );
  el.type = "text";
  el.maxLength = maxLength;
  el.autocomplete = "off";
  el.spellcheck = false;
  el.setAttribute("autocapitalize", "off");
  return el;
}

function teRow(parent: HTMLElement): HTMLElement {
  return teElement(
    "div",
    `
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
		justify-content: center;
	`,
    parent,
  );
}

function teBuild(): EditorElements {
  const layer = document.createElement("div");
  layer.id = "touch-layout-editor";
  // Above the touch controls (200), menu taps (199), sysbar (201) and the
  // rotate prompt (202)
  layer.style.cssText = `
		position: fixed;
		inset: 0;
		z-index: 210;
		display: none;
		background: rgba(0, 0, 0, 0.3);
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
	`;

  const toolbar = teElement(
    "div",
    `
		position: absolute;
		margin: 0 auto;
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px;
		border-radius: 10px;
		background: rgba(0, 0, 0, 0.8);
		color: #fff;
		font: 14px sans-serif;
		touch-action: manipulation;
		user-select: auto;
		-webkit-user-select: auto;
	`,
    layer,
  );

  const profiles = teRow(toolbar);
  const profileSelect = teElement(
    "select",
    CONTROL_CSS + "width: 7em;",
    profiles,
  );
  profileSelect.setAttribute("aria-label", "Layout");
  profileSelect.addEventListener("change", () => {
    tlSetActive(profileSelect.value);
    teDeselect();
  });
  const nameInput = teInput(profiles, TL_MAX_NAME, "6em");
  nameInput.setAttribute("aria-label", "Layout name");
  nameInput.addEventListener("change", () => {
    nameInput.value = tlRenameActive(nameInput.value);
    teRefresh();
  });
  teButton("New", profiles, () => {
    teDeselect();
    teHint(
      tlAddProfile() === null ?
        TL_MAX_PROFILES + " layouts at most" :
        "Copied the last layout",
    );
    teRefresh();
  });
  const deleteButton = teButton("Delete", profiles, () => {
    if (!teConfirm("delete")) return;
    tlDeleteActive();
    teDeselect();
    teHint(HINT);
  });
  const resetButton = teButton("Reset", profiles, () => {
    if (!teConfirm("reset")) return;
    tlResetButtons(upright);
    teDeselect();
    teHint(HINT);
  });
  const addButton = teButton("+ Button", profiles, () => {
    const i = tlAddCustom("", "");
    if (i < 0) {
      teHint(TL_MAX_CUSTOM + " buttons at most");
      return;
    }
    selCustom = i;
    selId = "touch-custom-" + (i + 1);
    touchRelayout();
    teRefresh();
    teHint("Type the command it runs, e.g. impulse 9 or +attack");
  });
  teButton("Done", profiles, teClose);

  const selRow = teRow(toolbar);
  const selName = teElement(
    "span",
    "font-weight: bold; min-width: 3em;",
    selRow,
  );
  const sizeLabel = teElement("label", "display: flex; gap: 4px;", selRow);
  sizeLabel.textContent = "Size";
  const sizeInput = teElement("input", "width: 8em;", sizeLabel);
  sizeInput.type = "range";
  sizeInput.min = String(TL_MIN_SIZE);
  sizeInput.max = String(TL_MAX_SIZE);
  sizeInput.step = "2";
  sizeInput.addEventListener("input", () => {
    const size = Number(sizeInput.value);
    if (selCustom >= 0) tlSizeCustom(selCustom, upright, size);
    else tlSizeButton(selId, upright, size);
    touchRelayout();
  });
  sizeInput.addEventListener("change", () => tlSave());
  const hideButton = teButton("Hide", selRow, () => {
    const hidden = !touchShownButton(selId, selCustom).hidden;
    if (selCustom >= 0) tlSetCustom(selCustom, { hidden });
    else tlHideButton(selId, hidden);
    touchRelayout();
    teRefresh();
  });

  const customRow = teRow(toolbar);
  const labelInput = teInput(customRow, TL_MAX_LABEL, "5em");
  labelInput.placeholder = "Label";
  labelInput.setAttribute("aria-label", "Button label");
  labelInput.addEventListener("input", () => {
    if (selCustom < 0) return;
    tlSetCustom(selCustom, { label: labelInput.value });
    touchRelayout();
  });
  const commandInput = teInput(customRow, TL_MAX_COMMAND, "8em");
  commandInput.placeholder = "Command";
  commandInput.setAttribute("aria-label", "Command");
  commandInput.addEventListener("input", () => {
    if (selCustom < 0) return;
    tlSetCustom(selCustom, { command: commandInput.value });
    touchRelayout();
  });
  teButton("Remove", customRow, () => {
    if (selCustom < 0) return;
    tlRemoveCustom(selCustom);
    teDeselect();
  });

  const status = teElement(
    "div",
    "text-align: center; opacity: 0.8; font-size: 13px;",
    toolbar,
  );
  status.setAttribute("role", "status");
  const wayLabel = teElement("b", "", status);
  const hintLine = teElement("span", "", status);

  // hover and pressed, which the inline styles can't say
  const style = teElement("style", "", layer);
  style.textContent = TE_STYLE;

  document.body.appendChild(layer);
  return {
    layer,
    toolbar,
    profileSelect,
    nameInput,
    deleteButton,
    resetButton,
    addButton,
    selRow,
    selName,
    sizeInput,
    hideButton,
    customRow,
    labelInput,
    commandInput,
    hintLine,
    wayLabel,
  };
}

// Delete and Reset need a second tap
function teConfirm(what: "delete" | "reset"): boolean {
  const now = performance.now();
  if (confirmWhat === what && now - confirmTime < CONFIRM_MS) {
    confirmWhat = "";
    return true;
  }
  confirmWhat = what;
  confirmTime = now;
  teHint(
    what === "delete" ?
      "Tap Delete again to delete this layout" :
      "Tap Reset again to put the built-in buttons back, this way up",
  );
  return false;
}

const HINT = "Drag a button to move it, or tap one to change it";

function teHint(text: string): void {
  if (ui !== null) ui.hintLine.textContent = text;
}

function teDeselect(): void {
  selId = "";
  selCustom = -1;
  touchRelayout();
  teRefresh();
}

/** Shows the toolbar for the current profile and picked button */
function teRefresh(): void {
  if (ui === null) return;
  const {
    profileSelect,
    nameInput,
    deleteButton,
    resetButton,
    addButton,
    selRow,
    selName,
    sizeInput,
    hideButton,
    customRow,
    labelInput,
    commandInput,
    wayLabel,
  } = ui;
  tePlaceToolbar();
  const s = tlStore();
  wayLabel.textContent = upright ? "Upright: " : "On its side: ";

  profileSelect.textContent = "";
  for (const p of s.profiles) {
    const o = document.createElement("option");
    o.value = p.name;
    o.textContent = p.name;
    profileSelect.appendChild(o);
  }
  profileSelect.value = s.active;
  if (document.activeElement !== nameInput) nameInput.value = s.active;
  deleteButton.disabled = s.profiles.length <= 1;
  addButton.disabled = tlActive().custom.length >= TL_MAX_CUSTOM;
  resetButton.disabled = false;

  // A custom button removed (or a profile switched) under the selection
  if (selCustom >= tlActive().custom.length) {
    selId = "";
    selCustom = -1;
  }

  if (selId === "") {
    selRow.style.display = "none";
    customRow.style.display = "none";
    return;
  }

  const b = touchShownButton(selId, selCustom);
  selRow.style.display = "flex";
  selName.textContent = selCustom >= 0 ?
    "Button " + (selCustom + 1) :
    teLabel(selId);
  sizeInput.disabled = !teMovable();
  if (teMovable()) sizeInput.value = String(Math.round(b.size));
  hideButton.textContent = b.hidden ? "Show" : "Hide";

  if (selCustom >= 0) {
    const c = tlActive().custom[selCustom];
    customRow.style.display = "flex";
    if (document.activeElement !== labelInput) labelInput.value = c.label;
    if (document.activeElement !== commandInput) commandInput.value = c.command;
  } else {
    customRow.style.display = "none";
  }
}
