# Base content

Icaro's own free content: enough to boot, show the menus and HUD and play in
two rooms without any Quake data. What it holds, how it is built and the
decisions behind it are in [base-content](../base-content.md).

## In the code

`base/` (generators in `base/gen/`, QuakeC in `base/qc/`, tests in
`base/tests/`) and the pak writers in `tools/formats/`.

## Features

| Feature | Status | Notes / PR |
| --- | --- | --- |
| Base pak: console, menus, HUD, sounds, QuakeC, two rooms | done | steps 1 to 10 |
| Engine pak, mounted under every game | done | #496 |
| The base as the launcher's first Play | done | #503; replaced step 11 |

## Projects

| Project | Status | Notes |
| --- | --- | --- |
| Hand-made art | later | generated for now |
| Steps, ledges and slopes in the rooms | later | |
| Move the 2D rendering benchmarks onto the base | later | undecided; it would change their numbers |

## Design notes

[base-content](../base-content.md);
[intro-design](../design/intro-design-2026-12.md), the engine pak.
