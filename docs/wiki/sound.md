# Sound

Starting and placing sounds, loading samples, the mix (an output port, with a
Web Audio graph behind it in place of `snd_mix.c`) and music from files.

## In the code

- `src/platform/ports/audio_device.ts`: the output port. `AudioDevice` has a
  voice per channel, the master gain, the underwater filter, the rumble levels,
  a client program's stream and reverbs, and the clock; `AudioOutput` opens one
  and decodes compressed files. A host that passes none (headless, the
  dedicated server) has no sound and makes no `AudioContext`.
- `src/audio/`: the mixer, against the port only: `output.ts` (channels,
  cvars, spatialising), `sample_cache.ts` (loading), `umx.ts`; `stream.ts` and
  `reverb.ts` (a client program's queued audio and reverbs: the checks, the
  conversion and the impulse responses). The two AudioWorklet processors,
  `waterfx_worklet.ts` and `stream_worklet.ts`, still live here until a
  mechanical PR moves them to `platform/browser/audio/`.
- `src/platform/browser/audio/`: `web_audio_device.ts` (the device on Web
  Audio: voices, master gain, underwater filter, levels, decoding),
  `web_audio_stream.ts` and `web_audio_reverb.ts` (their graphs),
  `cd_audio.ts` (music, on the device's context), `bgm_tracker.ts` and its
  worklet (trackers, through libopenmpt).
- Tests: `tests/audio/`, `tests/platform/browser/audio/`.

## References

`WinQuake/snd_dma.c` and `snd_mem.c`; music as QuakeSpasm's `bgmusic.c` and
codecs; the underwater filter as Ironwail's.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| WAV effects | id | done | |
| Stereo, Ogg, Opus, MP3 and FLAC effects, mixed to mono | QSS, FTE | done | #855 |
| `play2` | QSS, FTE | done | #850 |
| `_snd_mixahead`, for configs; it does nothing | id | done | #850 |
| 128 dynamic channels | QS, IW, QSS | done | D3 |
| Underwater filter, `snd_waterfx` | IW | done | #466, menu row #518 |
| Music from loose files and paks (Ogg, Opus, MP3, FLAC, WAV) | QS | done | #300, #485, #537 |
| Tracker and UMX music | QS | done | #300; libopenmpt |
| A client program's audio: `queueaudio`, `getqueuedaudiotime` (an AudioWorklet queue), `setup_reverb` (a ConvolverNode per slot) | FTE | open | PR 16 (audio streams) |
| `snd_filterquality`, `sndspeed`, `snd_mixspeed` | IW | missing | they tune a mixer Icaro doesn't have |
| FTE sound fields: time offset, pitch, velocity | QSS, FTE | partial | read past in FTE streams, not applied |
| Voice chat playback | QSS, FTE | missing | `svcfte_voicechat` is read past |

## Open issues

- Nothing has been judged by ear: sound, music and `snd_waterfx`. No UMX, S3M,
  XM or IT file has been tried. (unchecked)
- Audio latency is unmeasured. (unchecked)

## Projects

| Project | Status | PR |
| --- | --- | --- |
| Listen to the underwater filter and the music formats on real hardware | later | |
| Rename `cd_audio.ts` in a mechanical PR | later | |
| Move `waterfx_worklet.ts` and `stream_worklet.ts` (and their tests) to `platform/browser/audio/` in a mechanical PR | later | |

## Decisions

- No `cd` command or `-nocdaudio`: there is no CD drive. Ironwail has no `cd`
  command either.

## Design notes

`SoundListener`, which the client owns:
[engine-interfaces](../design/engine-interfaces.md) §2.4. The output port:
[stage 6 contracts](../design/stage-6-contracts.md#audio).
