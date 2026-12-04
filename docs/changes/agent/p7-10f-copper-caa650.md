- `architecture-plan.md`, step 7.10: part f is done: a game directory's loose
  `progs.dat` and `csprogs.dat` are searched after its own paks and before the
  directory below, so Copper runs its own progs and HUD. All of 7.10's parts are
  built. Left: Copper's HUD draws `ibar`, `scorebar`, `sb_shells` and `face1` by
  bare names it never precaches as wad pics, and they are not drawn (Ironwail's
  `DrawQC_CachePic` reads the same way; not compared by running it). Copper's
  loose `quake.rc` still loses to id1's pak copy.
- `csqc-design-2026-12.md`, status line: parts a to g of 7.10 are done.
- `README.md` (docs index), `csqc-design-2026-12.md`: loose files (f) are built.
- `fidelity-baseline-2026-12.md`, F2: Copper loads its own `progs.dat` and
  `csprogs.dat` (7.10 f). The tour's Copper rows ran id's QuakeC.
