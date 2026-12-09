---
name: quake-c-reference
description: Fetch the C source of Quake's reference engines (id Software's Quake, QuakeSpasm, Ironwail, Quakespasm-Spiked) and compare a ported function in src/ against it. Use when fixing a fidelity bug, porting a feature from QuakeSpasm or Ironwail (protocols 666/999, BSP2, .lit, fog, skyboxes, alpha, raised limits, QC extensions, the 2021 rerelease), deciding whether code is dead or unported, checking a cvar/command name, or reviewing a change to ported engine code.
---

# Compare against the reference C

Each layer has its own reference (AGENTS.md, Compatibility and fidelity). Pick
the one for the code you touch; Icaro's own features have none.

| Layer                                                                                   | Reference                                    | Local copy           |
| --------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------- |
| Vanilla Quake: id1, GLQuake, the NetQuake server, QW prediction                         | [id-Software/Quake][id]                      | `/tmp/idquake`       |
| Community standard: protocols 666/999, BSP2, `.lit`, fog, skyboxes, alpha, raised limits | [QuakeSpasm][qs], then [Ironwail][iw]        | `/tmp/quakespasm`    |
| 2021 rerelease (KEX): its paks, BSP29 remasters, MD5 models, `$key` strings, effects     | [Ironwail][iw]                               | `/tmp/ironwail`      |
| QC extensions and features neither of those has                                          | [Quakespasm-Spiked][qss] (branch `qsrebase`) | `/tmp/quakespasm-spiked` |

[id]: https://github.com/id-Software/Quake
[qs]: https://github.com/sezero/quakespasm
[iw]: https://github.com/andrei-drexler/ironwail
[qss]: https://github.com/Shpoike/Quakespasm

Further fallbacks are FTEQW and DarkPlaces. `docs/archive/port-review.md` was written
against id's commit `bf4ac42`.

- id's `WinQuake/` holds WinQuake (software) and GLQuake (`gl_*.c`). It is the
  reference for the vanilla parts of `src/`, including the server (`sv_*.c`,
  `pr_*.c`, `world.c`, `host*.c`). `QW/` holds QuakeWorld: the reference only
  for client prediction (`QW/client/pmove.c`, `pmovetst.c`, `cl_pred.c`) and
  delta packet entities.
- QuakeSpasm, Ironwail and Quakespasm-Spiked keep their engine in `Quake/`.
  Ironwail's renderer is GPU-driven (compute culling, bindless textures), so
  port its behaviour, not its GL structure.

## Get it

Use these fixed paths so every session shares one clone. Reuse a copy if it is
there; otherwise clone it:

```bash
[ -d /tmp/idquake/WinQuake ] || git clone -q --depth 1 https://github.com/id-Software/Quake.git /tmp/idquake
```

```bash
[ -d /tmp/quakespasm/Quake ] || git clone -q --depth 1 https://github.com/sezero/quakespasm.git /tmp/quakespasm
```

```bash
[ -d /tmp/ironwail/Quake ] || git clone -q --depth 1 https://github.com/andrei-drexler/ironwail.git /tmp/ironwail
```

```bash
[ -d /tmp/quakespasm-spiked/Quake ] || git clone -q --depth 1 -b qsrebase https://github.com/Shpoike/Quakespasm.git /tmp/quakespasm-spiked
```

QuakeSpasm, Ironwail and Quakespasm-Spiked move; id's doesn't. Before relying
on an existing copy of one of the three, `git -C <path> pull -q --ff-only`, and
cite its commit (`git -C <path> log -1 --format=%h`) in your notes or PR body.
If `/tmp` isn't writable (a sandbox), use the same names under `$TMPDIR`. If
you can't fetch a reference, say that your comparison is from memory and
mark those claims unverified.

## Compare

1. Find the TS function and its C counterpart. The TS declaration cites its C
   function with `@see` (`rg -n "@see .*\bSV_Physics_Toss\b" src`); code not
   yet renamed still uses the C name. The TS file's header names its C source:
   `rg -n "^\w.*\bSV_Physics_Toss\b" /tmp/idquake/WinQuake`, or
   `rg -n "^\w.*\bFog_ParseWorldspawn\b" /tmp/ironwail/Quake`. For a feature
   both QuakeSpasm and Ironwail have, read both and note where they differ.
2. Read both in full, including the C macros and globals the function uses
   (`quakedef.h`, `progs.h`, `server.h`, `glquake.h`).
3. Look for behavioural differences, not style differences. Common sources:
   - integer vs float arithmetic (C `int` truncation, `(int)` casts, `& 0xff`)
   - `qboolean`/pointer truthiness ported as falsy checks
   - a C global shared across files that became separate module copies in TS
   - code paths and cvars that were never ported
   - little-endian `short`/`long` reads in `MSG_*`
4. Decide:
   - **The port diverges from its layer's reference by mistake**: restore
     that behaviour, and add a test that fails without the fix.
   - **The C oddity is intentional or harmless**: keep it, with a comment
     citing the C (and `// deno-lint-ignore <rule>` if lint flags it).
   - **The divergence is deliberate** (web platform, Three.js, WebTransport):
     keep it, and comment why it differs.

Cite the C file and function in your notes or PR body (e.g.
`WinQuake/sv_phys.c SV_Physics_Toss`, or `Quake/gl_fog.c Fog_ParseWorldspawn`
with Ironwail's commit). A file ported from QuakeSpasm or Ironwail cites its
reference in its header (AGENTS.md, Code style & engine gotchas);
`THIRD_PARTY.md` credits the engines ported from, so add a line there if you
port from a new one.
