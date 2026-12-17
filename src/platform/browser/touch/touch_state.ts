/// <reference lib="dom" />
// Origin: Icaro
// Flags and view input the touch modules share. Imports nothing, so any of them
// can read it without an import cycle.

/** What more than one touch module writes */
export const touchState: {
  initialized: boolean;
  enabled: boolean;
  /** touch_editor.ts is open: show every button, take no input */
  editing: boolean;
  /** The finger on the look area, or null */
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
