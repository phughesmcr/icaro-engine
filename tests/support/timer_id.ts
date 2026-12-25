// A timer handle for the fake clocks of tests that take setTimeout's place.

/** A handle no other timer has, whose own timer never fires */
export function timerId(): ReturnType<typeof setTimeout> {
  const id = setTimeout(() => {}, 0);
  clearTimeout(id);
  return id;
}
