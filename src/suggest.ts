// What could come next on the command line. Everything here gives only the missing part.

export interface Need { from: "scripts" | "branches" | "names"; word: string; dir: string; onlyFolders: boolean }

const GIT = ["checkout", "switch", "merge", "rebase"];
/** Names the shell would read differently without quotes are never suggested. */
const PLAIN = /^[\p{L}\p{N}._+@%:,/-]+$/u;

/** `history`: newest first. */
export function fromHistory(line: string, history: string[]): string {
  if (!line.trim() || line.startsWith(" ")) return "";
  return history.find((h) => h.length > line.length && h.startsWith(line))?.slice(line.length) ?? "";
}

/** Which list could finish the last word, or null when quotes or variables make that uncertain. */
export function needOf(line: string): Need | null {
  const command = line.split(/&&|\|\|?|;/).pop()!.trimStart();
  if (/['"\\$`*?(){}<>[\]!#]/.test(command)) return null;
  const words = command.split(/\s+/);
  const word = words[words.length - 1];
  const need = (from: Need["from"], word: string, dir = "") => ({ from, word, dir, onlyFolders: words[0] === "cd" });
  if (words.length === 3 && /^(npm|pnpm|yarn|bun)$/.test(words[0]) && words[1] === "run") return need("scripts", word);
  if (words.length === 3 && words[0] === "git" && GIT.includes(words[1])) return word ? need("branches", word) : null;
  const cut = word.lastIndexOf("/") + 1;
  if (words.length < 2 || cut === word.length || word.startsWith("-")) return null;
  return need("names", word.slice(cut), word.slice(0, cut));
}

export function fromList(need: Need, list: string[]): string {
  for (const raw of list) {
    const name = raw.normalize("NFC"); // macOS gives й as two characters
    if (name.length <= need.word.length || !name.startsWith(need.word) || !PLAIN.test(name)) continue;
    if (!need.onlyFolders || name.endsWith("/")) return name.slice(need.word.length);
  }
  return "";
}

/** As much of `rest` as fits in `cells`, cut between words: only what is seen can be accepted. */
export function fit(rest: string, cells: number): string {
  if (!/^[\x20-\u052f]*$/.test(rest) || /[\x7f-\x9f\u0300-\u036f\u0483-\u0489]/.test(rest)) return ""; // one cell per letter
  if (rest.length <= cells) return rest;
  return rest.slice(0, Math.max(0, rest.lastIndexOf(" ", cells)));
}

/** Items whose label has every word of the query; labels that begin with it come first. */
export function matching<T extends { label: string }>(items: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/);
  const found = items.filter((i) => words.every((w) => i.label.toLowerCase().includes(w)));
  const begins = (i: T) => Number(i.label.toLowerCase().startsWith(q));
  return found.sort((a, b) => begins(b) - begins(a));
}
