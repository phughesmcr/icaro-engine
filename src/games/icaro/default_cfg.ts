// Origin: Icaro
// The default.cfg of a game whose paks have none (GameManifest.defaultCfg).
// Every command it names is the engine's or this game's
// (tests/games/icaro/icaro_game_test.ts). F11 is left alone: it is the browser's
// fullscreen key.
//
// Every base shares one saved config (host.ts), so what this sets is what
// Quake's module then starts with: F10 and viewsize are Quake's.

export const defaultCfg = `unbindall
bind w +forward
bind s +back
bind a +moveleft
bind d +moveright
bind UPARROW +forward
bind DOWNARROW +back
bind LEFTARROW +left
bind RIGHTARROW +right
bind SPACE +jump
bind SHIFT +speed
bind e +moveup
bind c +movedown
bind CTRL +attack
bind MOUSE1 +attack
bind MOUSE2 +jump
bind LTRIGGER +jump
bind RTRIGGER +attack
bind TAB +showscores
bind t messagemode
bind PAUSE pause
bind ESCAPE togglemenu
bind ~ toggleconsole
bind \` toggleconsole
bind + sizeup
bind = sizeup
bind - sizedown
bind F2 menu_save
bind F3 menu_load
bind F4 menu_options
bind F5 menu_multiplayer
bind F6 "echo Quicksaving...; wait; save quick"
bind F9 "echo Quickloading...; wait; load quick"
bind F10 quit
bind F12 screenshot
gamma 0.95
volume 0.7
sensitivity 3
viewsize 110
+mlook
`;
