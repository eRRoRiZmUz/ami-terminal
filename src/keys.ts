/** Everything the app can do, in the order of the command palette. */
export const ACTIONS = [
  "newTab", "close", "splitRight", "splitDown", "nextTab", "prevTab", "left", "right", "up", "down",
  "search", "copy", "selectAll", "clear", "prevCommand", "nextCommand",
  "nextProject", "prevProject", "addProject", "editProject", "deleteProject",
  "ai", "hud", "ultron", "bigger", "smaller", "normalSize", "language", "effects", "settings", "palette",
] as const;
export type Action = (typeof ACTIONS)[number] | `tab${number}`;

/** Key positions, not letters, so they also work with the Mongolian layout. */
const MAC: Record<string, Action> = {
  "Meta+KeyT": "newTab",
  "Meta+KeyW": "close",
  "Meta+KeyD": "splitRight",
  "Shift+Meta+KeyD": "splitDown",
  "Shift+Meta+BracketRight": "nextTab",
  "Shift+Meta+BracketLeft": "prevTab",
  "Ctrl+Tab": "nextTab",
  "Ctrl+Shift+Tab": "prevTab",
  "Alt+Meta+ArrowLeft": "left",
  "Alt+Meta+ArrowRight": "right",
  "Alt+Meta+ArrowUp": "up",
  "Alt+Meta+ArrowDown": "down",
  "Shift+Meta+ArrowDown": "nextProject",
  "Shift+Meta+ArrowUp": "prevProject",
  "Meta+ArrowUp": "prevCommand",
  "Meta+ArrowDown": "nextCommand",
  "Shift+Meta+KeyP": "palette",
  "Meta+KeyF": "search",
  "Meta+Comma": "settings",
  "Meta+KeyI": "ai",
  "Meta+KeyJ": "hud",
  "Meta+KeyK": "clear",
  "Meta+KeyA": "selectAll",
  "Meta+Equal": "bigger",
  "Meta+Minus": "smaller",
  "Meta+Digit0": "normalSize",
};

/** Plain Ctrl+letter belongs to the shell, so letters need Shift too. */
const WINDOWS: Record<string, Action> = {
  "Ctrl+Shift+KeyT": "newTab",
  "Ctrl+Shift+KeyW": "close",
  "Ctrl+Shift+KeyD": "splitRight",
  "Ctrl+Shift+KeyE": "splitDown",
  "Ctrl+Tab": "nextTab",
  "Ctrl+Shift+Tab": "prevTab",
  "Alt+ArrowLeft": "left",
  "Alt+ArrowRight": "right",
  "Alt+ArrowUp": "up",
  "Alt+ArrowDown": "down",
  "Ctrl+Shift+ArrowDown": "nextProject",
  "Ctrl+Shift+ArrowUp": "prevProject",
  "Alt+Shift+ArrowUp": "prevCommand",
  "Alt+Shift+ArrowDown": "nextCommand",
  "Ctrl+Shift+KeyP": "palette",
  "Ctrl+Shift+KeyF": "search",
  "Ctrl+Comma": "settings",
  "Ctrl+Shift+KeyI": "ai",
  "Ctrl+Shift+KeyJ": "hud",
  "Ctrl+Shift+KeyC": "copy",
  "Ctrl+Shift+KeyK": "clear",
  "Ctrl+Shift+KeyA": "selectAll",
  "Ctrl+Equal": "bigger",
  "Ctrl+Minus": "smaller",
  "Ctrl+Digit0": "normalSize",
};

type Press = Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "code" | "key">;

export function actionFor(e: Press, windows: boolean): Action | undefined {
  const mods = [e.ctrlKey && "Ctrl+", e.altKey && "Alt+", e.shiftKey && "Shift+", e.metaKey && "Meta+"];
  const chord = mods.filter(Boolean).join("") + e.code;
  const tab = /^(\w+)\+Digit([1-9])$/.exec(chord);
  if (tab && tab[1] === (windows ? "Alt" : "Meta")) return `tab${Number(tab[2])}`;
  return (windows ? WINDOWS : MAC)[chord];
}

const NAMES: Record<string, string> = { BracketLeft: "[", BracketRight: "]", Equal: "=", Minus: "-", Comma: "," };
const MAC_SIGNS: Record<string, string> = { "Ctrl+": "⌃", "Alt+": "⌥", "Shift+": "⇧", "Meta+": "⌘" };

export function shortcut(action: Action, windows: boolean): string {
  const chord = Object.entries(windows ? WINDOWS : MAC).find(([, a]) => a === action)?.[0] ?? "";
  const named = chord.replace(/Key|Digit|Arrow/, "").replace(/\w+$/, (key) => NAMES[key] ?? key);
  return windows ? named : named.replace(/(Ctrl|Alt|Shift|Meta)\+/g, (sign) => MAC_SIGNS[sign]);
}

/** Ctrl+letter typed with a Cyrillic layout: the control character of the key's position. */
export function controlChar(e: Press): string | undefined {
  const letter = /^Key([A-Z])$/.exec(e.code)?.[1];
  if (!letter || !e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.key.length !== 1 || e.key < "\x80") return;
  return String.fromCharCode(letter.charCodeAt(0) - 64);
}
