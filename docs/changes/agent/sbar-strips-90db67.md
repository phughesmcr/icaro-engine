- `architecture-plan.md`, Phase 7, 7.1: replace "Left: ..." with: The strips
  beside a status bar narrower than the screen are tiled when the bar is opaque
  (`scr_sbaralpha` 1), as QuakeSpasm and Ironwail's `Sbar_Draw` draws them;
  below 1 the view shows there. Checked on WebGPU and WebGL2.
- `architecture-plan.md`, "Follow-ups found in Wave A": remove the black strips
  beside the status bar.
