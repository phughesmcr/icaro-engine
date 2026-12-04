- `architecture-plan.md`, step 7.10: part f is done: a game directory's loose
  `progs.dat` and `csprogs.dat` are searched after its own paks and before the
  directory below, so Copper runs its own progs and HUD. All of 7.10's parts are
  built. A CSQC program also finds the status bar's wad pics by their bare names
  (`ibar`, `face1`), as Ironwail's `Draw_PicFromWad2` allows. Left: Copper's
  loose `quake.rc` still loses to id1's pak copy.
- `csqc-design-2026-12.md`, status line: parts a to g of 7.10 are done.
- `README.md` (docs index), `csqc-design-2026-12.md`: loose files (f) are built.
- `fidelity-baseline-2026-12.md`, F2: Copper loads its own `progs.dat` and
  `csprogs.dat` (7.10 f). The tour's Copper rows ran id's QuakeC.
