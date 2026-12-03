- `architecture-plan.md`, step 6.6b: a map with more than 256 lightmap blocks
  (Arcane Dimensions' `ad_tears` has 297) drew black on WebGPU, because the
  blocks were one texture array past the default `maxTextureArrayLayers`. The
  blocks are now split into arrays of at most 256 layers, and merged batches are
  one per (texture array, lightmap array, lit, underwater, fence, map region).
