- `architecture-plan.md`, step 7.10: part g is done: the CSQC HUD reads TGA and
  PNG pics, `autocvar_` globals follow their cvars in both QuakeC VMs, and the
  server's progs gets client commands through `SV_ParseClientCommand` (all but
  `spawn`, `prespawn` and `begin`). String stats stay refused, as in the
  references: AD's HUD never reads them. Part f remains. Left from part g:
  `agent.ts` writes a cvar's string directly, so an `autocvar_` global doesn't
  follow that change. Open, for the maintainer: AD's ping arrives before `spawn`
  clears the player, so AD refuses its custom-HUD impulse (178).
- `csqc-design-2026-12.md`, status line: parts a to e and g of 7.10 are done.
- `README.md` (docs index), `csqc-design-2026-12.md`: parts a to e and g are
  built; loose files (f) are not.
- `fidelity-baseline-2026-12.md`, F2: Arcane Dimensions' extras are built (7.10
  g); Copper still waits for part f.
