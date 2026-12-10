/**
 * Path manipulation utilities (`comSkipPath`, `comStripExtension`,
 * `comFileExtension`, `comFileBase`, `comDefaultExtension`).
 *
 * Origin: WinQuake/common.c; QuakeSpasm Quake/common.c
 *
 * @module
 */

/**
 * Returns the filename component of `pathname` after the final `/`.
 * @see WinQuake/common.c COM_SkipPath
 */
export function comSkipPath(pathname: string): string {
  const slash = pathname.lastIndexOf("/");
  return slash === -1 ? pathname : pathname.substring(slash + 1);
}

/**
 * Returns `path` without its final `.ext`, or unchanged if its filename has
 * none. A leading dot is no extension.
 * @see QuakeSpasm Quake/common.c COM_StripExtension
 * @see WinQuake/common.c COM_StripExtension
 */
export function comStripExtension(path: string): string {
  let i = path.length - 1;
  while (i > 0 && path[i] !== ".") {
    i--;
    if (path[i] === "/" || path[i] === "\\") return path;
  }
  return i > 0 ? path.substring(0, i) : path;
}

/**
 * Returns the extension after the final `.` in `path`, or `""` if none.
 * @see WinQuake/common.c COM_FileExtension
 */
export function comFileExtension(path: string): string {
  const dot = path.lastIndexOf(".");
  if (dot === -1) return "";
  return path.substring(dot + 1);
}

/**
 * Returns the filename of `path` without its directory or final extension, or
 * `"?model?"` when under two characters are left.
 * @see QuakeSpasm Quake/common.c COM_FileBase
 * @see WinQuake/common.c COM_FileBase
 */
export function comFileBase(path: string): string {
  let slash = 0;
  let dot = -1;
  for (let i = 0; i < path.length; i++) {
    if (path[i] === "/" || path[i] === "\\") slash = i + 1;
    if (path[i] === ".") dot = i;
  }
  if (dot === -1) dot = path.length;
  return dot - slash < 2 ? "?model?" : path.substring(slash, dot);
}

/**
 * Appends `extension` to `path` unless the filename component already contains a `.`.
 * @see WinQuake/common.c COM_DefaultExtension
 */
export function comDefaultExtension(path: string, extension: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  if (dot > slash) return path;
  return path + extension;
}
