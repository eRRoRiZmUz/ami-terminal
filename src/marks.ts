import type { IDecoration, IMarker, Terminal } from "@xterm/xterm";
import { t } from "./i18n";
import { notice } from "./ui";
import { el, isWindows } from "./util";

export interface Command {
  /** "" when it isn't known. */
  text: string;
  began: number;
  took?: number;
  /** Exit code; undefined while it runs. */
  code?: number;
  /** Where it was typed, where its output starts and where that ends. */
  at: IMarker;
  out: IMarker;
  end?: IMarker;
  endX?: number;
  dot?: IDecoration;
}

/** xterm.js looks at every mark on each drawing. */
const MAX = 500;

/** The options of a mark: "aid=1;cmdline_url=ls" */
const options = (parts: string[]) => Object.fromEntries(parts.map((p) => [p.split("=", 1)[0], p.slice(p.indexOf("=") + 1)]));

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return "";
  }
}

/**
 * Commands of one terminal, as its shell reports them: OSC 133 A (prompt), B (typing starts),
 * C (command starts), D (it ended), OSC 7 (folder) and Ami's own OSC 7133. The scripts in
 * src-tauri/shell send them. Marks of other shells inside this one (ssh, bash in zsh) have
 * another "aid" and are left out.
 */
export class Marks {
  /** The shell waits for a command. */
  atPrompt = false;
  /** Folder from the shell itself. */
  cwd = "";
  shell = "";
  historyFile = "";
  /** zsh tells what is typed; null when the cursor isn't at its end or it isn't certain. */
  typed: string | null = null;
  /** The shell has suggestions of its own. */
  ownSuggestions = false;
  /** Commands of this session, newest first. */
  recent: string[] = [];
  /** Where typing starts, and what the prompt looks like before it. */
  input?: { at: IMarker; x: number; before: string };
  list: Command[] = [];
  private running?: Command;
  private aid?: string;
  private card = el("div", "card");
  private shown?: Command;
  private wanted?: Command;
  private hiding = 0;

  constructor(
    private term: Terminal,
    private pane: HTMLElement,
    private on: { folder(): void; prompt(): void; insert(text: string): void; explain(command: string, output: string): void },
  ) {
    const osc = (id: number, handle: (parts: string[]) => void) =>
      term.parser.registerOscHandler(id, (data) => (handle(data.split(";")), true));
    osc(133, ([kind, ...rest]) => {
      const o = options(rest);
      if (!o.aid || o.aid !== (this.aid ??= o.aid)) return;
      if (kind === "A") this.atPrompt = false;
      else if (kind === "B") this.typing();
      else if (kind === "C") this.started(o.cmdline_url, o.late === "1");
      else if (kind === "D") this.ended(Number(rest[0]) || 0);
    });
    osc(7, (parts) => {
      // While a command runs, the folder can be another computer's (ssh).
      const path = decode(/^file:\/\/[^/]*(\/.*)$/.exec(parts.join(";"))?.[1] ?? "");
      if (!path || !this.aid || this.running) return;
      this.cwd = isWindows ? path.replace(/^\/(?=[A-Za-z]:)/, "") : path;
      this.on.folder();
    });
    osc(7133, ([aid, kind, ...rest]) => {
      if (aid !== (this.aid ??= aid)) return;
      if (kind === "I") this.typed = rest.join(";");
      if (kind === "X") this.typed = null;
      if (kind === "N") this.ownSuggestions = true;
      if (kind === "S") [this.shell, this.historyFile] = [rest[0], rest.slice(1).join(";")];
      // The shell cleared the screen and drew its prompt again.
      if (this.atPrompt && this.input?.at.isDisposed) this.input.at = term.registerMarker(0);
    });
    this.card.hidden = true;
    this.card.addEventListener("pointerenter", () => clearTimeout(this.hiding));
    this.card.addEventListener("pointerleave", () => this.hideSoon());
    pane.append(this.card);
    pane.addEventListener("focusout", (e) => {
      if (!(e.relatedTarget instanceof Node && this.card.contains(e.relatedTarget))) this.hideSoon();
    });
    pane.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || this.card.hidden) return;
      e.stopPropagation();
      this.close();
      term.focus();
    }, true);
    term.onScroll(() => this.wanted || this.close());
    term.onData(() => this.close());
  }

  private typing() {
    if (!this.list.some((c) => c.at === this.input?.at)) this.input?.at.dispose();
    const { cursorX: x, cursorY, baseY } = this.term.buffer.active;
    const before = this.term.buffer.active.getLine(baseY + cursorY)!.translateToString(false, 0, x);
    this.input = { at: this.term.registerMarker(0), x, before };
    this.atPrompt = true;
    this.on.prompt();
  }

  /** `late`: the shell could only tell after the command had ended, so its start isn't known. */
  private started(encoded?: string, late = false) {
    this.atPrompt = false;
    if (this.running || !this.input) return; // several pasted commands count as one
    const { term, input } = this;
    if (input.at.isDisposed) input.at = term.registerMarker(-1);
    const c: Command = { text: encoded === undefined ? this.typedOnScreen() : decode(encoded), began: late ? NaN : Date.now(), at: input.at, out: late ? input.at : term.registerMarker(0) };
    // Like most shells: a space before a command keeps it out of the history.
    if (c.text && !/^\s|\n/.test(c.text)) this.recent = [c.text, ...this.recent.filter((r) => r !== c.text)].slice(0, MAX);
    this.running = c;
    this.add(c);
  }

  private ended(code: number) {
    const c = this.running;
    this.running = undefined;
    if (!c) return;
    c.code = code;
    c.took = Date.now() - c.began;
    c.end = this.term.registerMarker(0);
    c.endX = this.term.buffer.active.cursorX;
    this.paint(c);
  }

  private add(c: Command) {
    this.list.push(c);
    c.dot = this.term.registerDecoration({ marker: c.at });
    c.dot?.onRender((box) => {
      if (!box.firstChild) {
        const b = el("button", "dot");
        b.tabIndex = -1; // reached with the shortcut
        b.addEventListener("mousedown", (e) => e.stopPropagation()); // not a text selection
        b.addEventListener("pointerenter", () => this.show(c));
        b.addEventListener("pointerleave", () => this.hideSoon());
        b.addEventListener("focus", () => this.show(c));
        b.addEventListener("click", () => this.show(c));
        box.classList.add("mark");
        box.append(b);
        this.paint(c);
      }
      if (this.wanted === c) this.focus(c);
    });
    // The line was cleared or left the scrollback.
    c.at.onDispose(() => {
      this.list = this.list.filter((x) => x !== c);
      if (this.shown === c) this.close();
    });
    if (this.list.length > MAX) this.list[0].at.dispose();
  }

  private paint(c: Command) {
    const b = c.dot?.element?.querySelector("button");
    if (!b) return;
    b.className = `dot ${c.code === undefined ? "" : c.code ? "failed" : "ok"}`;
    b.ariaLabel = `${c.text}, ${this.result(c)}`;
    if (this.shown === c) this.show(c);
  }

  private result(c: Command): string {
    const took = c.took ?? Date.now() - c.began;
    const state = c.code === undefined ? t("cmdRunning") : c.code ? t("cmdFailed", { code: c.code }) : t("cmdOk");
    return took >= 0 ? `${state}, ${duration(took)}` : state;
  }

  // ── The card beside a dot ──

  private show(c: Command) {
    clearTimeout(this.hiding);
    this.shown = c;
    const button = (label: string, run: () => void, cls = "") => {
      const b = el("button", cls, label);
      b.addEventListener("click", () => {
        this.close();
        this.term.focus();
        run();
      });
      return b;
    };
    this.card.replaceChildren(
      el("span", c.code ? "failed" : "", this.result(c)),
      button(t("cmdCopy"), () => {
        const text = this.output(c);
        if (text) void navigator.clipboard.writeText(text).then(() => notice(t("cmdCopied")));
        else notice(t("cmdNoOutput"));
      }),
      ...(c.text && c.code !== undefined ? [button(t("cmdAgain"), () => this.on.insert(c.text))] : []),
      ...(c.code ? [button(t("ulExplain"), () => this.on.explain(c.text, this.output(c)), "explain")] : []),
    );
    this.card.hidden = false;
    const pane = this.pane.getBoundingClientRect();
    const dot = c.dot!.element!.getBoundingClientRect();
    const below = dot.bottom + this.card.offsetHeight + 4 < pane.bottom;
    this.card.style.top = `${(below ? dot.bottom + 2 : dot.top - this.card.offsetHeight - 2) - pane.top}px`;
  }

  private hideSoon() {
    clearTimeout(this.hiding);
    this.hiding = window.setTimeout(() => this.pane.querySelector(".mark :focus, .card :focus") || this.close(), 250);
  }

  close() {
    clearTimeout(this.hiding);
    this.card.hidden = true;
    this.shown = undefined;
  }

  /** The command before (-1) or after (1) the chosen one, or from the end. */
  jump(by: number) {
    const lines = this.list;
    const now = this.shown ? lines.indexOf(this.shown) : lines.length;
    const c = lines[Math.max(0, now + by)];
    if (!c) {
      this.close();
      this.term.scrollToBottom();
      return this.term.focus();
    }
    this.wanted = c;
    const { viewportY } = this.term.buffer.active;
    if (c.at.line < viewportY || c.at.line >= viewportY + this.term.rows) this.term.scrollToLine(Math.max(0, c.at.line - 2));
    this.focus(c);
  }

  /** Works only when the dot is drawn; after scrolling that is a moment later. */
  private focus(c: Command) {
    const b = c.dot?.element?.querySelector("button");
    if (!b?.offsetParent) return;
    this.wanted = undefined;
    b.focus({ preventScroll: true });
    this.show(c);
  }

  // ── Reading the screen ──

  /** Rows of the buffer as text; a long line that wrapped is one line. */
  private text(from: number, to: number): string {
    const lines: string[] = [];
    for (let y = from; y < to; y++) {
      const line = this.term.buffer.active.getLine(y);
      if (!line) break;
      const goesOn = this.term.buffer.active.getLine(y + 1)?.isWrapped && y + 1 < to;
      const text = line.translateToString(!goesOn);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines.join("\n");
  }

  /** For a shell that doesn't tell the command: only a single line is certain. */
  private typedOnScreen(): string {
    const { baseY, cursorY } = this.term.buffer.active;
    const text = this.text(this.input!.at.line, baseY + cursorY).slice(this.input!.x).trimEnd();
    return text.includes("\n") ? "" : text;
  }

  output(c: Command): string {
    const b = this.term.buffer.normal;
    const from = c.out.isDisposed || c.out.line === c.at.line ? c.at.line + 1 : c.out.line;
    const next = this.list[this.list.indexOf(c) + 1];
    let to = c.end && !c.end.isDisposed ? c.end.line : c.code !== undefined && next ? next.at.line : b.baseY + b.cursorY;
    // zsh marks output without a last newline with an inverse % or #.
    const last = b.getLine(to - 1);
    const text = last?.translateToString().trimEnd() ?? "";
    const cell = last?.getCell(text.length - 1);
    const partial = this.shell === "zsh" && !!cell?.isInverse() && /[%#]$/.test(text);
    const whole = this.text(from, to).trimEnd().slice(0, partial ? -1 : undefined);
    // Output without a last newline ends in the row where the shell went on.
    return c.endX && c.end!.line === to ? [whole, b.getLine(to)!.translateToString(false, 0, c.endX)].filter(Boolean).join("\n") : whole;
  }

  /** The terminal was cleared by the user, only the line of the cursor is left. */
  cleared() {
    const again = this.term.registerMarker(0);
    if (this.running) {
      Object.assign(this.running, { at: again, out: again });
      this.add(this.running);
    } else if (this.input) this.input.at = again;
  }
}

export function duration(ms: number): string {
  if (ms < 60_000) return t("seconds", { n: (ms / 1000).toFixed(ms < 9950 ? 1 : 0) });
  const [h, m, s] = [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60];
  return [...(h ? [h] : []), m, s].map((n, i) => (i ? String(n).padStart(2, "0") : n)).join(":");
}
