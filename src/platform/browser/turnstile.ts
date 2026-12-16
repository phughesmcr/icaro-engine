/// <reference lib="dom" />
// Origin: Icaro
// Cloudflare Turnstile widget for lobby room requests.
//
// A lobby that checks hosting and joining answers a request without a token with
// LOBBY_VERIFY { sitekey, action } (apps/lobby/turnstile.ts). rtc_lobby.ts
// then calls turnstileGetToken, which shows the widget over the game,
// resolves to a single-use token, and removes the widget again, so every
// request gets a fresh one. Nothing here touches the DOM until it is called.

import { type InputDriver } from "../ports/input_port.ts";

const TURNSTILE_SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

// Above the touch controls (touch.ts, z-index up to 202)
const TURNSTILE_Z_INDEX = 300;

/** The options api.js's turnstile.render takes, as used here */
interface TurnstileRenderOptions {
  sitekey: string;
  action: string;
  theme: "dark";
  callback: (token: string) => void;
  "error-callback": () => void;
  "expired-callback": () => void;
  "timeout-callback": () => void;
}

/** The part of api.js's window.turnstile used here */
interface TurnstileApi {
  /** the widget's id, or undefined if it didn't render */
  render(
    container: HTMLElement,
    options: TurnstileRenderOptions,
  ): string | undefined;
  remove(widgetId: string | undefined): void;
}

declare global {
  interface Window {
    /** set by Cloudflare's api.js once it loads */
    turnstile?: TurnstileApi;
  }
}

/** One request's widget on screen */
interface TurnstileRequest {
  overlay: HTMLDialogElement;
  box: HTMLDivElement;
  widgetId: string | null | undefined;
  /** a null error resolves the request with token */
  finish: (error: Error | null, token?: string) => void;
}

let turnstileScript: Promise<TurnstileApi> | null = null; // Promise of window.turnstile, once loading starts
let turnstileActive: TurnstileRequest | null = null; // The widget on screen

/** Load Cloudflare's api.js once, for explicit rendering. */
function _turnstileLoadScript(): Promise<TurnstileApi> {
  if (turnstileScript !== null) return turnstileScript;

  turnstileScript = new Promise<TurnstileApi>((resolve, reject) => {
    if (window.turnstile != null) {
      resolve(window.turnstile);
      return;
    }

    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      if (window.turnstile != null) resolve(window.turnstile);
      else reject(new Error("Verification widget failed to load"));
    };
    script.onerror = () =>
      reject(new Error("Verification widget failed to load"));
    document.head.appendChild(script);
  });

  // Let a later request try again after a failed load
  turnstileScript.catch(() => {
    turnstileScript = null;
  });

  return turnstileScript;
}

const TURNSTILE_STYLE = `
@media (hover: hover) { #turnstile-dialog button:hover:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.12); } }
#turnstile-dialog button:active:not(:disabled) {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.25); }
`;

/**
 * The overlay is a modal <dialog> where the browser has showModal, and a
 * dialog by role elsewhere (older headset and TV browsers).
 */
function _turnstileBuildOverlay(
  onCancel: () => void,
): { overlay: HTMLDialogElement; box: HTMLDivElement } {
  if (document.getElementById("turnstile-style") === null) {
    const style = document.createElement("style");
    style.id = "turnstile-style";
    style.textContent = TURNSTILE_STYLE;
    document.head.appendChild(style);
  }

  const overlay = document.createElement("dialog");
  // not "turnstile": window.turnstile would then name this element
  overlay.id = "turnstile-dialog";
  overlay.tabIndex = -1;
  overlay.setAttribute("aria-labelledby", "turnstile-label");
  if (typeof overlay.showModal !== "function") {
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
  }
  // the margin, border, padding and size undo the browser's dialog style
  overlay.style.cssText = "position: fixed; inset: 0; z-index: " +
    TURNSTILE_Z_INDEX + ";" +
    " display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px;" +
    " background: rgba( 0, 0, 0, 0.7 ); color: #ddd; font: 16px sans-serif; text-align: center;" +
    " margin: 0; border: 0; padding: 0; width: 100%; height: 100%; max-width: 100%; max-height: 100%;";

  // keys stay out of the game's handlers on document; keyup passes, so a key
  // held as the dialog opened is still released
  overlay.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    }
  });
  // closed by the browser (Android's back gesture)
  overlay.addEventListener("cancel", (e) => {
    e.preventDefault();
    onCancel();
  });
  overlay.addEventListener("close", onCancel);

  const label = document.createElement("div");
  label.id = "turnstile-label";
  label.textContent = "Checking you are human before starting a room";
  overlay.appendChild(label);

  const box = document.createElement("div");
  box.style.minHeight = "65px";
  overlay.appendChild(box);

  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  cancel.style.cssText =
    "padding: 8px 20px; font: inherit; color: #ddd; background: #333; border: 1px solid #777; border-radius: 4px;";
  cancel.addEventListener("click", onCancel);
  overlay.appendChild(cancel);

  return { overlay, box };
}

/**
 * Show the widget for sitekey and action. Resolves to its token; rejects if
 * the widget fails, expires or times out, or turnstileCancel is called.
 */
export function turnstileGetToken(
  sitekey: string,
  action: string,
): Promise<string> {
  turnstileCancel();

  return new Promise<string>((resolve, reject) => {
    const built = _turnstileBuildOverlay(() =>
      state.finish(new Error("Verification cancelled"))
    );
    const opener = document.activeElement;
    const state: TurnstileRequest = {
      overlay: built.overlay,
      box: built.box,
      widgetId: null,
      finish: (error, token) => {
        if (turnstileActive !== state) return;
        turnstileActive = null;

        if (state.widgetId !== null && window.turnstile != null) {
          try {
            window.turnstile.remove(state.widgetId);
          } catch { /* already gone */ }
        }

        if (typeof state.overlay.close === "function") state.overlay.close();
        state.overlay.remove();
        if (opener instanceof HTMLElement && opener.isConnected) {
          opener.focus();
        }
        if (error !== null) reject(error);
        // A null error comes only from the widget's callback, with its token
        else resolve(token!);
      },
    };
    turnstileActive = state;

    // The widget needs the mouse
    if (
      document.pointerLockElement != null &&
      typeof document.exitPointerLock === "function"
    ) {
      document.exitPointerLock();
    }

    document.body.appendChild(state.overlay);
    if (typeof state.overlay.showModal === "function") {
      state.overlay.showModal();
    }
    // the dialog, not Cancel: a repeating Enter from the menu would cancel
    state.overlay.focus();

    _turnstileLoadScript().then((turnstile) => {
      if (turnstileActive !== state) return;
      let widgetId: string | undefined;
      try {
        widgetId = turnstile.render(state.box, {
          sitekey,
          action,
          theme: "dark",
          callback: (token) => state.finish(null, token),
          "error-callback": () =>
            state.finish(new Error("Verification failed. Try again.")),
          "expired-callback": () =>
            state.finish(new Error("Verification expired. Try again.")),
          "timeout-callback": () =>
            state.finish(new Error("Verification timed out. Try again.")),
        });
      } catch (error) {
        // A sitekey the API rejects throws here
        state.finish(
          error instanceof Error ?
            error :
            new Error("Verification failed. Try again."),
        );
        return;
      }

      if (turnstileActive === state) {
        state.widgetId = widgetId;
      } else if (widgetId != null) {
        // A callback already finished the request during render
        try {
          turnstile.remove(widgetId);
        } catch { /* already gone */ }
      }
    }, (error) => state.finish(error));
  });
}

/** Remove the widget, if one is on screen, and reject its request. */
export function turnstileCancel(): void {
  if (turnstileActive !== null) {
    turnstileActive.finish(new Error("Verification cancelled"));
  }
}

export const turnstileDriver: Pick<InputDriver, "turnstileCancel"> = {
  turnstileCancel,
};
