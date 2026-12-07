/**
 * Printf-style formatter (`sprintf`) for console output (`Con_Printf` /
 * `Con_DPrintf`).
 *
 * Origin: Icaro; WinQuake/console.c
 *
 * @module
 */

/**
 * Formats a Quake printf-style format string supporting flags (-, +, 0, space,
 * #), width, precision, and %s, %d, %i, %f, %u, %x, %X, %c, %% specifiers.
 */
export function sprintf(fmt: string, ...args: unknown[]): string {
  if (typeof fmt !== "string") return String(fmt);

  const len = fmt.length;
  let result = "";
  let litStart = 0;
  let argIdx = 0;
  let i = 0;

  while (i < len) {
    if (fmt.charCodeAt(i) === 37 && i + 1 < len) { // '%'
      if (i > litStart) {
        result += fmt.slice(litStart, i);
      }
      i++;

      // Parse flags: -, +, 0, space, #
      let leftAlign = false;
      let zeroPad = false;
      let plusSign = false;
      let spaceSign = false;

      let parsing = true;
      while (i < len && parsing) {
        switch (fmt.charCodeAt(i)) {
          case 45: // '-'
            leftAlign = true;
            i++;
            break;
          case 48: // '0'
            zeroPad = true;
            i++;
            break;
          case 43: // '+'
            plusSign = true;
            i++;
            break;
          case 32: // ' '
            spaceSign = true;
            i++;
            break;
          case 35: // '#'
            i++;
            break; // ignore # flag
          default:
            parsing = false;
            break;
        }
      }

      // Parse width
      let width = 0;
      while (i < len) {
        const ch = fmt.charCodeAt(i);
        if (ch < 48 || ch > 57) break;
        width = width * 10 + (ch - 48);
        i++;
      }

      // Parse precision
      let precision = -1;
      if (i < len && fmt.charCodeAt(i) === 46) { // '.'
        i++;
        precision = 0;
        while (i < len) {
          const ch = fmt.charCodeAt(i);
          if (ch < 48 || ch > 57) break;
          precision = precision * 10 + (ch - 48);
          i++;
        }
      }

      // Parse conversion specifier
      let str = "";
      if (i < len) {
        const spec = fmt.charCodeAt(i);
        switch (spec) {
          case 115: { // 's'
            const val = args[argIdx++];
            str = val !== null && val !== undefined ? String(val) : "";
            if (precision >= 0 && str.length > precision) {
              str = str.substring(0, precision);
            }
            break;
          }
          case 100: // 'd'
          case 105: { // 'i'
            // C converts to int, which truncates toward zero
            const val = args[argIdx++];
            const num = Math.trunc(Number(val));
            const n = Number.isNaN(num) ? 0 : num;
            str = String(Math.abs(n));
            if (n < 0) str = "-" + str;
            else if (plusSign) str = "+" + str;
            else if (spaceSign) str = " " + str;
            break;
          }
          case 102: { // 'f'
            const val = args[argIdx++];
            const num = Number(val);
            const n = Number.isNaN(num) ? 0.0 : num;
            const prec = precision >= 0 ? precision : 6;
            str = n.toFixed(prec);
            if (plusSign && n >= 0) str = "+" + str;
            else if (spaceSign && n >= 0) str = " " + str;
            break;
          }
          case 117: // 'u'
          case 120: // 'x'
          case 88: { // 'X'
            // unsigned 32-bit, as the C int argument is reinterpreted
            const val = args[argIdx++];
            const num = Math.trunc(Number(val));
            const n = Number.isNaN(num) ? 0 : (num >>> 0);
            if (spec === 117) {
              str = String(n);
            } else if (spec === 120) {
              str = n.toString(16);
            } else {
              str = n.toString(16).toUpperCase();
            }
            break;
          }
          case 99: { // 'c'
            const val = args[argIdx++];
            str = String.fromCharCode(
              val !== null && val !== undefined ? Number(val) : 0,
            );
            break;
          }
          case 37: // '%'
            str = "%";
            break;
          default:
            str = fmt[i];
            break;
        }
        i++;
      }

      // Apply width padding
      if (width > 0 && str.length < width) {
        const padChar = zeroPad && !leftAlign ? "0" : " ";
        const padLen = width - str.length;
        const padding = padChar.repeat(padLen);
        if (leftAlign) {
          str = str + padding;
        } else {
          // For zero-padded negative numbers, put '-' before zeros
          if (zeroPad && str.length > 0 && str.charCodeAt(0) === 45) {
            str = "-" + padding + str.substring(1);
          } else {
            str = padding + str;
          }
        }
      }

      result += str;
      litStart = i;
    } else {
      i++;
    }
  }

  if (litStart === 0) return fmt;
  if (litStart < len) {
    result += fmt.slice(litStart);
  }
  return result;
}
