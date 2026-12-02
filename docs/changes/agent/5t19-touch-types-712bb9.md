- `architecture-plan.md`, Phase 5 handover: 5T19 is done. `touch.ts` and
  `touch_editor.ts` have no `@ts-nocheck` (337 and 80 errors fixed), and the
  vendored nipplejs has a `nipplejs.d.ts` beside its user. The DOM elements that
  exist only after `Touch_Init` are typed as present (`NO_EL`, a `null!` alias),
  so every runtime null check stays. `input_port.ts` gained `FootprintRect` and
  a typed `sbarGetFootprint` on top of 5T20's `Input*Like` slices.
