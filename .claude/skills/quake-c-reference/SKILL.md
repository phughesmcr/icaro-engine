---
name: quake-c-reference
description: Fetch the C source of FTEQW, Icaro's reference engine, and of the engines its code was ported from (id Software's Quake, QuakeSpasm, Ironwail, Quakespasm-Spiked), and compare a function in src/ against it. Use when fixing a fidelity bug, porting a feature (FTE extensions, protocols 666/999, BSP2, .lit, fog, skyboxes, alpha, raised limits, QC extensions, the 2021 rerelease), deciding whether code is dead or unported, checking a cvar/command name, checking QuakeC against FTEQCC, or reviewing a change to ported engine code.
---

# Compare against the reference C

FTEQW is the reference for behaviour, and FTEQCC for QuakeC (AGENTS.md, Fidelity;
[what that means](../../../docs/wiki/README.md#the-reference-and-010)). Read FTEQW
first. Read the others for id's original behaviour, and for the source of code that
was ported from them. Icaro's own features have no reference.

| Read                          | For                                                                                                       | Local copy               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------ |
| [FTEQW][fte], first           | what Icaro should do; QuakeC and its extensions (FTEQCC is in `engine/qclib/`)                            | `/tmp/fteqw`             |
| [id-Software/Quake][id]       | id's original behaviour: id1, GLQuake, the NetQuake server, QW prediction                                 | `/tmp/idquake`           |
| [QuakeSpasm][qs]              | code ported from it: protocols 666/999, BSP2, `.lit`, fog, skyboxes, alpha, raised limits                 | `/tmp/quakespasm`        |
| [Ironwail][iw]                | code ported from it: the same, and the 2021 rerelease's paks, MD5 models, `$key` strings and effects      | `/tmp/ironwail`          |
| [Quakespasm-Spiked][qss] (branch `qsrebase`) | code ported from it: QC extensions, client QuakeC, demos with FTE extensions             | `/tmp/quakespasm-spiked` |

[fte]: https://github.com/fte-team/fteqw
[id]: https://github.com/id-Software/Quake
[qs]: https://github.com/sezero/quakespasm
[iw]: https://github.com/andrei-drexler/ironwail
[qss]: https://github.com/Shpoike/Quakespasm

DarkPlaces is a further fallback.

- FTEQW's engine is in `engine/`: `server/` (physics in `sv_phys.c`, builtins in
  `pr_cmds.c`), `client/` (client QuakeC in `pr_csqc.c`), `common/` (`pmove.c`,
  `pr_bgcmd.c` with the list of extensions, `fs.c`), `gl/` and `qclib/`.
  `specs/` documents its extensions. It plays both QuakeWorld and NetQuake
  content, so check which branch NetQuake progs take (`progstype == PROG_NQ`), and
  a cvar's default.
- id's `WinQuake/` holds WinQuake (software) and GLQuake (`gl_*.c`). The
  vanilla parts of `src/` come from it, including the server (`sv_*.c`,
  `pr_*.c`, `world.c`, `host*.c`). `QW/` holds QuakeWorld: the source only
  of client prediction (`QW/client/pmove.c`, `pmovetst.c`, `cl_pred.c`) and
  delta packet entities.
- QuakeSpasm, Ironwail and Quakespasm-Spiked keep their engine in `Quake/`.
  Ironwail's renderer is GPU-driven (compute culling, bindless textures), so
  port its behaviour, not its GL structure.

## Get it

Use these fixed paths so every session shares one clone. Reuse a copy if it is
there; otherwise clone it:

```bash
[ -d /tmp/fteqw/engine ] || git clone -q --depth 1 https://github.com/fte-team/fteqw.git /tmp/fteqw
```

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

All of them move except id's. Before relying on an existing copy of one that
moves, `git -C <path> pull -q --ff-only`, and cite its commit
(`git -C <path> log -1 --format=%h`) in your notes or PR body. If `/tmp` isn't writable (a sandbox), use the same names under `$TMPDIR`. If
you can't fetch a reference, say that your comparison is from memory and
mark those claims unverified.

## Compare

1. Find the TS function and its C counterpart. The TS declaration cites its C
   function with `@see` (`rg -n "@see .*\bSV_Physics_Toss\b" src`); code not
   yet renamed still uses the C name. The TS file's header names its C source:
   `rg -n "^\w.*\bSV_Physics_Toss\b" /tmp/idquake/WinQuake`, or
   `rg -n "^\w.*\bFog_ParseWorldspawn\b" /tmp/ironwail/Quake`. Then find what
   FTEQW does: `rg -n "^\w.*\bWPhys_Physics_Toss\b" /tmp/fteqw/engine`. It has
   renamed many of id's functions (`SV_Physics_*` is `WPhys_Physics_*`), so if a
   name finds nothing, search for the cvar, builtin or message instead. Note
   where FTEQW and the C the code was ported from differ.
2. Read both in full, including the C macros and globals the function uses
   (`quakedef.h`, `progs.h`, `server.h`, `glquake.h`).
3. Look for behavioural differences, not style differences. Common sources:
   - integer vs float arithmetic (C `int` truncation, `(int)` casts, `& 0xff`)
   - `qboolean`/pointer truthiness ported as falsy checks
   - a C global shared across files that became separate module copies in TS
   - code paths and cvars that were never ported
   - little-endian `short`/`long` reads in `MSG_*`
4. Decide:
   - **Icaro diverges from FTEQW by mistake**: match FTEQW, and add a test that
     fails without the fix.
   - **FTEQW differs from the engine the code was ported from**: FTEQW wins, unless
     following it would be a regression or a wiki page's Decisions chose otherwise.
     Ask before undoing such a decision.
   - **The C oddity is intentional or harmless**: keep it, with a comment
     citing the C (and `// deno-lint-ignore <rule>` if lint flags it).
   - **The divergence is deliberate** (web platform, Three.js, WebTransport):
     keep it, and comment why it differs.

Cite the C file and function in your notes or PR body (e.g.
`WinQuake/sv_phys.c SV_Physics_Toss`, or `Quake/gl_fog.c Fog_ParseWorldspawn`
with Ironwail's commit). A ported file cites the engine it came from in its
header's Origin line; `THIRD_PARTY.md` credits the engines ported from, so add a
line there if you port from a new one.
