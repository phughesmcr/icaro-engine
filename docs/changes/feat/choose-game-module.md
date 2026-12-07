- `architecture-plan.md`, Status: 10.8 is done: the first line of
  `icaro-module.txt`, in a pak, names the game module. `chooseGame`
  (`src/app/games.ts`) reads it once the paks are mounted, in the browser, the
  desktop app, headless and on the dedicated server. Content without the file
  gets `quake`, and so does an unknown name, with a warning. Icaro's base names
  `icaro`, so a first visit shows Icaro's menus and HUD. The file in the base's
  own `pak0.pak` lifts the registered check for that base and the game
  directories on it (`COM_BaseIsOwnData`). The old marker, `icaro-base.txt`, stays
  in the pak and still lifts it, because the service worker can pair a stored pak
  with a newer or older client. A saved config's lines for cvars the chosen module
  doesn't have are dropped without a message. Of the six tests that expected
  Quake's module, those in `headless_client_test.js`, `trust_flags_test.js` and
  `url_config_test.js` now ask for it, and `agent_attack_test.js` gets it from
  LibreQuake.
- `architecture-plan.md`, Status, the 10.7 paragraph: "nothing chooses it until
  10.8: Quake's is still the default" and the sentences on the six tests are
  settled by 10.8 and can go.
