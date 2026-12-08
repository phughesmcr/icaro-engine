/**
 * Compatibility facade re-exporting core buffer, linked-list, parser, path,
 * and word-wrap primitives from `src/core/common/`.
 *
 * Origin: WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

import { parse_state, type parse_state_t } from "./parse_state.ts";
import { COM_Parse as parseComToken } from "./parse.ts";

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
} from "./sizebuf.ts";

export {
  ClearLink,
  InsertLinkAfter,
  InsertLinkBefore,
  link_t,
  RemoveLink,
} from "./link.ts";

export {
  ComParser,
  type parse_state_t,
  Q_atof,
  Q_atoi,
  q_isspace,
  Q_SkipSpace,
} from "./parse.ts";

/**
 * Parses one token out of `data` into `state.com_token` (defaulting to ambient
 * `parse_state`) and returns the remaining unparsed tail, or `null` at EOF.
 */
export function COM_Parse(
  data: string | null | undefined,
  state: parse_state_t = parse_state,
): string | null {
  return parseComToken(data, state);
}

export {
  COM_DefaultExtension,
  COM_FileBase,
  COM_FileExtension,
  COM_SkipPath,
  COM_StripExtension,
} from "./path.ts";

export {
  COM_AdvanceLineWrapped,
  COM_WordLength,
  COM_WordWrap,
} from "./wordwrap.ts";
