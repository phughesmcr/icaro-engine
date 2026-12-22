// Origin: Ironwail Quake/default_cfg.h; QuakeSpasm Misc/qs_pak/default.cfg
//
// The 2021 re-release's id1/pak0.pak has no default.cfg, though its quake.rc
// runs "exec default.cfg". Ironwail embeds QuakeSpasm's default.cfg and
// Cmd_Exec_f runs it when the file is missing; so does cmd.ts.
//
// Deviations: lines this port can't run are left out, since each would print
// an error at every start:
//   "scr_autoscale" (no such cvar here).
// "bind F11 zoom_in" is left out: F11 is the browser's fullscreen key. The
// zoom_in and zoom_out aliases stay, for a bind of the player's own; the web
// defaults (host.ts) bind z to +zoom.
// "contrast 1.2" is left out too: Icaro's default look is the unadjusted
// picture, and contrast above 1 brightens every pixel of it (gamma and
// contrast reach the HUD, menus and console as well as the view; draw2d_pass.ts).
// "gamma 0.95" is "gamma 1", id's default: the pass does nothing at 1.

/** @see Ironwail Quake/default_cfg.h default_cfg */
export const defaultCfg = "unbindall\n" +
  'alias zoom_in "togglezoom"\n' +
  'alias zoom_out "togglezoom"\n' +
  "bind ALT +strafe\n" +
  "bind , +moveleft\n" +
  "bind a +moveleft\n" +
  "bind . +moveright\n" +
  "bind d +moveright\n" +
  "bind DEL +lookdown\n" +
  "bind PGDN +lookup\n" +
  "bind END centerview\n" +
  "bind e +moveup\n" +
  "bind c +movedown\n" +
  "bind SHIFT +speed\n" +
  "bind CTRL +attack\n" +
  "bind UPARROW +forward\n" +
  "bind w +forward\n" +
  "bind DOWNARROW +back\n" +
  "bind s +back\n" +
  "bind LEFTARROW +left\n" +
  "bind RIGHTARROW +right\n" +
  "bind SPACE +jump\n" +
  "bind TAB +showscores\n" +
  'bind 1 "impulse 1"\n' +
  'bind 2 "impulse 2"\n' +
  'bind 3 "impulse 3"\n' +
  'bind 4 "impulse 4"\n' +
  'bind 5 "impulse 5"\n' +
  'bind 6 "impulse 6"\n' +
  'bind 7 "impulse 7"\n' +
  'bind 8 "impulse 8"\n' +
  'bind 0 "impulse 0"\n' +
  'bind / "impulse 10"\n' +
  'bind MWHEELDOWN "impulse 10"\n' +
  'bind MWHEELUP "impulse 12"\n' +
  'bind F1 "help"\n' +
  'bind F2 "menu_save"\n' +
  'bind F3 "menu_load"\n' +
  'bind F4 "menu_options"\n' +
  'bind F5 "menu_multiplayer"\n' +
  'bind F6 "echo Quicksaving...; wait; save quick"\n' +
  'bind F9 "echo Quickloading...; wait; load quick"\n' +
  'bind F10 "quit"\n' +
  'bind F12 "screenshot"\n' +
  'bind PRINTSCREEN "screenshot"\n' +
  "bind \\ +mlook\n" +
  'bind PAUSE "pause"\n' +
  'bind ESCAPE "togglemenu"\n' +
  'bind ~ "toggleconsole"\n' +
  'bind ` "toggleconsole"\n' +
  'bind t "messagemode"\n' +
  'bind + "sizeup"\n' +
  'bind = "sizeup"\n' +
  'bind - "sizedown"\n' +
  "bind INS +klook\n" +
  "bind MOUSE1 +attack\n" +
  "bind MOUSE2 +jump\n" +
  'bind LSHOULDER "impulse 12"\n' +
  'bind RSHOULDER "impulse 10"\n' +
  "bind LTRIGGER +jump\n" +
  "bind RTRIGGER +attack\n" +
  "gamma 1\n" +
  "volume 0.7\n" +
  "sensitivity 3\n" +
  "viewsize 110\n" +
  "+mlook\n";
