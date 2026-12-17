/// <reference lib="dom" />
// Origin: Icaro
// The "Rotate your device" card

import { touchState } from "./touch_state.ts";
import {
  keepPressFromGame,
  makeDiv,
  NO_EL,
  SYS_BUTTON_CSS,
} from "./touch_dom.ts";

// "Rotate your device" prompt (portrait, in game). Dismissed for the session.
let portraitPrompt: HTMLElement = NO_EL;
let portraitDismissed = false;

/**
 * A full-screen "Rotate your device" card for portrait. The view keeps the
 * vertical FOV of the 4:3 default (fov 90 at 4:3 is about 74 degrees
 * vertically), so a portrait screen shows only about 38 degrees across. Tap to
 * dismiss; it stays dismissed for the session, since foldables and tablets
 * near square may never leave "portrait" by the innerHeight > innerWidth test.
 */
export function touchCreatePortraitPrompt(container: HTMLElement): void {
  portraitPrompt = makeDiv(
    "touch-portrait",
    `
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		display: none;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		box-sizing: border-box;
		padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
		background: rgba(0, 0, 0, 0.8);
		color: rgba(255, 255, 255, 0.9);
		font-family: sans-serif;
		text-align: center;
		z-index: 202;
		pointer-events: auto;
		touch-action: manipulation;
		user-select: none;
		-webkit-user-select: none;
		cursor: pointer;
	`,
  );

  const icon = makeDiv(null, "font-size: 56px; line-height: 1.2;");
  icon.textContent = "\u21BB";
  const title = makeDiv(
    null,
    "font-size: 22px; font-weight: bold; margin: 8px 16px;",
  );
  title.textContent = "Rotate your device";
  const hint = makeDiv(null, "font-size: 14px; opacity: 0.7; margin: 0 16px;");
  hint.textContent = "Landscape gives a wider view. Tap to continue.";
  portraitPrompt.appendChild(icon);
  portraitPrompt.appendChild(title);
  portraitPrompt.appendChild(hint);
  // its click reaches the card's listener; this is for keys and screen readers
  const proceed = document.createElement("button");
  proceed.type = "button";
  proceed.textContent = "Continue";
  proceed.style.cssText = SYS_BUTTON_CSS + "margin-top: 16px;";
  portraitPrompt.appendChild(proceed);

  keepPressFromGame(portraitPrompt);
  portraitPrompt.addEventListener("click", () => {
    portraitDismissed = true;
    touchUpdatePortraitPrompt();
  });

  container.appendChild(portraitPrompt);
}

/**
 * Show the prompt while the game controls are up (touch mode, in game),
 * the window is portrait and it has not been dismissed. Menus, the console
 * and landscape hide it. Called on enable, disable, resize and rotation.
 */
export function touchUpdatePortraitPrompt() {
  if (portraitPrompt === null) return;

  const portrait = typeof window !== "undefined" &&
    window.innerHeight > window.innerWidth;
  portraitPrompt.style.display =
    (touchState.enabled === true && portrait === true &&
        portraitDismissed === false) ?
      "flex" :
      "none";
}
