- `port-review.md`, PRs #34 to #114, **Taken from QuakeSpasm and Ironwail**:
  every sky surface is now drawn, as QuakeSpasm's `Sky_ProcessTextureChains` and
  `Sky_ProcessEntities`: all of a map's sky textures (not only the last one) and
  brush entities' sky faces. All sample one cloud layer pair, the last sky
  texture loaded; Ironwail's pair per texture is not ported.
