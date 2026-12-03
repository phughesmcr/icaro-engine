- `architecture-plan.md`, Phase 7, decided 2026-12-03: **7.9 Done.**
  `csqc-design-2026-12.md` cuts 7.10 into parts a to g (shared builtins, second
  VM, custom stats, 2D draws, the HUD, Copper, Arcane Dimensions), approved by
  the maintainer on 2026-12-03. It found that a mod's loose `progs.dat` is never
  loaded, so Copper runs id1's QuakeC; part f fixes that, after the custom stats
  and the HUD.
