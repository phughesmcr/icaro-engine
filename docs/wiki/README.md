# Engine wiki

One page for each area of the engine: what it does, what it has against the
reference engines, what is open and what is planned.

## Pages

| Quake areas | Icaro areas |
| --- | --- |
| [console](console.md) | [netplay](netplay.md) |
| [client](client.md) | [web](web.md) |
| [server](server.md) | [mobile](mobile.md) |
| [quakec](quakec.md) | |
| [net](net.md) | [agent](agent.md) |
| [renderer](renderer.md) | [games](games.md) |
| [sound](sound.md) | [base-content](base-content.md) |
| [model](model.md) | [perf](perf.md) |
| [platform](platform.md) | [codebase](codebase.md) |
| [cvars](cvars.md) | [trenchbroom](trenchbroom.md) |

The Electron app is on the branch `archive/desktop-electron`.

## Reading a page

- **From** names the engines that have a feature: **id** (WinQuake, GLQuake,
  QuakeWorld), **QS** (QuakeSpasm), **IW** (Ironwail), **QSS**
  (Quakespasm-Spiked), **FTE** (FTEQW), or **Icaro**. It isn't a claim that
  the engines it leaves out lack the feature. `deno task ref <name>` looks a
  name up in the pinned id, QuakeSpasm and Ironwail sources.
- **Status** is one of: **done**, **partial**, **missing** (a known gap, not
  scheduled), **in progress**, **later** (wanted), or **not planned**.
  Deliberate differences from a reference go under **Decisions**, not in the
  feature table.
- A claim marked **(unchecked)** comes from an audit and hasn't been checked
  against `src/`.
- Rows are gaps and notable ports, not every vanilla feature. Which file ports
  which C is in each file's Origin line and `@see` tags
  (`deno task layers --origins`).
- Short IDs (N6, D4) are finding and decision numbers from
  fidelity-2026-12 ([deleted](../README.md#deleted-documents)).

## Keeping it current

A PR that changes what a page says edits that page: the row's status and PR
number, or an open issue removed once fixed. Say each thing in one place, and
link to the design note or reference doc that explains how it works.

## Page layout

What the area does; **In the code**; **References**; **Features**; **Open
issues**; **Projects**; **Decisions**; **Design notes**. Leave out a section
with nothing in it.
