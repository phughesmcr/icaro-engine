/**
 * Path manipulation utilities (`COM_SkipPath`, `COM_StripExtension`,
 * `COM_FileExtension`, `COM_FileBase`, `COM_DefaultExtension`).
 *
 * Origin: WinQuake/common.c
 *
 * @module
 */

/** Returns the filename component of `pathname` after the final `/`. */
export function COM_SkipPath(pathname: string): string {
  const slash = pathname.lastIndexOf("/");
  return slash === -1 ? pathname : pathname.substring(slash + 1);
}

/** Returns `path` with its final `.ext` suffix removed, or `path` unchanged if none. */
export function COM_StripExtension(path: string): string {
  const dot = path.lastIndexOf(".");
  if (dot === -1) return path;
  return path.substring(0, dot);
}

/** Returns the extension after the final `.` in `path`, or `""` if none. */
export function COM_FileExtension(path: string): string {
  const dot = path.lastIndexOf(".");
  if (dot === -1) return "";
  return path.substring(dot + 1);
}

/** Returns the base filename of `path` without directory prefix or final extension. */
export function COM_FileBase(path: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  const start = slash >= 0 ? slash + 1 : 0;
  const end = dot > start ? dot : path.length;
  return path.substring(start, end);
}

/** Appends `extension` to `path` unless the filename component already contains a `.`. */
export function COM_DefaultExtension(path: string, extension: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  if (dot > slash) return path;
  return path + extension;
}
