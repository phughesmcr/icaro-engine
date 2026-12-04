- `docs/archive/architecture-phases-2026-12.md`, "Input and touch": `input_port`
  also types `worldmodel`, `cvarFindVar` and `InputDriver.move` with core's own
  types (type-only imports), and `move` is a function property. The weapon-wheel
  tables are `touch.ts` constants and the sound levels are `audio_port` hooks.
