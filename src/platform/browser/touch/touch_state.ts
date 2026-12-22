/// <reference lib="dom" />
// Origin: Icaro
// Flags and view input the touch modules share. Imports nothing, so any of them
// can read it without an import cycle.

/** What a pointer can hold, from its pointerdown (touch_router.ts) */
export interface TouchControl {
  down(e: PointerEvent): void;
  move(e: PointerEvent): void;
  /** e: the pointerup; null when the pointer was cancelled or lost */
  up(id: number, e: PointerEvent | null): void;
  /** Client QuakeC is never offered the finger (touch_program.ts) */
  system?: boolean;
}

/** What more than one touch module writes */
export const touchState: {
  initialized: boolean;
  enabled: boolean;
  /** touch_editor.ts is open: show every button, take no input */
  editing: boolean;
  /** The pointer on the look area, or null */
  lookTouch: number | null;
  /** View change since the last read, in degrees: + turns left */
  lookYaw: number;
  /** As lookYaw: + looks down */
  lookPitch: number;
} = {
  initialized: false,
  enabled: false,
  editing: false,
  lookTouch: null,
  lookYaw: 0,
  lookPitch: 0,
};
