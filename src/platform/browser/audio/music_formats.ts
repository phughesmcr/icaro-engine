// Origin: QuakeSpasm Quake/bgmusic.c
// The music formats the game plays. Apart from cd_audio.ts so that the
// launcher, which sorts stored files by them (userdata.ts), loads no audio.

/** One of bgmusic.c's wanted_handlers */
interface MusicHandler {
  ext: string;
  /** what canPlayType is asked, or null for a tracker format */
  mime: string | null;
}

/**
 * QuakeSpasm/Ironwail bgmusic.c wanted_handlers, in their order. mime is what
 * canPlayType is asked; null marks a tracker format, played by libopenmpt
 * through Web Audio.
 */
export const MUSIC_HANDLERS: readonly MusicHandler[] = [
  { ext: "ogg", mime: 'audio/ogg; codecs="vorbis"' },
  { ext: "opus", mime: 'audio/ogg; codecs="opus"' },
  { ext: "mp3", mime: "audio/mpeg" },
  { ext: "flac", mime: "audio/flac" },
  { ext: "wav", mime: "audio/wav" },
  { ext: "it", mime: null },
  { ext: "s3m", mime: null },
  { ext: "xm", mime: null },
  { ext: "mod", mime: null },
  { ext: "umx", mime: null },
];
