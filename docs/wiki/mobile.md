# Mobile

Playing on phones and tablets, and in VR: touch controls, what a phone's browser does to
a running game, and how the picture is kept fast. The installed app and offline play are
on [web](web.md), and measurements on [perf](perf.md).

Quake was made for a keyboard and a mouse, and expects to own the machine. A phone has
neither, its browser may stop a page at any moment, drop its graphics context or its
network, and its processor slows down as it warms up. QuakeSpasm
and Ironwail have nothing for that, so nearly all of this is Icaro's own. Aim assist is the
exception: it is Quake's `sv_aim`, made for keyboard players in 1996.

A phone in the hand matters as much to Icaro as a desktop, because a link is most often
opened on one.

## In the code

- `src/platform/browser/touch/`: `touch.ts` starts and stops the controls and is
  what the rest of the engine imports. Beside it, one `touch_*.ts` per job: the
  pointers (`touch_router.ts`, which gives each finger to one control), move stick,
  run lock, drag look, gyro, buttons, weapon wheel, button bar, menus and
  keyboard, upright note, fullscreen, aim assist and placement
  (`touch_place.ts`). `touch_controls.ts` defines the buttons, `touch_dom.ts` the
  elements and `touch_state.ts` what several modules write. `touch_layout.ts`
  holds the layout profiles and `touch_editor.ts` edits them.
- `src/platform/browser/`: `autosave.ts`, `context_loss.ts`, `wake_lock.ts` and
  `webxr.ts`.
- `src/ui/menu/touch.ts`: the Touch Controls page and its Advanced page.
- `src/ui/menu/big_rows.ts`: the menus' finger-sized rows. A menu screen gets them by
  giving a `big` (`BigRows` in `menu_state.ts`); one without keeps its own rows, where a
  tap acts as a click does.

Comments in the code cite features by "mobile roadmap" item numbers; the roadmap is
[in git](../README.md#deleted-documents).

## Features

| Feature | Status | Notes |
| --- | --- | --- |
| A move stick, look by dragging, and buttons, which hide when a gamepad is used | done | see Touch controls below |
| A choice of move stick (`touch_stick`) and a run lock (`touch_runlock`) | done | tried only on emulated phones (unchecked) |
| Weapon wheel; buttons for saving, loading, the console, chat and swimming | done | saving, loading and the console start hidden (the menu has them); the layout editor brings them back |
| Finger-sized menus, and a prompt to turn the phone sideways | done | a menu fills the screen while playing by touch, whatever Menu size (`scr_menuscale`) says, with rows about 44 CSS pixels tall (35 or more where that avoids a second page); see [Menus by touch](#menus-by-touch); with a mouse it follows the setting; tried only on emulated phones (unchecked) |
| Icaro's HUD along the top, clear of the touch buttons and the notch | done | a game's own HUD is told where they are ([quakec](quakec.md#making-a-hud)); tried only on emulated phones (unchecked) |
| Quake's HUD across the top while playing by touch (`touch_hud`) | done | on by default, in place of `hudstyle`'s; a client program's own HUD still wins; tried only on emulated phones (unchecked) |
| Sharing a room with the phone's share sheet or a QR code | done | see [netplay](netplay.md); tried only on emulated phones (unchecked) |
| Moving, resizing and hiding the buttons | partial | the stick's area and the menu button can't move, and the bar's buttons only hide |
| A second FIRE above the stick | done | starts hidden; the layout editor brings it back |
| Up to 8 buttons of your own, and 8 named layouts | done | a button runs any command; `touch_layout <name>` switches |
| Up to 8 buttons of a game's own, from its `icaro.json` | done | each sends an impulse, and may show only while a stat is nonzero; see [A game's buttons](#a-games-buttons); tried only on emulated phones (unchecked) |
| Taps for a game's own menus, drawn by its client QuakeC | done | a finger is a mouse to a program that holds the cursor; see [QuakeC](quakec.md#clicks-and-taps); tried only on an emulated phone (unchecked) |
| Aiming by tilting the phone (`touch_gyro`) | done | off by default; always (1), only while a finger aims (2), or only while firing (3) |
| Look speed that grows with the screen (`touch_look_screen`) or the drag (`touch_look_accel`) | done | the first only on screens over 430 pixels on their short side |
| Aim assist (`touch_aimassist`) | partial | up and down only; see Decisions |
| Auto-fire (`touch_autofire`) | done | off by default; see [Auto-fire](#auto-fire) |
| Aim slowdown (`touch_aimslow`) | done | off by default; see [Aim slowdown](#aim-slowdown); not tried on a phone (unchecked) |
| Finger-sized Touch Controls rows, with Simple, Standard and Gyro presets | done | a sideways drag adjusts the selected row, wherever it starts; tried only on emulated phones (unchecked) |
| Vibration | done | |
| Sound comes back after a call or other interruption on iOS | done | |
| Hiding the page opens the menu in single player, and saves the game | done | the launcher then offers to continue |
| Joining again after a lost connection | partial | not tried on a phone; see [netplay](netplay.md) |
| A lost graphics context is recovered | done | see [renderer](renderer.md) |
| Quality presets (`vid_quality`), and a limit on the 3D view's pixels (`vid_viewlimit`) | done | |
| A 3D view that drops to half size when frames are slow (`vid_dynres`) | done | off by default; the HUD stays sharp |
| Shaders compiled while the level loads | done | |
| VR headsets, with snap turning | done | never run on a real one (unchecked) |
| Reduced motion, captions and colour-blind aids | missing | see [client](client.md) |

## Touch controls

Every control takes pointer events, and each finger belongs to the control it landed on
until it lifts or is cancelled; leaving the page or opening a menu lets go of all. Game
surfaces also cancel `touchstart`, which iOS needs against double-tap zoom, the loupe and
the back-swipe. A button takes touches past its drawn edge, at least 44 CSS pixels across
at `touch_size 1`; a finger on a drawn face gets that button, and between two margins
the nearer centre wins. Anywhere else, the stick's side of the screen is the stick and the
rest is drag look.

`touch_stick` sets where the stick's base goes: 0 stays where the thumb landed, 1 (the
default) follows the thumb once it passes the rim, so a reversal answers at once, and 2
is fixed at one place. With no thumb on it, a faint stick shows at that place for all
three; only the fixed one has to be touched there.

DOWN shows only while it does something: in water, flying, in noclip or on a ladder, and
for a second after. A mod's QuakeC may read `+movedown` for anything, so a game directory
other than `id1`, `hipnotic` or `rogue` (or any game over Icaro's base) always shows it.
The layout editor always shows it too, and hiding it there hides it everywhere. The ladder
signal comes from movement prediction, so without prediction DOWN may stay away on a
ladder; looking down and pushing forward still climbs down.

The first game played by touch shows short hints one at a time: move, look, fire (and that
dragging on FIRE aims), then the weapon buttons. Each goes once the player does it or
after six seconds; in a game without weapons yet, the weapons hint waits for the first.
None shows in a demo, the layout editor or with a gamepad connected. `touch_hints` (0
seen, 1 show, 2 only weapons left) remembers it; Show Hints on the Advanced page brings
them back.

With `touch_runlock 1` (off by default), holding the stick fully forward for half a
second shows a target above it. Lifting on the target keeps the player running until the
stick is touched again; a menu, death, a level change or lost focus also ends it.

## Upright

Shared links usually open with the phone upright, and an iPhone can't be made to turn, so
the game plays that way too:

- While played by touch, a window narrower than about 0.77 wide to tall widens the view to
  60 degrees across at `fov 90` (Hor+ alone leaves about 38), up to 105 up and down; other
  `fov`s in proportion. The gun looks as it did before. Landscape, a mouse, a gamepad and
  a mod's own CSQC view are left as they were (`scrViewWiden`).
- Buttons still at their default place stack narrower, the stick moves towards its corner,
  and `touch_size` is capped where the two sides would meet.
- A layout keeps each button's place and size separately for upright and for on its side,
  your own buttons included. The layout editor changes the way up the screen is held, and
  its hint line says which; turning the screen with it open shows the other. Reset puts
  the built-in buttons back for that way up only. Hiding a button counts both ways up, and
  Reset leaves it: it says which controls you want, not where they are in reach.
- A small note says turning the phone widens the view. A tap or five seconds puts it away,
  for the session.

## Weapon buttons

The weapon buttons (`WPN▶`, `◀`) show only while the player has weapons
(`GameClient.hasWeapons`). Quake and its mods always do. Icaro's base gives none, so it
has neither button, and the layout editor doesn't offer them; saved layouts keep their
places. A game over the base needs no setting: the buttons appear once its QuakeC gives
the player a weapon bit in `.items`, a `.weapon` or a `.weaponmodel`. Its editor offers
them only while the player has a weapon.

In Quake's own game (`id1`, LibreQuake too) a finger on `WPN▶` gets the weapon wheel:
slide to a weapon and lift to pick it. The ring appears once the finger has slid or rested
a moment. A tap lays the weapons out instead in a row below the HUD for three seconds: tap one to pick
it. In landscape the row runs from beside `WPN▶`, above the crosshair; upright it sits on
top of the action buttons, by the thumb, or above the crosshair where there is no room
below it (320x568, many custom buttons). Turning the screen lets go of everything held and closes it. FIRE and JUMP always win over
a slot, so a custom layout that puts one under the row still shoots. A touch anywhere else
closes the row and does what it would have done; a second tap on `WPN▶` closes it. In the
mission packs and mods the wheel may lack weapons (`GameClient.wheelCoversWeapons`), so
there a tap on `WPN▶` cycles and a hold opens the ring, as before. `◀` always cycles back.
Each slot shows its ammo, weapons without ammo are dimmed and the one in hand has a gold
rim. Ring and row shrink to fit the screen.

FIRE stays in the base: it moves on from the results screen, as JUMP does, and
`touch_gyro 3` aims while it is held.

## A game's buttons

A game lists its own buttons in `icaro.json`'s `touch`, up to 8 in order
(`src/platform/game_settings.ts`; the build checks the file first):

```json
"touch": [
  { "label": "USE", "impulse": 30, "stat": 69 },
  { "label": "GADGET", "impulse": 40 }
]
```

- `label`: at most 6 characters.
- `impulse`: 1 to 255. A tap sends `impulse <n>`, as `◀` sends `impulse 12`. A button
  sends nothing else: the file comes in a pak, so it names no command.
- `stat`, if given (0 to 255): the button shows only while that client stat is nonzero.
  The server sets it with `clientstat` (#232) on a field of the player, so a button can
  come and go with what the player stands by or carries. Without `stat`, the button
  always shows.

The engine reads the list when a map loads, never per frame; the stats are checked each
frame. The layout editor offers every button the game has, shown
now or not, and moves, resizes and hides it as a built-in one (`touch-game-1` to
`touch-game-8`, `touch_layout.ts` `TL_GAME`). A profile keeps those places by number, so
another game's buttons on the same site take them. On a screen on its side, the first two sit inward of `WPN▶` and
`◀`; the next two start where the player's own buttons do, so one there needs dragging
away. Upright, they go two abreast above the first two of the player's buttons. All stay
as low as `WPN▶`, so the lift off the status bar keeps its room. Origin: Icaro. FTEQW
has no on-screen buttons: there a game draws its own and reads taps in client QuakeC.

## Menus by touch

One tap on a row acts. A list that doesn't fit has a "More" button under it, or in Levels
and Mods a scrollbar; held upright, a phone shows a list taller than Quake's 320x200 menu.
Going by touch, the game asks first where one tap could lose something: saving over a used
slot, resetting an Advanced page, and loading a game, starting New Game or a level,
switching mods, hosting or joining while in a game (joining with the on-screen keyboard's
Enter too). Other keys and a gamepad don't get those questions, nor does a mouse while the
menu isn't taking taps.

The room code and the player's name open the on-screen keyboard when tapped. Under
Customize controls, a tap anywhere or a drag while a key is awaited cancels, and a full row keeps its two
keys until the new one is pressed. Join Game ignores taps for half a second after rooms
arrive, since they push the room code's row down.

## Auto-fire

With `touch_autofire 1` (archived, off by default, in no preset) the game holds attack for
a touch player while a live enemy is under the crosshair with a clear line to it, and for
a tenth of a second after. The Touch Controls page has its Auto-Fire row where the game
has weapon rules for it. FIRE works as always. A gamepad,
a mouse, a menu, the console, a demo, the results screen and death stop it.

- It runs on the player's own device and sends the same attack button FIRE does, so a
  server can't tell and a host can't turn it off. In a shared room it helps whoever turns
  it on, against monsters and other players.
- Weapons and ranges are a table in `games/quake/auto_fire_rules.ts`: never the grenade or
  rocket launcher, never the lightning gun in water, the axe only within reach.
- Monsters are id1's, by model name. Chthon and Shub-Niggurath are left out. With a mod or
  mission pack mounted, and over Icaro's base, it never fires.
- A dead monster is no longer solid, which is how it is told from a live one. A dying one
  stays solid for its first death frames. id1's frame names give those away, LibreQuake's
  (`frame1`, `frame2`) don't, so there a shot or so can follow a kill.
- In deathmatch a player with your pants colour counts as a teammate, because the client
  isn't told `teamplay`: two players who never chose a colour don't auto-fire at each
  other. In coop it never fires at players, nor at one the ring has made invisible.

`client/view/crosshair_target.ts` answers which enemy is under or nearest the crosshair,
how far, and how many degrees off its centre and its edge; `client/view/touch_aim.ts`
asks once a move, for `auto_fire.ts` and `aim_slow.ts`.

## Aim slowdown

With `touch_aimslow` above 0 (archived, 0 by default, up to 0.8; try 0.4), a finger's drag
turns the view more slowly while the crosshair is on a live enemy. The value is the part of
the speed taken away: never all of it, so a drag can always leave an enemy. It eases off
over 4 degrees from the edge of the enemy's box, and over about a tenth of a second. The Aim Slowdown slider is on the Advanced page.

- It only scales the player's own drag, on the look area or on FIRE and JUMP. It never
  moves the view, and leaves the gyro, mouse, gamepad and VR alone.
- An enemy is auto-fire's (above), with any weapon in hand. So it does nothing with a mod
  or mission pack, over Icaro's base, in a demo, a menu, on the results screen, when dead
  or in the layout editor.
- It runs on the player's own device, so a server can't tell and a host can't turn it off.
- Near an edge it needs a clear line to the enemy's centre, so one mostly behind a corner
  slows the drag only with the crosshair right on it.

## VR

Where the browser has immersive VR, an ENTER VR button starts a session
(`webxr.ts`). VR draws with WebGL2 only: three's WebGPU backend presents to a
session only with the `webgpu` session feature, which the engine doesn't ask for.
So with the Renderer choice on automatic and no `?renderer=`, a page starts on
WebGL2 wherever `isSessionSupported("immersive-vr")` answers yes within 2 seconds
(`video.ts` `vidChooseWebGL`). That is the browser's answer, so it can also be
true without a headset being worn, as with a PC's installed VR runtime.

Android phones are not asked and stay on WebGPU, as Chrome's Cardboard support
would answer yes with no headset. A phone in a Cardboard viewer gets VR by
choosing WebGL2. They are told apart by `Mobile Safari` in an Android user agent,
which a headset's (`VR Safari`) and a tablet's don't have. Where WebGPU draws
there is no button, and the browser console says why.

## In flight and planned

- Planned: better performance and multiplayer on phones.
- Planned: apps for the phone stores. They need the maintainer's store accounts.
- An idea, not scheduled: help with moves that are hard by touch, such as bunny hopping
  and rocket jumping, for those who turn it on.

## Open issues

- In a menu, a drag moves the cursor instead of scrolling the list with the finger, and a
  tap beside the menu goes back. Questions keep the interface's scale, so their text is
  small on a phone held upright, though YES and NO take taps well around them.
- On an iPhone 11, WebGPU was lost for good twice in play, after 17 and 80 seconds, and
  the player had to reload. In the first 10 seconds the page reloads itself: 10 of 134
  loads needed that, and all recovered.
- VR sets no foveation or resolution scale.
- With `touch_size 2` on a phone on its side, in a game over Icaro's base that has
  weapons, the WPN button clips the edge of the Icaro HUD's health. On an upright phone, messages are only 8 pixels high.
- On some tablets a button covers part of the modern HUD's weapon column. (unchecked)
- The touch buttons stay over a menu that client QuakeC draws, and it can't hide them.
- A gamepad can't press a game's own buttons; the game binds a key or button to the
  impulse instead.

Only a Galaxy S25 Ultra and an iPhone 11 in Safari have been tried. Not tried (unchecked):

- any low-end phone, though running well on one is an aim;
- on the iPhone: the silent switch, the Home Screen app, fullscreen, a phone call, memory
  and multiplayer;
- on either: installing, how vibration feels, reconnecting, shader compiling, the quality
  presets, battery, and more than five minutes of heat;
- a real change of network, such as from Wi-Fi to mobile data, or iOS freezing the page;
- the layout editor, gyro aiming, the look settings, the player's own game data and aim
  assist, which have been tried only in a desktop browser pretending to be a phone;
- whether an iPhone allows fullscreen and locking the screen's direction.

## Decisions

- Aim assist sets `sv_aim`, the server's setting, which is off by default as in
  QuakeSpasm. So it works in single player and in a room you host, where it applies to
  everyone, and does nothing when you join someone else's.
- `vid_dynres` never expects more than 60 frames a second on a touch device. It waits for
  about 2 seconds of faster frames before it believes them, and goes back to full size if
  a smaller picture is no faster.
- Messages at the top of the screen start below the touch buttons, and below a client
  program's HUD or Quake's touch HUD, at its lowest part.
- Quake's touch HUD (`status_bar_touch.ts`) is along the top for the same reason, and
  draws what the status bar does: armour and health beside the buttons and ammo in the
  other corner, or one block where the screen is too narrow. A gamepad brings `hudstyle`'s back. No reference has
  one.
- Icaro's HUD is along the top, at the end away from the buttons, because thumbs cover the
  lower corners.

Try a change to anything here on an iPhone, as a tab and from the Home Screen, and on an
Android phone in Chrome: a first load on mobile data; turn it; play for 5 minutes and
feel the heat; take a call, then check the sound; leave the page for 10 seconds and for 5
minutes, alone and in a room; change from Wi-Fi to mobile data in a room, and note what
`netstats` prints; pair a controller; tap every menu item.
