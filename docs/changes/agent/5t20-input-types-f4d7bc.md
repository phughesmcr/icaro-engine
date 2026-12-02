- `architecture-plan.md`, Phase 5 handover: 5T20 is done. `in_web`,
  `touch_layout`, `wake_lock`, `gl_contextloss`, `pwa_launch` and `sys_browser`
  have no `@ts-nocheck` (341 error sites fixed). `input_port` types
  `InputPort.cl`, `cls`, `sv` and `svs` as port-declared slices
  (`InputClientLike`, `InputClientStaticLike`, `InputServerLike`,
  `InputServerStaticLike`; `touch` reads all of them), and `InputDriver.move` is
  a method signature. `touch_layout` exports `TLProfile`, `TLStore`,
  `TLButtonState`, `TLCustomButton`, `TLHudEdge` and the other layout types;
  `wake_lock` exports `WakeLockNavigatorLike` and `WakeLockDocumentLike`.
  `in_web` gained `/// <reference lib="dom" />`, as did `sys_browser`.
