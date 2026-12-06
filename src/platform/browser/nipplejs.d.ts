// Origin: Icaro
// Types for the parts of nipplejs 1.0.4 (web/static/vendor/nipplejs-1.0.4/index.mjs)
// that touch.ts calls. The vendored module ships no declarations (the npm
// package's own are in a separate file this repo doesn't vendor).

/** Options for nipplejs.create (the ones touch.ts sets) */
export interface JoystickManagerOptions {
  zone: HTMLElement;
  mode?: "dynamic" | "semi" | "static";
  size?: number;
  color?: string;
  fadeTime?: number;
  multitouch?: boolean;
  restOpacity?: number;
}

/** The knob's state in a "move" event */
export interface JoystickOutputData {
  /** Knob offset as a fraction of the radius, y up */
  vector: { x: number; y: number };
  force: number;
  distance: number;
}

/** What a joystick event handler receives */
export interface JoystickEventData {
  type: string;
  target: unknown;
  data?: JoystickOutputData;
}

export type JoystickHandler = (
  evt: JoystickEventData,
  data?: JoystickOutputData,
) => void;

export interface JoystickManager {
  on(type: string, handler: JoystickHandler): void;
  destroy(): void;
}

export interface NippleJS {
  create(options: JoystickManagerOptions): JoystickManager;
}

declare const nipplejs: NippleJS;
export default nipplejs;
