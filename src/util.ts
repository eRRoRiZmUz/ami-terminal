export const isWindows = navigator.userAgent.includes("Windows");

let home = "";
export const setHome = (dir: string) => (home = dir);

export const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function prettyPath(path: string): string {
  return home && (path === home || path.startsWith(home + "/")) ? "~" + path.slice(home.length) : path;
}

export const expandHome = (path: string) => path.replace(/^~(?=$|[\\/])/, () => home);

/**
 * One word for the shell, whatever characters are in it.
 * PowerShell ends a quote at curly quotation marks too.
 */
export function escapeArg(arg: string, windows = isWindows): string {
  if (/^[\w./:@%+=-]+$/.test(arg)) return arg;
  return `'${windows ? arg.replace(/['\u2018-\u201b]/g, "$&$&") : arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command line for a file opened from Finder or Explorer, or null when its name could fool
 * the shell or the reader: line breaks, control and direction characters, and on macOS a
 * backslash, which not every shell reads the same way inside quotes.
 */
export function scriptCommand(path: string, windows = isWindows): string | null {
  if (/[\p{Cc}\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(path) || (!windows && path.includes("\\"))) return null;
  return windows ? `& ${escapeArg(path, true)}` : escapeArg(path, false);
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
