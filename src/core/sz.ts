/**
 * Compatibility facade re-exporting core buffer, linked-list, parser, path,
 * and word-wrap primitives from `src/core/common/`.
 *
 * Origin: WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

export {
  COM_HostError,
  COM_SetHostError,
  SizeBuf,
  sizebuf_t,
  type SizeBufLike,
  type SizeBufOptions,
  SZ_Alloc,
  SZ_Clear,
  SZ_GetSpace,
  SZ_Print,
  SZ_Write,
} from "./common/sizebuf.ts";

export {
  ClearLink,
  InsertLinkAfter,
  InsertLinkBefore,
  link_t,
  RemoveLink,
} from "./common/link.ts";

export {
  COM_Parse,
  ComParser,
  type ComTokenScan,
  type parse_state_t,
  Q_atof,
  Q_atoi,
  q_isspace,
  Q_SkipSpace,
  scanComToken,
} from "./common/parse.ts";

export {
  COM_DefaultExtension,
  COM_FileBase,
  COM_FileExtension,
  COM_SkipPath,
  COM_StripExtension,
} from "./common/path.ts";

export {
  COM_AdvanceLineWrapped,
  COM_WordLength,
  COM_WordWrap,
} from "./common/wordwrap.ts";
