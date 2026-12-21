import { assertEqual } from "../support/assert.ts";
import { comAddPack, comLoadPackFile } from "../../src/fs/game_files.ts";
import { comFirstMap, comGameSettings } from "../../src/fs/game_settings.ts";
import { Pak_Write } from "../../tools/formats/pak.js";

Deno.test("icaro.json: the mounted game's firstMap is New Game's map", () => {
  assertEqual(comFirstMap(), "start", "no game settings");
  const pak = Pak_Write([{
    name: "icaro.json",
    data: new TextEncoder().encode('{"id":"swarm","firstMap":"arena"}'),
  }]);
  comAddPack(comLoadPackFile("pak0.pak", pak.buffer));
  assertEqual(comFirstMap(), "arena", "from the pak");
});

Deno.test("icaro.json: the mounted game's touch buttons", () => {
  const pak = Pak_Write([{
    name: "icaro.json",
    data: new TextEncoder().encode(
      '{"id":"swarm","touch":[{"label":"USE","impulse":30,"stat":69}]}',
    ),
  }]);
  comAddPack(comLoadPackFile("pak1.pak", pak.buffer));
  assertEqual(
    JSON.stringify(comGameSettings().touch),
    '[{"label":"USE","impulse":30,"stat":69}]',
    "from the pak on top",
  );
});
