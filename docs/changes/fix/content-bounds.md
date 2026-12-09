- `audit/fteqw-review-2026-12.md`, findings 5, 6, 8, 12 and 13: addressed. A
  BSP leaf whose marksurfaces run past the lump, a face's bad plane, texinfo,
  surfedge range, edge or vertex, and a node's bad plane are Host_Errors; an
  MDL with more frames than `MAXALIASFRAMES` is refused before its frames are
  allocated; both progs loaders check the header (lumps in the file, and at
  least the 92 system globals); and a WAV under 1000 Hz, a miptex side over
  8192, a targa too short for its size and an MD5 count its text can't hold
  are refused before their buffers are sized.
