// Not in C. The touch layout's shared state: the version counter
// touch_layout.js bumps on every change and touch.js compares against the
// version it last laid out. A plain-data object touch_layout.js owns, which
// imports nothing, so touch.js and the tests can read it with no accessor.

export interface tl_state_t {
  /** bumped on every layout change, so touch.js lays the buttons out again */
  tl_version: number;
}

/** The touch layout state. */
export const tl_state: tl_state_t = {
  tl_version: 0,
};
