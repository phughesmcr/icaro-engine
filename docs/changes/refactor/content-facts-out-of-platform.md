- `docs/architecture-plan.md`, Status: step 10.10 is done: Quake's product facts
  moved from `src/platform/browser/` to `src/games/quake/products.ts` (installed
  by `src/app/main.ts` through `src/platform/products_port.ts`), and the layer
  name check now covers `src/platform/`.
- `docs/architecture-plan.md`, Phase 10, 10.10: Quake's product facts (mission
  packs, game-specific bases, pak recognition rules, play options, launcher
  titles and LibreQuake's licence notice) moved to frozen data in
  `src/games/quake/products.ts`, passed in via `src/platform/products_port.ts`;
  `src/app/main.ts` statically reaches only `products.ts` in `src/games/`, and
  `NAME_CHECKED` in `tools/layer_graph.js` covers `platform/`, `browser/`,
  `deno/` and `desktop/`.
