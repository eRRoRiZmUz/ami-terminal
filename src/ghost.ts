import { invoke } from "@tauri-apps/api/core";
import type { IDecoration, Terminal } from "@xterm/xterm";
import type { Marks } from "./marks";
import { fit, fromHistory, fromList, needOf, type Need } from "./suggest";
import { el, expandHome } from "./util";

/** After a key whose effect only the shell knows (arrows, Tab), its answer counts when it is this old. */
const SETTLE_MS = 150;
const FRESH_MS = 3000;
const COMMANDS = { scripts: "package_scripts", branches: "git_branches" } as const;

/** Commands from the shell's own history file, newest first. One reading for all panes. */
const files = new Map<string, Promise<string[]>>();
const historyOf = (shell: string, path: string) => {
  const key = `${shell}\n${path}`;
  if (!files.has(key)) files.set(key, invoke<string[]>("shell_history", { shell, path }).then((h) => [...new Set(h.reverse())], () => []));
  return files.get(key)!;
};

/**
 * Dim text after the cursor with the likely rest of the command. It only appears when what is typed
 * is certain: the shell waits for a command and its line is the one that the keys sent so far give.
 */
export class Ghost {
  private rest = "";
  private shown?: IDecoration;
  /** What the line should be after the keys sent so far, undefined when a key's effect isn't known. */
  private expected?: string;
  private sentAt = 0;
  private settle = 0;
  private history: string[] = [];
  private historyKey = "";
  private lists = new Map<string, { at: number; list: string[] }>();

  constructor(private term: Terminal, private marks: Marks, private cwd: () => string) {
    term.onWriteParsed(() => this.update());
    term.onResize(() => this.hide());
  }

  /** Every key and paste passes here on its way to the shell. */
  sent(data: string) {
    if (!this.marks.atPrompt) return this.hide();
    const plain = !/[\x00-\x1f\x7f-\x9f]/.test(data);
    // The old text stays on the screen until the shell answers, but can't be accepted.
    if (!plain || !this.rest.startsWith(data)) this.hide();
    this.rest = "";
    if (plain && this.expected !== undefined) this.expected += data;
    else if (data === "\x7f" && this.expected) this.expected = [...this.expected].slice(0, -1).join("");
    else this.expected = undefined;
    this.sentAt = performance.now();
    clearTimeout(this.settle);
    this.settle = window.setTimeout(() => this.update(true), SETTLE_MS);
  }

  /** The text to type when the user accepts, "" when nothing is shown. */
  get accepted() {
    return this.rest;
  }

  hide() {
    this.rest = "";
    this.shown?.marker.dispose();
    this.shown = undefined;
  }

  private update(settled = performance.now() - this.sentAt >= SETTLE_MS) {
    const line = this.line();
    if (line === null || (line !== this.expected && !settled)) return settled ? this.hide() : undefined;
    this.expected = line;
    if (!line) this.lists.clear(); // the last command may have made new files
    const room = this.room(line);
    const rest = room ? fit(this.find(line), room) : "";
    if (rest && rest === this.rest) return;
    this.hide();
    if (!rest) return;
    const x = this.term.buffer.active.cursorX;
    this.shown = this.term.registerDecoration({ marker: this.term.registerMarker(0), x, width: rest.length, layer: "top" });
    if (!this.shown) return; // a full-screen program's screen
    this.rest = rest;
    this.shown.onRender((box) => {
      if (box.firstChild) return;
      box.classList.add("ghost");
      box.style.font = `${this.term.options.fontSize}px/${box.style.height} ${this.term.options.fontFamily}`;
      // Letters stand in the terminal's cells, whatever their own width is.
      box.append(...[...rest].map((letter) => el("span", "", letter)));
    });
  }

  /** What is typed, or null when that isn't certain. */
  private line(): string | null {
    const { marks } = this;
    const b = this.term.buffer.active;
    if (!marks.atPrompt || marks.ownSuggestions || !marks.input || b.type !== "normal") return null;
    if (marks.shell === "zsh") return marks.typed;
    // Other shells don't tell, so it is read from the screen, between the prompt and the cursor.
    const { at, x, before } = marks.input;
    const y = b.baseY + b.cursorY;
    if (at.isDisposed || at.line > y || !before.trim()) return null;
    if (b.getLine(at.line)?.translateToString(false, 0, x) !== before) return null; // search in the history, for example
    let text = "";
    for (let i = at.line; i <= y; i++) {
      const line = b.getLine(i)!;
      if (i > at.line && !line.isWrapped) return null;
      text += line.translateToString(false, i === at.line ? x : 0, i === y ? b.cursorX : undefined);
    }
    const after = b.getLine(y)!;
    for (let i = b.cursorX; i < after.length; i++) if (after.getCell(i)!.getChars()) return null;
    return b.getLine(y + 1)?.isWrapped ? null : text;
  }

  /** Empty cells after the cursor, 0 when the screen doesn't show the end of `line` before it. */
  private room(line: string): number {
    const b = this.term.buffer.active;
    const row = b.getLine(b.baseY + b.cursorY)!;
    if (!line || !b.cursorX || (row.getCell(b.cursorX - 1)!.getChars() || " ") !== line.at(-1)) return 0;
    let end = b.cursorX;
    while (end < row.length && !row.getCell(end)!.getChars().trim()) end++;
    return end - b.cursorX - (end < row.length ? 1 : 0); // a prompt on the right keeps a gap
  }

  private find(line: string): string {
    const { shell, historyFile, recent } = this.marks;
    const key = `${shell}\n${historyFile}`;
    if (key !== this.historyKey) {
      this.historyKey = key;
      if (historyFile) void historyOf(shell, historyFile).then((h) => ((this.history = h), this.update()));
    }
    const past = fromHistory(line, recent) || fromHistory(line, this.history);
    if (past) return past;
    const need = needOf(line);
    return need ? fromList(need, this.list(need)) : "";
  }

  /** Names from the disk: what is known now, and newer ones when they arrive. */
  private list(need: Need): string[] {
    const cwd = this.cwd();
    const dir = /^([/~]|[A-Za-z]:)/.test(need.dir) ? expandHome(need.dir) : `${cwd}/${need.dir}`;
    const key = need.from === "names" ? dir : `${need.from}\n${cwd}`;
    const known = this.lists.get(key);
    if (!known || performance.now() - known.at > FRESH_MS) {
      this.lists.set(key, { at: performance.now(), list: known?.list ?? [] });
      const names = need.from === "names" ? invoke<string[]>("folder_names", { dir }) : invoke<string[]>(COMMANDS[need.from], { cwd });
      void names.then((list) => {
        this.lists.set(key, { at: performance.now(), list });
        this.update();
      }, () => {});
    }
    return known?.list ?? [];
  }
}
