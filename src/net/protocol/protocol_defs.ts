// Origin: WinQuake/protocol.h; QW/client/protocol.h; QuakeSpasm Quake/protocol.h; Ironwail Quake/protocol.h
// communications protocols
// The engine half of protocol.h: protocol versions, the svc and clc numbers,
// and the entity, client data, sound and baseline bits the engine's parse and
// send code use, with Icaro's own engine-layer messages. The game half (the
// temp-entity table and the game profile id) is
// src/games/shared/protocol.ts.

export const PROTOCOL_VERSION = 15;

/**
 * A client's byte budget (Client.rate.bytesPerSec), bytes a second: the clamp on its
 * `rate` command, and the default for one that sends none. QW/server/sv_user.c
 * SV_Rate_f clamps to 500..10000 and QW's default is 2500; deliberate
 * deviation, as that would hold back an ordinary Icaro room (up to 15 KB/s a
 * player at 72 Hz). The default is a full datagram (1400 bytes) at 72 Hz, so
 * it holds nothing back until a player asks for less.
 */
export const SV_RATE_MIN = 500;
export const SV_RATE_MAX = 100000;
export const SV_RATE_DEFAULT = 100000;

// Not in id's C: the version Icaro's server sends. Client and server ship
// together, so instead of Ironwail's 666/999 formats it has its own, chosen
// for the 2021 rerelease limits:
// - coordinates are floats (msgWriteCoord), not shorts, so positions past
//   +-4096 don't wrap and none is rounded, and angles are 16 bits
//   (msgWriteAngle), effects a long and the active weapon whole;
// - model indexes are shorts in the packet entity deltas (PE_MODEL) that
//   svc_icaro_baseline and svc_icaro_static carry (since revision 20 the
//   server sends no svc_spawnbaseline2 or svc_spawnstatic2), the
//   svc_clientdata weapon model and svc_playerinfo (MAX_MODELS 4096), and
//   svc_spawnstaticsound2 sends a short sound index (MAX_SOUNDS 2048);
// - those deltas send the frame as a short (PE_FRAME2, Ironwail's
//   B_LARGEFRAME) and an alpha byte (PE_ALPHA, ENTALPHA_ENCODE);
// - svc_clientdata sends Ironwail's SU_EXTEND1/SU_EXTEND2 bytes, with
//   SU_WEAPONFRAME2 and SU_WEAPONALPHA;
// - svc_playerinfo sends the frame and weaponframe as shorts and the
//   player's alpha with PF_ALPHA;
// - packet entities use the PE_* layout below (15-bit entity numbers).
// svc_sound and svc_localsound use Ironwail's SND_LARGEENTITY and
// SND_LARGESOUND bits, which protocol 15 never sets. The client still
// accepts protocol 15 for NetQuake demos (the attract demos), and reads
// those messages in their NetQuake form.
// svc_serverinfo opens with the versioned hello (docs/wiki/net.md,
// "The hello"): after 1015, a 0 byte, then ICARO_REVISION, the game profile id,
// the csprogs.dat hash and size, then the body.
export const PROTOCOL_ICARO = 1015;

// Icaro wire revision (docs/wiki/net.md, "Versioning rules"). The
// server sends ICARO_REVISION, and the client reads only that one. Moves are
// numbered: svc_moveack names the newest one read, and svc_chokecount the
// snapshots held back. clc_move is the ping time, a count byte (1 to
// CLC_MOVE_BACKUP) and that many moves, oldest first, each its sequence
// (short), its length in milliseconds (float), angles, forward/side/up,
// buttons, impulse and the server time its frame drew other players at (float,
// -1 for none), which the server rewinds the player's hitscan to
// (antilag.ts), and (revision 9) the number of the last svc_icaro_teleport
// its client had read (byte), by which the server turns a move made before a
// turn of the view (teleport.ts); the server runs each new move on its own,
// as QW's SV_RunCmd does (client_move.ts). The wide svc_spawnbaseline, svc_spawnstatic and
// svc_spawnstaticsound fields go as FitzQuake's *2 messages (42 to 44,
// ICARO_BASELINE_BITS), as QuakeSpasm does, and the particle effect messages
// are svcdp_precache, svcdp_pointparticles, svcdp_pointparticles1 and
// svcdp_trailparticles.
// Revision 10 adds the server's csprogs.dat identity to the hello: its
// Com_BlockChecksum and its size (two longs, 0 and 0 for none), which the client
// compares with the program it loads (program.ts).
// Revision 11 sends svcdp_csqcentities (58) to the clients that sent
// enablecsqc, with a short length after each update (CSQC_ENT_*, below), and
// takes clcfte_qcrequest (81), the client program's sendevent.
// Revision 12 adds ICARO_EXT_CSDOWNLOAD and ICARO_EXT_CSPROGS: a client that
// doesn't have the program the hello names asks for it, and the server answers
// with that file in chunks.
// Revision 13 adds ICARO_EXT_PACKET: the client program's sendpacket, a
// string for the server program's SV_ParseConnectionlessPacket.
// Revision 14 adds PF_NOPREDICT on svc_playerinfo and _movevars argument 16
// (the water drag to predict): the server moves players by pmove, and the
// client predicts with it unless told not to (stage 5 PR 6).
// Revision 15 corrects the numbers of svcdp_trailparticles (60),
// svcdp_pointparticles (61) and svcdp_pointparticles1 (62), which were 62, 60
// and 61 until then, and reads svc_skybox, svc_bf, svc_fog and Nehahra's
// svcdp_showpic and svcdp_hidepic (35, 36, 37, 40, 41) under PROTOCOL_ICARO.
// Revision 16 has no capability words: a client and a server of one revision
// agree on every feature. An entity's scale, think time, particle effects and
// pusher stop are fields of its packet entity delta (PE_SCALE and the bits
// after it) and of svc_playerinfo (PF_EXTEND's byte), and a static's go in
// svc_spawnstatic2 (B_SCALE, B_EMITEFFECT). The transport handshake carries
// this number too (framing.ts).
// Revision 17 sends a player's origin in svc_playerinfo as three floats, not
// 1/8 coordinates, and svc_clientdata's ammo and armour past 255 in FitzQuake's
// SU_*2 high bytes (they wrapped). A mission pack's weapon byte is 255 for no
// weapon, where it was missing.
// Revision 18 adds 16 bytes to the transport hello after the revision, the
// client's secret for the room, which names its place while a server holds it
// (sv_holdtime); a hello is exactly 22 bytes. The game stream is unchanged.
// Revision 19 turns the view by portal crossings (docs/wiki/netplay.md).
// svc_icaro_teleport numbers crossings as well as svc_setangle's
// turns: a crossing as a rotation, a quaternion, with the move that crossed;
// a set still as its Euler delta, which turns a late move exactly.
// Each move in a clc_move ends with a second byte after the turn it had seen:
// how many portal crossings its client had predicted and turned its view by
// that no turn it had seen stands for, which the server leaves out of the
// move's turn (teleport.ts).
// Revision 20 sends the server's baselines and statics as packet entity
// deltas from an empty state, in svc_icaro_baseline and svc_icaro_static, in
// place of svc_spawnbaseline2 and svc_spawnstatic2, so a field added to PE_*
// needs no new message.
// Revision 21 sends svc_playerinfo and the quake profile's svc_clientdata as
// deltas from the snapshot the client last acknowledged, the base the packet
// entities already use: svc_serversequence names its age, PF_* and SU_* bits
// say what differs from it (above), and a player not in a snapshot is gone.
// Revision 23 adds PE_COLORMOD and PF_COLORMOD: an entity's `.colormod` tint.
// Revision 24 adds PE_TAGINFO: the entity an entity is attached to.
// Revision 25 adds PF_SIZE: a player's box (the edict's mins and maxs), so
// the client predicts a player of any size with the hull the server moves it
// by (docs/wiki/netplay.md).
// Revision 26 raises MAX_CLIENTS to 24: svc_playerinfo slots go up to 23, so
// a client of revision 25 (16 slots) can't predict itself in a slot above 15.
// Revision 27 reads U_QC_CAMERA, the one fast update QuakeC writes by hand, in
// protocol 15's layout with Icaro's coordinates (clParseQcCamera).
export { ICARO_REVISION } from "../framing.ts";
/** The most moves one clc_move carries: QW's three (clSendCmd) */
export const CLC_MOVE_BACKUP = 3;
export const ICARO_HELLO_MARKER = 0;
// Ironwail protocol.h: FitzQuake's and RMQ's protocols. The client reads
// them for demos (parse/message.ts); the server never writes them.
export const PROTOCOL_FITZQUAKE = 666; //johnfitz -- added new protocol for fitzquake 0.85
export const PROTOCOL_RMQ = 999;

// from Quakespasm-Spiked and FTEQW: svc_serverinfo may name protocol
// extensions, each a mask, before the protocol number
export const PROTOCOL_FTE_PEXT1 = 0x58455446; // "FTEX"
export const PROTOCOL_FTE_PEXT2 = 0x32455446; // "FTE2"

// PROTOCOL_RMQ protocol flags: a long after the version in svc_serverinfo
export const PRFL_SHORTANGLE = 1 << 1;
export const PRFL_FLOATANGLE = 1 << 2;
export const PRFL_24BITCOORD = 1 << 3;
export const PRFL_FLOATCOORD = 1 << 4;
export const PRFL_EDICTSCALE = 1 << 5;
export const PRFL_ALPHASANITY = 1 << 6; // cleanup insanity with alpha
export const PRFL_INT32COORD = 1 << 7;
export const PRFL_MOREFLAGS = 1 << 31; // not supported

// if the high bit of the servercmd is set, the low bits are fast update flags:
export const U_MOREBITS = 1 << 0;
export const U_ORIGIN1 = 1 << 1;
export const U_ORIGIN2 = 1 << 2;
export const U_ORIGIN3 = 1 << 3;
export const U_ANGLE2 = 1 << 4;
export const U_NOLERP = 1 << 5; // don't interpolate movement
export const U_FRAME = 1 << 6;
export const U_SIGNAL = 1 << 7; // just differentiates from other updates

// svc_update can pass all of the fast update bits, plus more
export const U_ANGLE1 = 1 << 8;
export const U_ANGLE3 = 1 << 9;
export const U_MODEL = 1 << 10;
export const U_COLORMAP = 1 << 11;
export const U_SKIN = 1 << 12;
export const U_EFFECTS = 1 << 13;
export const U_LONGENTITY = 1 << 14;
/**
 * The fast update Hipnotic's ending writes (its QuakeC's UpdateCamera): an
 * entity's number as a short and its origin.
 */
export const U_QC_CAMERA = U_SIGNAL | U_MOREBITS | U_ORIGIN1 | U_ORIGIN2 |
  U_ORIGIN3 | U_LONGENTITY;
// Nehahra's, read only under protocol 15; 666 and 999 call the bit U_EXTEND1
export const U_TRANS = 1 << 15;
//johnfitz -- PROTOCOL_FITZQUAKE -- new bits (Ironwail protocol.h). Read only
// under 666 and 999; the engine sends no fast updates on Icaro's protocol.
export const U_EXTEND1 = 1 << 15;
export const U_ALPHA = 1 << 16; // 1 byte, uses ENTALPHA_ENCODE, not sent if equal to baseline
export const U_FRAME2 = 1 << 17; // 1 byte, this is .frame & 0xFF00 (second byte)
export const U_MODEL2 = 1 << 18; // 1 byte, this is .modelindex & 0xFF00 (second byte)
export const U_LERPFINISH = 1 << 19; // 1 byte, 0.0-1.0 maps to 0-255, not sent if exactly 0.1, this is ent->v.nextthink - sv.time, used for lerping
export const U_SCALE = 1 << 20; // 1 byte, for PROTOCOL_RMQ PRFL_EDICTSCALE
export const U_EXTEND2 = 1 << 23; // another byte to follow, future expansion

export const SU_VIEWHEIGHT = 1 << 0;
export const SU_IDEALPITCH = 1 << 1;
export const SU_PUNCH1 = 1 << 2;
export const SU_PUNCH2 = 1 << 3;
export const SU_PUNCH3 = 1 << 4;
export const SU_VELOCITY1 = 1 << 5;
export const SU_VELOCITY2 = 1 << 6;
export const SU_VELOCITY3 = 1 << 7;
// SU_AIMENT (1<<8) AVAILABLE BIT
export const SU_ITEMS = 1 << 9;
export const SU_ONGROUND = 1 << 10; // no data follows, the bit is it
export const SU_INWATER = 1 << 11; // no data follows, the bit is it
export const SU_WEAPONFRAME = 1 << 12;
export const SU_ARMOR = 1 << 13;
export const SU_WEAPON = 1 << 14;
// Ironwail (FitzQuake) protocol.h. Icaro sends only SU_EXTEND1, SU_EXTEND2,
// SU_WEAPONFRAME2 and SU_WEAPONALPHA: its weapon model is already a short (no
// SU_WEAPON2), and armor and ammo stay bytes (SU_ARMOR2 to SU_CELLS2, bits 16
// to 22, come only from 666 and 999 demos).
export const SU_EXTEND1 = 1 << 15; // another byte to follow
export const SU_WEAPON2 = 1 << 16; // 1 byte, this is .weaponmodel & 0xFF00 (second byte)
export const SU_ARMOR2 = 1 << 17; // 1 byte, this is .armorvalue & 0xFF00 (second byte)
export const SU_AMMO2 = 1 << 18; // 1 byte, this is .currentammo & 0xFF00 (second byte)
export const SU_SHELLS2 = 1 << 19; // 1 byte, this is .ammo_shells & 0xFF00 (second byte)
export const SU_NAILS2 = 1 << 20; // 1 byte, this is .ammo_nails & 0xFF00 (second byte)
export const SU_ROCKETS2 = 1 << 21; // 1 byte, this is .ammo_rockets & 0xFF00 (second byte)
export const SU_CELLS2 = 1 << 22; // 1 byte, this is .ammo_cells & 0xFF00 (second byte)
export const SU_EXTEND2 = 1 << 23; // another byte to follow
export const SU_WEAPONFRAME2 = 1 << 24; // 1 byte, this is .weaponframe & 0xFF00 (second byte)
export const SU_WEAPONALPHA = 1 << 25; // 1 byte, this is alpha for weaponmodel, uses ENTALPHA_ENCODE, not sent if ENTALPHA_DEFAULT
// The quake profile's svc_clientdata under PROTOCOL_ICARO (revision 21). The
// bits above keep their numbers but mean "differs from the base", the client
// data of the snapshot svc_serversequence names (from the defaults, 0 but
// DEFAULT_VIEWHEIGHT and ENTALPHA_DEFAULT, when there is none); SU_ONGROUND and
// SU_INWATER are the state. SU_WEAPONFRAME and SU_ARMOR carry a short, and
// the fields id always sent have bits of their own; the SU_*2 bytes are gone.
// The fields follow in bit order. The 15, 666 and 999 readers keep id's and
// FitzQuake's meaning.
export const SU_HEALTH = 1 << 8; // [short] (id's unused SU_AIMENT)
export const SU_AMMO = 1 << 16; // [short] .currentammo
export const SU_SHELLS = 1 << 17; // [short]
export const SU_NAILS = 1 << 18; // [short]
export const SU_ROCKETS = 1 << 19; // [short]
export const SU_CELLS = 1 << 20; // [short]
// [byte] .weapon (a mission pack's bit number, 255 for none)
export const SU_ACTIVEWEAPON = 1 << 21;
// [byte] the view model's alpha (ENTALPHA_ENCODE); FitzQuake's is bit 25
export const SU_ICARO_WEAPONALPHA = 1 << 22;
/** The SU_* bits the quake profile defines under PROTOCOL_ICARO */
export const SU_ICARO_KNOWN = 0x00FFFFFF;

// a sound with no channel is a local only sound
export const SND_VOLUME = 1 << 0; // a byte
export const SND_ATTENUATION = 1 << 1; // a byte
export const SND_LOOPING = 1 << 2; // a long
// Ironwail (FitzQuake) protocol.h
export const SND_LARGEENTITY = 1 << 3; // a short + byte (instead of just a short)
export const SND_LARGESOUND = 1 << 4; // a short soundindex (instead of a byte)

//johnfitz -- PROTOCOL_FITZQUAKE -- flags for entity baseline messages
// (svc_spawnbaseline2 and svc_spawnstatic2)
export const B_LARGEMODEL = 1 << 0; // modelindex is short instead of byte
export const B_LARGEFRAME = 1 << 1; // frame is short instead of byte
export const B_ALPHA = 1 << 2; // 1 byte, uses ENTALPHA_ENCODE, not sent if ENTALPHA_DEFAULT
export const B_SCALE = 1 << 3; // 1 byte, ENTSCALE_* (PROTOCOL_RMQ)

// defaults for clientinfo messages
export const DEFAULT_VIEWHEIGHT = 22;

export const DEFAULT_SOUND_PACKET_VOLUME = 255;
export const DEFAULT_SOUND_PACKET_ATTENUATION = 1.0;

// game types sent by serverinfo
// these determine which intermission screen plays
export const GAME_COOP = 0;
export const GAME_DEATHMATCH = 1;

// note that there are some defs.qc that mirror to these numbers
// also related to svcStrings[] in parse/message.ts

// server to client
export const svc_bad = 0;
export const svc_nop = 1;
export const svc_disconnect = 2;
export const svc_updatestat = 3; // [byte] [long]
export const svc_version = 4; // [long] server version
export const svc_setview = 5; // [short] entity number
export const svc_sound = 6; // <see code>
export const svc_time = 7; // [float] server time
export const svc_print = 8; // [string] null terminated string
export const svc_stufftext = 9; // [string] stuffed into client's console buffer
export const svc_setangle = 10; // [angle3] set the view angle to this absolute value
export const svc_serverinfo = 11; // [long] version ... [string]..[0]model cache [string]...[0]sounds cache
export const svc_lightstyle = 12; // [byte] [string]
export const svc_updatename = 13; // [byte] [string]
export const svc_updatefrags = 14; // [byte] [short]
export const svc_clientdata = 15; // <shortbits + data>
export const svc_stopsound = 16; // <see code>
export const svc_updatecolors = 17; // [byte] [byte]
export const svc_particle = 18; // [vec3] <variable>
export const svc_damage = 19;
export const svc_spawnstatic = 20;
// svc_spawnbinary = 21
export const svc_spawnbaseline = 22;
export const svc_temp_entity = 23;
export const svc_setpause = 24; // [byte] on / off
export const svc_signonnum = 25; // [byte] used for the signon sequence
export const svc_centerprint = 26; // [string] to put in center of the screen
export const svc_killedmonster = 27;
export const svc_foundsecret = 28;
export const svc_spawnstaticsound = 29; // [coord3] [byte] samp [byte] vol [byte] aten
export const svc_intermission = 30; // [string] music
export const svc_finale = 31; // [string] music [string] text
export const svc_cdtrack = 32; // [byte] track [byte] looptrack
export const svc_sellscreen = 33;
export const svc_cutscene = 34;
// DarkPlaces' numbers, which Nehahra sends. The client parses and drops them
// (Quakespasm-Spiked cl_parse.c CL_ParseServerMessage).
export const svcdp_showpic = 35; // [string] slot [string] pic [byte] x [byte] y
export const svcdp_hidepic = 36; // [string] slot
// [short] kind << 14 | index [string] name; kind 0 model, 1 particle, 2 sound
export const svcdp_precache = 54;
// DP particle effects (DarkPlaces protocol.h, FTE and Quakespasm-Spiked alike):
// 60 starts with a [short] entity, then a [short] effect, start and end points;
// 61 is a [short] effect, org, vel and a [short] count; 62 is a [short] effect
// and org, as 61 with no velocity and a count of 1.
export const svcdp_trailparticles = 60;
export const svcdp_pointparticles = 61;
export const svcdp_pointparticles1 = 62;
//johnfitz -- PROTOCOL_FITZQUAKE -- new server messages (Ironwail
// protocol.h). The client reads them all under every protocol, PROTOCOL_ICARO
// included. 37, 40 and 41 are for mods that write them by hand; the server
// sends none of them itself.
export const svc_skybox = 37; // [string] name
export const svc_bf = 40; // no data
export const svc_fog = 41; // [byte] density [byte] red [byte] green [byte] blue [short] time (hundredths)
// The server sends 44, for a static sound. 42 and 43 the client only reads, in
// demos and from QuakeC that writes them.
export const svc_spawnbaseline2 = 42; // support for large modelindex, large framenum, alpha, using flags
export const svc_spawnstatic2 = 43; // support for large modelindex, large framenum, alpha, using flags
export const svc_spawnstaticsound2 = 44; // [coord3] [short] samp [byte] vol [byte] aten
// 2021 re-release: [string] id. The re-release QuakeC writes it with
// WriteByte/WriteString (on every secret, at intermissions and on some
// kills), so the server only passes it through. Ironwail protocol.h; it
// shares its number with DP's svcdp_effect.
export const svc_achievement = 52;
// Ironwail (2021 re-release): [byte] field_mask [byte] sound_num. 56 is the
// number Ironwail and the re-release use; it is free in this protocol.
export const svc_localsound = 56;

// FTE's protocol extensions, which Quakespasm-Spiked writes into its demos
// (protocol.h). The client reads them (fte.ts); Icaro never offers them to
// a server and never sends them.
/** svc_serverinfo prefixes, each followed by a long of PEXT* bits */
export const PEXT1_HLBSP = 0x00000200;
export const PEXT1_Q2BSP = 0x00020000;
export const PEXT1_Q3BSP = 0x00040000;
export const PEXT1_CSQC = 0x40000000;
export const PEXT2_PRYDONCURSOR = 0x00000001;
export const PEXT2_VOICECHAT = 0x00000002;
export const PEXT2_SETANGLEDELTA = 0x00000004;
export const PEXT2_REPLACEMENTDELTAS = 0x00000008;
export const PEXT2_MAXPLAYERS = 0x00000010;
export const PEXT2_PREDINFO = 0x00000020;
export const PEXT2_NEWSIZEENCODING = 0x00000040;
export const PEXT2_INFOBLOBS = 0x00000080;
// FTE's server to client messages
export const svcfte_spawnstatic2 = 21;
export const svcdp_updatestatbyte = 51;
export const svcdp_csqcentities = 58;
/**
 * svcdp_csqcentities is a list of entries ended by a short 0. Each opens with
 * a short, the entity number and the bits below. A remove (CSQC_ENT_REMOVE)
 * is only that. An update has, after the number, a short length and that many
 * bytes: what the program's SendEntity wrote, which only CSQC_Ent_Update reads
 * (revision 11 and later; Quakespasm-Spiked's form has no length).
 * @see Quakespasm-Spiked Quake/sv_main.c SVFTE_WriteCSQCEntitiesToClient
 */
export const CSQC_ENT_REMOVE = 0x8000;
/** The number's 14 low bits are in the short, and its higher bits in a byte after it */
export const CSQC_ENT_LONG = 0x4000;
/** The largest length of one update, the length being a short */
export const CSQC_ENT_MAX_BYTES = 0xffff;
export const svcfte_spawnbaseline2 = 66;
export const svcfte_updatestatstring = 78;
export const svcfte_updatestatfloat = 79;
export const svcfte_cgamepacket = 83;
export const svcfte_voicechat = 84;
export const svcfte_setangledelta = 85;
export const svcfte_updateentities = 86;
// entity delta bits (svcfte_updateentities and the baselines)
export const UF_FRAME = 1 << 0;
export const UF_ORIGINXY = 1 << 1;
export const UF_ORIGINZ = 1 << 2;
export const UF_ANGLESXZ = 1 << 3;
export const UF_ANGLESY = 1 << 4;
export const UF_EFFECTS = 1 << 5;
export const UF_PREDINFO = 1 << 6;
export const UF_EXTEND1 = 1 << 7;
export const UF_RESET = 1 << 8;
export const UF_16BIT = 1 << 9;
export const UF_MODEL = 1 << 10;
export const UF_SKIN = 1 << 11;
export const UF_COLORMAP = 1 << 12;
export const UF_SOLID = 1 << 13;
export const UF_FLAGS = 1 << 14;
export const UF_EXTEND2 = 1 << 15;
export const UF_ALPHA = 1 << 16;
export const UF_SCALE = 1 << 17;
export const UF_BONEDATA = 1 << 18;
export const UF_DRAWFLAGS = 1 << 19;
export const UF_TAGINFO = 1 << 20;
export const UF_LIGHT = 1 << 21;
export const UF_TRAILEFFECT = 1 << 22;
export const UF_EXTEND3 = 1 << 23;
export const UF_COLORMOD = 1 << 24;
export const UF_GLOW = 1 << 25;
export const UF_FATNESS = 1 << 26;
export const UF_MODELINDEX2 = 1 << 27;
export const UF_GRAVITYDIR = 1 << 28;
export const UF_EFFECTS2 = 1 << 29;
export const UF_UNUSED2 = 1 << 30;
export const UF_UNUSED1 = 1 << 31;
// UF_PREDINFO's own bits; without PEXT2_PREDINFO the last is a weapon frame
export const UFP_FORWARD = 1 << 0;
export const UFP_SIDE = 1 << 1;
export const UFP_UP = 1 << 2;
export const UFP_MOVETYPE = 1 << 3;
export const UFP_VELOCITYXY = 1 << 4;
export const UFP_VELOCITYZ = 1 << 5;
export const UFP_MSEC = 1 << 6;
export const UFP_VIEWANGLE = 1 << 7;
// entity_state_t.eflags
export const EFLAGS_STEP = 1;
export const EFLAGS_ONGROUND = 128;
// svc_sound's FTE bits, beside SND_VOLUME and the FitzQuake ones. The velocity
// bit is the first of the number that follows SND_FTE_MOREFLAGS (bit 8).
export const SND_FTE_MOREFLAGS = 1 << 2;
export const SND_DP_PITCH = 1 << 5;
export const SND_FTE_TIMEOFS = 1 << 6;
export const SND_FTE_PITCHADJ = 1 << 7;
export const SND_FTE_VELOCITY = 1 << 8;

// client to server
export const clc_bad = 0;
export const clc_nop = 1;
export const clc_disconnect = 2;
// [float time] [byte count] and that many moves (ICARO_REVISION, above)
export const clc_move = 3;
export const clc_stringcmd = 4; // [string] message
/**
 * The client program's sendevent (game layer, revision 11): up to seven
 * arguments, each a type byte (ev_string, ev_float, ev_vector, ev_entity,
 * ev_ext_integer or QCREQUEST_UINT32) and its value (a string, a float, three
 * floats, a short entity number, a long), then a byte 0 and the event's name
 * as a string. The server runs the function CSEv_<name>_<one letter a
 * type: s f v e i u> (CSEv_<name> with none) with the client's player as self.
 * @see Quakespasm-Spiked Quake/sv_user.c SV_ReadQCRequest
 */
export const clcfte_qcrequest = 81;
/** The most arguments a sendevent has */
export const QCREQUEST_ARGS = 7;
/** Quakespasm-Spiked's ev_ext_uint32, a type byte only: this VM has no such type */
export const QCREQUEST_UINT32 = 9;

// Icaro's engine layer (docs/wiki/net.md, "Two layers"): svcs and
// clcs 96 to 127 are Icaro's own, the same for every game profile. 0 to 95
// belong to the game, since QuakeC writes them by hand. 96 to 126 carry no
// length, so the client must know each one a revision sends; 127 is the
// length-prefixed escape.

// QuakeWorld-style player info (svc_playerinfo)
// Used for client-side prediction of other players. Revision 0 used 42,
// which is FitzQuake's svc_spawnbaseline2.
export const svc_playerinfo = 96;

// An entity's baseline, and a static entity, as a packet entity delta from an
// empty state (FTEQW sv_ents.c SVFTE_EmitBaseline), in the signon
export const svc_icaro_baseline = 100; // [short] entity, then the delta
export const svc_icaro_static = 101; // the delta
// stopsound()'s own message: [short] entity, [byte] channel, as svc_sound's
// SND_LARGEENTITY form starts a sound. NetQuake's 16 (a packed short) is left
// as QuakeC writes it with WriteShort.
export const svc_icaro_stopsound = 105;

// playerinfo flags from server (revision 21). The header is the svc, the
// slot, a short of bits, PF_EXTEND's byte of bits 16 to 23 and PF_EXTEND2's
// of bits 24 to 31; the fields follow in bit order. A delta bit says the field
// differs from the player's state in the snapshot svc_serversequence names
// (from the default state below when the player wasn't in it, or there is
// none), and its value follows. A value bit is the state in every message, as
// SU_ONGROUND is: PF_MSEC and PF_TELEPORT carry a byte while they are nonzero.
// QW's bits mean "not the default"; their names stay, their numbers don't.
export const PF_ORIGIN1 = 1 << 0; // delta: [float] origin[0]
export const PF_ORIGIN2 = 1 << 1; // delta: [float] origin[1]
export const PF_ORIGIN3 = 1 << 2; // delta: [float] origin[2]
export const PF_FRAME = 1 << 3; // delta: [short] frame (QW: always a byte)
// delta: the usercmd, CM_* bits against the base's (other players only)
export const PF_COMMAND = 1 << 4;
// value: [byte] how old the state is, in ms, while nonzero (other players)
export const PF_MSEC = 1 << 5;
export const PF_VELOCITY1 = 1 << 6; // delta: [short]
export const PF_VELOCITY2 = 1 << 7; // delta: [short]
export const PF_VELOCITY3 = 1 << 8; // delta: [short]
export const PF_WEAPONFRAME = 1 << 9; // delta: [short] (the receiver only)
export const PF_DEAD = 1 << 10; // value: don't block movement any more
export const PF_EFFECTS = 1 << 11; // delta: [long]
export const PF_MODEL = 1 << 12; // delta: [short] (default: the player model)
export const PF_SKINNUM = 1 << 13; // delta: [byte]
// Not in QW: delta: [byte] the player's alpha (ENTALPHA_ENCODE, default
// ENTALPHA_DEFAULT). Ironwail sends player entities with U_ALPHA.
export const PF_ALPHA = 1 << 14;
// Not in QW: a byte of PF_* bits 16 to 23 follows the flags short
export const PF_EXTEND = 1 << 15;
export const PF_GIB = 1 << 16; // value: offset the view height differently
// Not in QW: value: the receiver's NQ movetype, for prediction
export const PF_FLY = 1 << 17; // MOVETYPE_FLY
export const PF_NOCLIP = 1 << 18; // MOVETYPE_NOCLIP
// Not in QW: value: the server doesn't move this player by pmove, or not as
// the client can (SV_PlayerPhysics, .customphysics, a pause, a hull or
// movetype it doesn't predict), so the client takes the server's position and
// does not extrapolate it (every player's entry)
export const PF_NOPREDICT = 1 << 19;
// Not in QW: value: [byte] ent->v.teleport_time - sv.time in 10 ms units
// (the receiver only), for the teleporter back-move lock and waterjump
export const PF_TELEPORT = 1 << 20;
// delta: [byte] the player's scale (ENTSCALE_ENCODE, default ENTSCALE_DEFAULT)
export const PF_SCALE = 1 << 21;
// delta: [short] the moment of the player's next think, as PE_LERPFINISH's
export const PF_LERPFINISH = 1 << 22;
// a byte of PF_* bits 24 to 31 follows PF_EXTEND's (which is then set too)
export const PF_EXTEND2 = 1 << 23;
// delta: [short] .traileffectnum and [short] .emiteffectnum, the numbers
// svcdp_precache names
export const PF_TRAILEFFECT = 1 << 24;
export const PF_EMITEFFECT = 1 << 25;
// delta: [byte] x 3 the player's `.colormod`, as PE_COLORMOD's (default 0)
export const PF_COLORMOD = 1 << 26;
// delta: [float] x6 the player's mins then maxs, as the edict has them; the
// standard box (-16 -16 -24, 16 16 32) is the default, so only a player of
// another size sends it, and only when it changes (revision 25)
export const PF_SIZE = 1 << 27;
// Bits 28 to 30 are free; 31 is kept for a third byte of bits (rule 7)
/** The PF_* bits this revision defines */
export const PF_KNOWN = 0x0FFFFFFF;
/** The value bits: the player's state in every message they are in */
export const PF_STATE = PF_DEAD | PF_GIB | PF_FLY | PF_NOCLIP | PF_NOPREDICT |
  PF_TELEPORT;

// command move bits (for delta compression of Usercmd)
export const CM_ANGLE1 = 1 << 0;
export const CM_ANGLE3 = 1 << 1;
export const CM_FORWARD = 1 << 2;
export const CM_SIDE = 1 << 3;
export const CM_UP = 1 << 4;
export const CM_BUTTONS = 1 << 5;
export const CM_IMPULSE = 1 << 6;
export const CM_ANGLE2 = 1 << 7;

// QW-style delta compression for packet entities
// Ported from: QW/client/protocol.h
//
// Deliberate deviation from QW's layout (and from this port's earlier one,
// which packed a 10-bit entity number and 6 flags into the first short):
// each entry starts with a short holding the entity number in its low 15
// bits (MAX_EDICTS 32000) and PE_REMOVE in bit 15. 0 ends the list. Unless
// PE_REMOVE is set, a byte of PE_* bits follows, and a second byte when
// PE_MOREBITS is set in the first.

// Revision 0 used 47 to 49, the 2021 rerelease's svc_updatesocial,
// svc_updateplinfo and svc_rawprint.
export const svc_packetentities = 97; // [...]
export const svc_deltapacketentities = 98; // [...]
// [long] the server's sequence for this snapshot, then (revision 21) [byte]
// the age of the snapshot its players, client data and packet entities are
// deltas from: 0 for none, else 1 to PE_UPDATE_BACKUP - 2 (the snapshot
// sequence - age, which the client acknowledged with clc_delta)
export const svc_serversequence = 99;
// Revision 3. [short] the low 16 bits of the sequence of the newest clc_move
// the server has read, as QW/client/net_chan.c acknowledges a sequence
export const svc_moveack = 102;
// Revision 4. [byte] snapshots the server held back for this client since the
// last one it sent: QuakeWorld's svc_chokecount (QW/server/sv_send.c), under
// an Icaro number, since 42 is FitzQuake's svc_spawnbaseline2
export const svc_chokecount = 103;
// Revision 9, laid out as revision 19 sends it. The turns of the player's
// view (svc_setangle, or a portal crossing) the client hasn't seen: [byte]
// the newest one's number, [byte] how many follow, the newest ones, and each,
// oldest first: [byte] TURN_SET or TURN_PORTAL (sim/teleport_turn.ts), then
// for a TURN_SET [float] x 3 its Euler delta and [angle] x 3 the view angles
// it set, as svc_setangle writes them, and for a TURN_PORTAL [short] the
// sequence of the move that crossed and [float] x 4 its rotation (a
// quaternion, x y z w). Sent in
// every datagram until the client's moves carry the newest number
// (teleport.ts).
export const svc_icaro_teleport = 104;
/**
 * Turns remembered: a move more turns behind than this isn't turned, on
 * either side. A power of two that divides 256.
 */
export const TELEPORT_RING = 64;
/** The most turns one svc_icaro_teleport carries (revision 19) */
export const TELEPORT_WRITE_MAX = 8;

// [short id] [short length] [length bytes]: an extension. id and
// length are unsigned. Ids 0x0000 to 0x7fff are the engine's, 0x8000 to
// 0xffff the game profile's. A reader that doesn't know the id skips
// length bytes; one that knows it skips
// whatever its handler left of length, so an extension can grow at its end.
export const svc_icaro_ext = 127;
export const ICARO_EXT_HEADER_BYTES = 1 + 2 + 2;

// svc_icaro_ext ids (docs/wiki/net.md, "The escape message").
// ICARO_EXT_CSDOWNLOAD (clc_icaro_ext, revision 12): [long hash] [long size],
// the csprogs.dat identity the hello gave. It asks for that file and no other:
// the server sends it only when both match the program it spawned with.
export const ICARO_EXT_CSDOWNLOAD = 0x0006;
// ICARO_EXT_CSPROGS (svc_icaro_ext, revision 12): [long offset] and the bytes
// of the file from there, in order. An offset of CSPROGS_REFUSED, with no
// bytes, says the server won't send it.
export const ICARO_EXT_CSPROGS = 0x0006;
export const CSPROGS_REFUSED = 0xffffffff;
// ICARO_EXT_PACKET (clc_icaro_ext, revision 13): the bytes of one packet, at
// most ICARO_PACKET_MAX. The client program's sendpacket is FTE's out-of-band
// UDP packet to the server it is connected to; here it rides the game
// connection, and the server hands it to SV_ParseConnectionlessPacket.
export const ICARO_EXT_PACKET = 0x0007;
/** The longest packet: a QC temp string, with its NUL, is 1024 (PR 25) */
export const ICARO_PACKET_MAX = 1023;
/** The packets a client may send a second, and how many at once (PR 25) */
export const ICARO_PACKET_RATE = 10;
export const ICARO_PACKET_BURST = 10;
/** The most bytes of a csprogs.dat sent or accepted (8 MB, PR 21) */
export const CSPROGS_MAX_BYTES = 8 * 1024 * 1024;
/** The bytes of csprogs.dat in one ICARO_EXT_CSPROGS */
export const CSPROGS_CHUNK_BYTES = 4096;

// [byte] sequence number, requests delta compression. QW's clc_delta is 5;
// Icaro's is in the engine layer, one rule for both directions.
export const clc_delta = 96;
// Same layout and skip rule as svc_icaro_ext
export const clc_icaro_ext = 127;

// Entity number: the low 15 bits of the first short
export const PE_ENT_BITS = 15;
export const PE_ENT_MASK = (1 << PE_ENT_BITS) - 1; // 0x7FFF
export const PE_REMOVE = 1 << 15; // REMOVE this entity, don't add it

// The first byte of bits
export const PE_ORIGIN1 = 1 << 0;
export const PE_ORIGIN2 = 1 << 1;
export const PE_ORIGIN3 = 1 << 2;
export const PE_ANGLE1 = 1 << 3;
export const PE_ANGLE2 = 1 << 4;
export const PE_ANGLE3 = 1 << 5;
export const PE_FRAME = 1 << 6;
export const PE_MOREBITS = 1 << 7;

// The second byte, read when PE_MOREBITS is set
export const PE_MODEL = 1 << 8; // [short] modelindex
export const PE_COLORMAP = 1 << 9;
export const PE_SKIN = 1 << 10;
export const PE_EFFECTS = 1 << 11;
// PE_SOLID: the entity's prediction info changed. QW sends it, without a
// payload, on every update of a solid entity. Here it is delta'd like the
// other fields: it is set only when the PS_* byte or the box differs from
// the state being delta'd from, and it is followed, after the angles, by
// the PS_* byte and, if PS_BOX is set, the box as 6 coords (mins, maxs).
export const PE_SOLID = 1 << 12;
// [byte] entity alpha, ENTALPHA_ENCODE (Ironwail's U_ALPHA), sent last
export const PE_ALPHA = 1 << 13;
// [byte] frame & 0xFF00 (Ironwail's U_FRAME2), sent after PE_ALPHA. Only
// with PE_FRAME, which carries the low byte.
export const PE_FRAME2 = 1 << 14;

// PE_EXTEND2: a third byte of bits, 16 to 23, follows the second, which is
// read when PE_MOREBITS is set; the server sets both whenever it sends the
// third. The fields come after PE_FRAME2's, in this order. The server sends a
// field only when it differs from the state the delta starts from (the
// client's last acknowledged snapshot, or the baseline), so one that doesn't
// change costs nothing. Bit 23 is reserved: a client that meets one
// ends the connection instead of misreading the entry.
export const PE_EXTEND2 = 1 << 15;
// [byte] the entity's scale (ENTSCALE_ENCODE, QuakeSpasm's U_SCALE)
export const PE_SCALE = 1 << 16;
// [short] the moment of the entity's next think, when it isn't 0.1 s from the
// last (QuakeSpasm's U_LERPFINISH), as a moment (momentToWire). 0 for none
export const PE_LERPFINISH = 1 << 17;
// [short] .traileffectnum (Quakespasm-Spiked's UF_TRAILEFFECT), the number
// svcdp_precache names
export const PE_TRAILEFFECT = 1 << 18;
// [short] .emiteffectnum (Quakespasm-Spiked's UF_EMITEFFECT)
export const PE_EMITEFFECT = 1 << 19;
// [short] the pusher's stop: PUSHSTOP_NONE, PUSHSTOP_STILL, PUSHSTOP_UNCAPPED
// or the moment it stops moving at (momentToWire), see below
export const PE_PUSHSTOP = 1 << 20;
// [byte] x 3: the entity's `.colormod` tint, red, green and blue, 32 for 1.0
// (Quakespasm-Spiked's UF_COLORMOD, whose default of 32 32 32 is 0 0 0 here,
// so an untinted entity costs nothing). See colormodEncode.
export const PE_COLORMOD = 1 << 21;
// [short] [byte] the entity `.tag_entity` names (0 for none) and its
// `.tag_index` (Quakespasm-Spiked's UF_TAGINFO, with a 16-bit entity number):
// `setattachment`. The client draws the entity at its `origin` and `angles`
// as an offset from that entity's, whichever that is drawn as. The tag index
// is sent but no model has tags to look up (see `clAttachEntities`).
export const PE_TAGINFO = 1 << 22;
/** The bits of the third byte this revision defines */
export const PE_EXTEND2_KNOWN = PE_SCALE | PE_LERPFINISH | PE_TRAILEFFECT |
  PE_EMITEFFECT | PE_PUSHSTOP | PE_COLORMOD | PE_TAGINFO;

// PE_PUSHSTOP's values. It tells prediction where a lift or a door stops. The
// server sends it for MOVETYPE_PUSH entities (svPushStopWire, pusher_stop.ts)
// and the client reads it as clPusherStopTime.
/** An entity that isn't a pusher the server has seen move: extrapolate it */
export const PUSHSTOP_NONE = 0;
/** A pusher that isn't moving now (it was, or it is waiting): still */
export const PUSHSTOP_STILL = 1;
/**
 * A pusher whose last think left it moving, as it was moving before (a
 * rerelease func_bob, a train that turns at a corner without a wait), or one
 * that stops more than PUSHSTOP_HORIZON_MS from now: its think needn't stop it
 */
export const PUSHSTOP_UNCAPPED = 2;
/** Any other value is the moment the pusher stops moving at, momentToWire */
export const PUSHSTOP_HORIZON_MS = 32767;

// A moment in server time, such as the time of an entity's next think, goes in
// a short as its milliseconds modulo 65536 (a wire value of 0 and, for
// PE_PUSHSTOP, 1 and 2 mean something else, so a moment that would land on
// one of them is moved up to 3: 3 ms at most). The value is the same in every snapshot for as long as the moment is,
// whatever the server time is, so it is sent once and not again. The reader
// puts it in the window of 65.5 s round the server time of the message it is
// read in (momentFromWire), which holds every think (a second at most) and
// every stop (PUSHSTOP_HORIZON_MS) with room to spare. A millisecond is
// finer than the 1/255 s of U_LERPFINISH's byte, and the client's times come
// out within a millisecond of what it computed before.
/** momentToWire's mask */
export const MOMENT_MASK = 0xffff;

/** A server time in seconds as a moment's wire value, 3 to 65535 */
export function momentToWire(seconds: number): number {
  const wire = Math.round(seconds * 1000) & MOMENT_MASK;
  return wire < 3 ? 3 : wire;
}

/** The server time in seconds a wire value names, nearest to `now` (seconds) */
export function momentFromWire(wire: number, now: number): number {
  const base = Math.round(now * 1000);
  let ahead = (wire - base) & MOMENT_MASK;
  if (ahead >= 0x8000) ahead -= 0x10000;
  return (base + ahead) / 1000;
}

// PS_* bits: the byte that follows PE_SOLID (EntityState.solid)
export const PS_BSP = 1 << 0; // collide with the entity's brush model hull
export const PS_BOX = 1 << 1; // collide with the box that follows
export const PS_NOLERP = 1 << 2; // MOVETYPE_STEP: don't interpolate (NQ U_NOLERP)

// Packet entities constants
// NetQuake has no entity count cap, only the datagram size, so the cap is
// the edict limit (MAX_EDICTS in limits.ts) and never binds: entity
// numbers are below it and the world and players are not in the packet.
// The frame arrays grow on demand (PacketEntities).
export const MAX_PACKET_ENTITIES = 32000; // MAX_EDICTS
export const PE_UPDATE_BACKUP = 64; // must be power of 2
export const PE_UPDATE_MASK = PE_UPDATE_BACKUP - 1;
/**
 * Not in C: the most snapshot intervals a client draws other players behind
 * the server's clock (lerp.ts caps cl_interp_ratio at it), and so the
 * furthest back the server rewinds its shots past the newest snapshot it has
 * (antilag.ts svAntilagClampViewtime).
 */
export const CL_INTERP_RATIO_MAX = 4;

// The temp entity events the engine's builtins send: id's, then DarkPlaces'
// (the rest are in games/shared/protocol.ts)
export const TE_SPIKE = 0;
export const TE_SUPERSPIKE = 1;
export const TE_GUNSHOT = 2;
export const TE_EXPLOSION = 3;
export const TE_TAREXPLOSION = 4;
export const TE_LIGHTNING1 = 5;
export const TE_LIGHTNING2 = 6;
export const TE_WIZSPIKE = 7;
export const TE_KNIGHTSPIKE = 8;
export const TE_LIGHTNING3 = 9;
export const TE_LAVASPLASH = 10;
export const TE_TELEPORT = 11;
export const TE_EXPLOSION2 = 12;
export const TE_BEAM = 13;
export const TEDP_SPARK = 51;
export const TEDP_BLOODSHOWER = 52;
export const TEDP_EXPLOSIONRGB = 53;
export const TEDP_PARTICLECUBE = 54;
export const TEDP_PARTICLERAIN = 55;
export const TEDP_PARTICLESNOW = 56;
export const TEDP_SMALLFLASH = 72;
export const TEDP_CUSTOMFLASH = 73;
