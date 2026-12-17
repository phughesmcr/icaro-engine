# Icaro's proof game: a multiplayer horde party game (design)

**Not approved, and nothing of it is built.** It is for the owner to decide on, and ends
with [the decisions](#what-the-owner-decides). Once approved, it moves to the game's own
repository. The engine's side is in [shipping-a-game](shipping-a-game.md).

Claims are marked **[run]**, measured for this document on 17 December 2026 at commit
6eac81f with a throwaway arena and monsters; **[code]**, read in this repository, not run;
**[wiki]**, stated in its documents, not checked again; **[web]**, from a brief search;
and **[guess]**, a starting value for play to change.

## The game in short

**You are throwing a party, and uninvited guests keep arriving.** Two to eight friends
open a link and hold the house for six waves, about nine minutes. The gatecrashers are
toys and party things: balloons, wind-up runners, cake throwers. They pop; nobody bleeds.

**Nobody is ever out.** A player who runs out of health is shut in a gift box. They can
still hop about and shout for help, and a friend opens the box by standing next to it.
The round is lost only when everyone is in a box at once; the next one starts at wave 1.

Why this theme: simple boxy models suit it, and programs already draw Icaro's content that
way; with no gore the link can go to anyone; and it looks nothing like Quake.

## 1. A round

| Moment | What happens |
| --- | --- |
| Open the link | The launcher, one tap on Play, and you are in the house. There is no menu or name to fill in: a new player gets a random two-word name [wiki] |
| Before the first wave | The house is open to play in, with weapons on the shelves. Everyone stands on the doormat to start. One player can start alone |
| A wave | 60 to 75 seconds [guess]. The last three monsters glow and come to the players, so nobody has to hunt for them |
| Between waves | 20 seconds [guess]. Boxes open, health refills, new weapons appear. Two floor pads each show a twist for the next wave (section 2), and the pad with more players on it wins. The wave starts early once everyone is on a pad |
| Wave 6 | The boss. Beat it and the round is won |
| The end | Win or lose: funny awards for 15 seconds, then everyone is back in the house, in the same room. Stand on the doormat to play again |

Killing Floor has this shape too: a shop between waves, and dead players return at the next
wave if anyone survived ([web](https://en.wikipedia.org/wiki/Killing_Floor_%28video_game%29)).
The browser horde games found join by room code, as Icaro does; none says what happens to
someone who joins late [web].

**Downing.** At no health you become a box. A friend within arm's reach opens it in 3
seconds, faster with two friends [guess], with no button to find on a phone. The end of a
wave opens every box. A player alone gets out by themselves, once a wave. Icaro has no
spectators [wiki], and this game needs none.

**Joining late.** The new player arrives as a gift box by the door, and a friend opens it.
It opens by itself after 10 seconds. The next wave is sized for the new number of players.

**Leaving.** A player who closes the page goes at once, and the rest of the wave shrinks.
One whose connection just stops stays for up to 65 seconds [code], so the game boxes
anyone who hasn't moved for 10 seconds and stops counting them. Someone who comes back is a
new player to the engine [wiki]; the game gives them their score back by their name.

**The host leaving ends the room**, and so does reloading their page [wiki]. The game tells
the host so before the first wave.

## 2. What makes it a party game

Co-op Quake rewards aiming well and knowing the map. This has to be fun for someone who
does neither. In order of importance:

1. **Being in trouble is funny.** The box hops, squeaks, and can be knocked about.
   Some gatecrashers are gift boxes too: one of these is your friend, and one bites.
2. **Friends can't hurt each other, but can throw each other about.** An explosion sends
   a friend across the room, boxed or not. It is useful and unkind in equal parts.
3. **Twists that the group picks.** One wave each: the moon (low gravity), giants (fewer
   and bigger), tiny (more and smaller), the guest of honour (they all chase one player),
   hot potato (everyone's weapon changes every 15 seconds).
4. **Awards, not a ranking.** "Most unwrapped", "Best throw of a friend", "Never left the
   kitchen". Everyone gets one. The scoreboard isn't sorted by kills.
5. **Short rounds and no waiting**, so "one more" is easy to say.

What brings a group back is the twists, the maps and the awards. There are no accounts,
unlocks or leaderboards, which would need stored data.

## 3. How many players

**Recommended: designed for 3 to 5, playable from 1 to 8, with a limit of 8.** The room
menu's own default is 4.

A dedicated room with headless clients on one Mac, 65 updates a second, in one open arena
with every monster in view. Players moved and fired; monsters chased them [run]:

| Monsters | Players | To each player | Sent in all | Server work per tick (average, 95th percentile) |
| ---: | ---: | ---: | ---: | --- |
| 16 | 4 | 15 KB/s | 61 KB/s | 0.6, 0.9 ms |
| 64 | 4 | 24 KB/s | 97 KB/s | 0.7, 1.3 ms |
| 64 | 8 | 33 KB/s | 262 KB/s | 0.9, 1.5 ms |
| 128 | 8 | 44 KB/s | 354 KB/s | 0.8, 1.4 ms |

- **The network carries far more than the game needs.** An update averaged 501 bytes with
  64 monsters and 8 players, against a limit of 1,400. A monster more adds about 3 bytes
  to the average update. `shipping-a-game.md`'s "about 26 fit" is the worst case, when
  every field of every monster changes at once.
- **A host would upload about 2 Mbit/s** for 8 players and 64 monsters, and under 1 for 4.
- **The real game will cost more.** There were no deaths, debris or thrown cakes, each row
  was run once over a local connection, and peaks weren't recorded.
- **A phone hosting several guests hasn't been measured.** A tick has 13.9 ms, so there is
  room for a slower processor, but the one real trial had one guest [wiki].

Why not 16, the engine's limit: with more than 8 on one floor, nobody can follow it on a
phone [guess]. At most 40 monsters are out at once [guess], well inside what was measured.

**A party on one Wi-Fi meets a limit first.** The lobby lets 2 people from one address
join a room at the same moment, 10 a minute, and turns the rest away [code]. Joining takes
seconds, so six friends who scan the host's screen together may well hit it (section 7).

**Who should host:** a computer, if there is one. A phone can, but the room stops when its
screen locks [wiki].

## 4. Monsters, weapons and pickups

**The base has no monsters, weapons or damage** [code]. It has a player who walks and
jumps, a coin, doors, lifts, pads, triggers, teleporters, a clock, a results screen, day
and night, a HUD and 19 sounds. Everything below must be made.

**Monsters**, each with one plain idea that shows at phone size. First version:

- **Crasher:** walks at you and shoves.
- **Balloon:** drifts slowly over furniture; popping it throws everything near.

Later: the **wind-up** (small, fast, in packs), the **cake thrower** (keeps away, throws slow
cakes), the **bad present** (looks nearly like a boxed friend) and the **boss**, a huge cake
that lets out crashers as each tier is shot off.

**Weapons.** You always have the **popper**: never empty, a short, wide burst of confetti.
You can carry **one** found weapon besides, with limited shots, and it is gone when they
are. So there is no ammunition to collect and no weapon list to work through with a thumb.
The first is the **cake launcher**, whose explosion throws friends. Later: a fast **streamer
gun**, and a **leaf blower** that only pushes. The only other pickup is cake, for health.

**Art and sound** are generated, as the base's are. LibreQuake's licence would allow its
monsters (BSD, with GPL QuakeC [wiki]), but they would make this look like a Quake mod.

## 5. Maps

**One map in the first version, three when it ships:** the house, the garden and the roof.

- **Size:** about 1,500 units across, the arena that was measured, or five seconds at a
  run [guess]. Two floors at most, every room with two ways out, and no drop that kills.
- **Open by design.** Icaro has no path-finding that a game can use [code]: monsters walk
  straight at their target. So doors are wide, marker points lead monsters round corners,
  and one that is stuck and unseen for 10 seconds is moved to a door.
- **Who makes them:** an agent writes the rough map as a text `.map` file, and the owner
  plays it and moves things in TrenchBroom.
- **Download:** at most 1 MB on top of the engine [guess], so a link opens in seconds on 4G.

## 6. Phones and low-end devices

**Aiming is the hard part of touch, so the weapons do it, in QuakeC.** Every shot looks
for a monster in a cone around where the player points, wider when it is close. Everyone
gets the same rule, on any device. This is needed because Icaro's own touch help (auto-fire
and aim slowdown) is off by default and never works in a game on the base [code].

- **Buttons:** the stick, FIRE, JUMP and a swap for the found weapon. The first three show
  today, and the weapon button shows once the game gives the player a weapon [wiki].
- **Choices are places, not menus.** Start, twists and unwrapping are all done by standing
  somewhere. Client QuakeC gets no taps today [code], and this needs none.
- **Upright works** [wiki], and shared links open that way, so the HUD is designed for it
  first: health, wave, monsters left. A tall light
  stands over each boxed friend.

**Low-end.** With a 4 times slower processor, the same arena took a median 0.7 ms a frame
with no monsters, 0.8 with 16 and 1.4 with 64 on WebGPU; 0.5, 0.7 and 1.0 on WebGL2 [run].
The view turned in a circle, so about a third of them were in it at a time.
So monsters cost the page little. That test doesn't slow the graphics chip, which is what a
cheap phone lacks, or the room's server. The two phones tried so far hold 60 frames a
second, and **no low-end device has ever been measured** [wiki].

So: at most 40 monsters at once, few see-through effects, no light on every shot, and ask
friends to bring their oldest phone to a playtest. Monsters move in steps of a tenth of a
second by default [wiki]; the game's settings script turns smoothing on (not tried).

## 7. What it needs from the engine

**The first version should need no engine change, only a lobby.** PR numbers are from
[shipping-a-game](shipping-a-game.md#the-first-pull-requests).

| Need | State |
| --- | --- |
| Waves, damage, scoring, awards; monsters that walk and chase | the game's QuakeC; walking and chasing [run], the rest in an earlier prototype [wiki] |
| Standing on pads to start and to choose | works today for doors (`func_pad`) [code]; counting a vote is the game's QuakeC |
| Low gravity, throwing friends, bigger and smaller monsters | the game's QuakeC; the engine has the fields [code] |
| The gift box: hopping, and no walking | the game's QuakeC, not tried. The server can move a player as a thrown object, and tells that player's page not to predict it [code]. So hops will show late on a slow connection. **Try this first** |
| Aim help, marker points, late joining, scores given back, the HUD and awards | the game's QuakeC, server and client |
| Link, code, QR code, kicking; a site that opens on the game (`client-build-game`) | works today [wiki] |
| The game's name, icon and share card | engine change: PR 1 |
| First map, player limit, a co-op room menu | engine change: PR 2. Until then the map is called `start` and the host picks Co-op by hand |
| A lobby of its own; the `icaro` command | engine changes: PR 4 and PR 6. Until then, deploy today's lobby by hand |
| Saves kept by game (PR 3), touch buttons (PR 5) | not needed here: no saves, and no extra buttons |

**Missing from that list:**

1. **A queue for joining from one Wi-Fi.** A guest who is turned away should wait and be
   let in, not go back to the menu. The smaller fix is a higher limit in the game's own
   lobby (PR 4). **Recommended: the higher limit now, the queue before 1.0.**
2. **Auto-fire and aim slowdown for other games**, as a setting. Wait for the first
   playtest: the cone may be enough.
3. **Keeping the room when the host reloads the page.** Useful, not needed.

Not needed, though the engine lacks them: taps for client QuakeC, spectators,
path-finding, and sending the nearest monsters first. And **the game won't prove** touch
buttons from settings, or saves: those need their own test before 1.0.

## 8. Order of work

**The smallest version worth playing:** one map, crashers and balloons, the popper and
the cake launcher, four waves with no boss, gift boxes, and late joining. One twist
(low gravity), no awards. It says "Icaro" in places.

1. **The box.** Two players, one box: hop, get thrown, be opened, on a phone and over a
   delayed connection. If this isn't funny, change the design here.
2. **The smallest version**, played by two on one Wi-Fi. Whether Icaro's local-network
   server (`deno task lan`) can serve another game wasn't checked.
3. **A playtest with three to five friends**, over the internet. It needs a lobby, set up
   by hand or from PR 4, with the higher Wi-Fi limit.
4. **Fix what they didn't understand, and play again.** Add nothing new until a group asks
   for another round.
5. **The rest:** other monsters, the boss, weapons, twists, awards, two more maps.
6. **The move to `icaro.json` and the `icaro` command**, then ship.

The engine PRs can go on beside steps 1 to 5.

## 9. How to tell

**Whether it is fun.** Nothing is counted, so this is done by watching friends play, with
their agreement, and writing down what happened. It is fun when:

- they start another round without being asked, in at least two different groups;
- someone laughs at a box or a throw in the first five minutes;
- someone who never plays shooters gets through two waves on a phone without help;
- a group asks for the link again on another day.

If the box or the throwing doesn't do this by step 4, change the idea, not the numbers.

**Whether it proves the engine:**

- The game's repository holds no engine code, is built from Icaro's release files, and
  needed no engine change that isn't in section 7.
- A friend on a phone gets from the link into a wave in under 30 seconds.
- A full round with 5 players, at least two of them on phones, ends without a lost room.
- It moves to a newer engine version once, by changing one number.

## What the owner decides

1. **The idea: a house party with gatecrashers, toys and no gore?** Recommended: yes.
2. **Nobody dies: you become a gift box until a friend opens it?** Recommended: yes, and
   try it before anything else, as the whole game leans on it.
3. **Six waves, about nine minutes, with a boss and a real win?** Recommended: yes.
4. **Up to 8 players, made for 3 to 5?** Recommended: yes.
5. **All models and sounds made for this game, none from LibreQuake?** Recommended: yes.
6. **Aim help for everyone, done by the weapons?** Recommended: yes.
7. **Friends on one Wi-Fi: raise the game's own lobby limit now, and add a joining queue to
   the engine's list for later?** Recommended: yes to both.
8. **A playtest site and lobby on your Cloudflare account, at an address only friends are
   given?** Recommended: yes. You decided that nothing is published until the game ships,
   so say whether this counts.
9. **Create the game's repository now, private until it ships?** Recommended: yes, with
   GPL code. Friends with a playtest link must be able to get the source, so the test page
   offers it as a download.
10. **A working name:** _Gatecrash_ (recommended), _Uninvited_ or _Box of Friends_. Nobody
    has checked whether any is taken.
