# Sound

Sound effects, music and the output that plays them.

Quake mixed sound itself. `snd_dma.c` gave each playing sound a channel (8 for
moving sounds, 4 for a map's ambient water and wind, the rest for fixed ones),
worked out a left and a right volume from its distance and direction, and
`snd_mix.c` added the samples into a buffer at 11,025 Hz. Music was a CD track.
QuakeSpasm replaced the CD with music files and raised the moving sounds to 128;
Ironwail added the filter heard underwater.

Icaro keeps Quake's channels and its sums for distance and direction, but
doesn't mix. Each channel has a voice on the output, and the browser's Web Audio
does the mixing, resampling and filtering. The engine only talks to a port
(`AudioDevice`), so a host that passes none, such as the headless host or the
game server, is silent and loads no audio code.

## In the code

- `src/platform/ports/audio_device.ts`: the port: a voice per channel, the
  master volume, the underwater filter, rumble levels, a client program's
  stream and reverbs, and the clock.
- `src/audio/`: the engine's side: `output.ts` (cvars, starting and placing
  sounds), `channels.ts`, `sample_cache.ts` (loading), `umx.ts` (music inside
  Unreal packages), `stream.ts` and `reverb.ts` (a client program's audio).
- `src/platform/browser/audio/`: the port on Web Audio
  (`web_audio_device.ts`), the AudioWorklets for the underwater filter, streams
  and tracker music, and `cd_audio.ts`, which plays music files.
- Tests: `tests/audio/`, `tests/platform/browser/audio/`.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| WAV effects | id | done | |
| Stereo, Ogg, Opus, MP3 and FLAC effects | QSS, FTE | done | mixed down to mono, so they can be placed |
| 128 moving sounds at once | QS, IW, QSS | done | id has 8 |
| Underwater filter (`snd_waterfx`) | IW | done | |
| Music files: Ogg, Opus, MP3, FLAC, WAV, loose or in a pak | QS | done | |
| Tracker music (MOD, S3M, XM, IT) and UMX | QS | done | through libopenmpt; see Open issues |
| `play2` | QSS, FTE | done | |
| A client program's own audio: `queueaudio`, `getqueuedaudiotime` and `setup_reverb` | FTE | done | |
| A sound's time offset, pitch and velocity | QSS, FTE | partial | read in FTE demos, not applied |
| Voice chat | QSS, FTE | missing | skipped in FTE demos |
| `snd_filterquality`, `sndspeed`, `snd_mixspeed` | QS, IW | not planned | they tune a mixer Icaro doesn't have |

## In flight and planned

- Planned: listen to the underwater filter and every music format on real
  hardware.
- Planned: rename `cd_audio.ts`, which plays no CDs.

## Open issues

- Nobody has judged the sound, the music or `snd_waterfx` by ear, and no UMX,
  S3M, XM or IT file has been tried. (unchecked)
- The delay between an event and its sound hasn't been measured. (unchecked)

## Decisions

- There is no `cd` command or `-nocdaudio`, as there is no CD drive. The `music`
  commands replace it, as in Ironwail.
- `_snd_mixahead` and `snd_noextraupdate` are registered so that old configs
  load, and do nothing.

## Design notes

[stage 6 contracts](../design/stage-6-contracts.md#audio) (the output port);
[engine-interfaces](../design/engine-interfaces.md) §2.4 (`SoundListener`, which
the client owns).
