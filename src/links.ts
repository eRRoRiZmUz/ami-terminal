import { invoke } from "@tauri-apps/api/core";
import type { IBufferRange, ILinkProvider, Terminal } from "@xterm/xterm";

/** Parts of a line that look like a file path, quoted ones with spaces too. Rust tells which exist. */
export function findPaths(line: string): { at: number; text: string }[] {
  const found = [];
  for (const m of line.matchAll(/(["'])((?:(?!\1).)+)\1|[^\s"'`()<>[\]{}|,;=]+/gu)) {
    const text = m[2] ?? m[0].replace(/[.:!?]+$/, "");
    if (/[./\\]/.test(text) && /[\p{L}\p{N}]/u.test(text) && !text.includes("://")) found.push({ at: m.index + (m[2] ? 1 : 0), text });
  }
  return found.slice(0, 50);
}

/** Underlines paths that exist, seen from the pane's folder. */
export function pathLinks(term: Terminal, cwd: () => string, link: { activate(e: MouseEvent, path: string): void; hover(e: MouseEvent, path: string): void; leave(): void }): ILinkProvider {
  return {
    async provideLinks(y, done) {
      const b = term.buffer.active;
      let first = y - 1;
      while (first > 0 && y - first < 20 && b.getLine(first)?.isWrapped) first--;
      let line = "";
      // Where each character is on the screen: wide ones take two columns, some take none.
      const places: { x: number; y: number }[] = [];
      for (let row = first; row < first + 20 && (row === first || b.getLine(row)?.isWrapped); row++) {
        const cells = b.getLine(row);
        for (let x = 0; cells && x < cells.length; x++) {
          const cell = cells.getCell(x)!;
          if (!cell.getWidth()) continue;
          const chars = cell.getChars() || " ";
          line += chars;
          for (const _ of chars.split("")) places.push({ x: x + 1, y: row + 1 });
        }
      }
      const found = findPaths(line);
      const exist = found.length ? await invoke<boolean[]>("paths_exist", { cwd: cwd(), texts: found.map((f) => f.text) }).catch(() => []) : [];
      done(found.filter((_, i) => exist[i]).map(({ at, text }) => {
        const range: IBufferRange = { start: places[at], end: places[at + text.length - 1] };
        return { text, range, ...link };
      }));
    },
  };
}
