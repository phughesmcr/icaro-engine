- `architecture-plan.md`, step 7.10, part b (the second QuakeC VM): the global
  `qcvm` names the active VM (`set_qcvm`, `PR_SwitchQCVM`, `PR_ClearProgs`), and
  the call stack, temp and zoned strings, `G_VECTOR` views, name indexes,
  `tokenize`'s tokens and the client's edict table are per VM.
  `PR_LoadClientProgs` loads a second progs without being fatal on a bad file.
  Nothing loads one yet (part e).
