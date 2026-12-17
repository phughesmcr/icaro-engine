// Origin: Icaro
// Types for the parts of nipplejs 1.0.4 (vendor/nipplejs-1.0.4/index.mjs)
// that touch.ts calls. The vendored module ships no declarations (the npm
// package's own are in a separate file this repo doesn't vendor).

/** Options for nipplejs.create (the ones touch.ts sets) */
interface JoystickManagerOptions {
  zone: HTMLElement;
  mode?: "dynamic" | "semi" | "static";
  size?: number;
  /** Any CSS background, for both parts or each */
  color?: string | { front: string; back: string };
  fadeTime?: number;
  multitouch?: boolean;
}

/** The knob's state in a "move" event */
interface JoystickOutputData {
  /** Knob offset as a fraction of the radius, y up */
  vector: { x: number; y: number };
  force: number;
  distance: number;
}

/** What a joystick event handler receives */
interface JoystickEventData {
  type: string;
  target: unknown;
  data?: JoystickOutputData;
}

type JoystickHandler = (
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
