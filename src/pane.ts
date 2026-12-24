import { Channel, invoke } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { notFound } from "./ai";
import { t } from "./i18n";
import { Ghost } from "./ghost";
import { controlChar } from "./keys";
import { pathLinks } from "./links";
import { Marks } from "./marks";
import { notice } from "./ui";
import { el, isWindows } from "./util";

const ACK = 64 * 1024;
const encoder = new TextEncoder();

export const look = { font: "", fontSize: 13, windowsBuild: undefined as number | undefined };

const COLORS = {
  black: "#1a2338", red: "#ff6b81", green: "#4dffb8", yellow: "#ffc24b",
  blue: "#5aa9ff", magenta: "#b388ff", cyan: "#3ef0ff", white: "#c3d2f0",
  brightRed: "#ff93a4", brightGreen: "#8cffd2", brightYellow: "#ffd884",
  brightBlue: "#8fc6ff", brightMagenta: "#cfb3ff", brightCyan: "#9cf7ff", brightWhite: "#f2f7ff",
};

const fromCss = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** What the terminal takes from the settings; the theme's colours are in styles.css. */
const appearance = () => ({
  fontFamily: (look.font && `"${look.font}", `) + fromCss("--mono"),
  fontSize: look.fontSize,
  theme: {
    ...COLORS,
    background: fromCss("--bg"), foreground: fromCss("--fg"), cursor: fromCss("--accent"), cursorAccent: fromCss("--bg"),
    selectionBackground: fromCss("--selection"), brightBlack: fromCss("--dim"),
  },
});

interface PaneEvents {
  focus(p: Pane): void;
  ended(p: Pane): void;
  folder(p: Pane): void;
  explain(command: string, output: string): void;
}

/** A shell without Ami's marks gets the project's command after this time. */
const NO_MARKS_MS = 3000;

/** One shell on the screen. It starts when it is shown for the first time. */
export class Pane {
  el = el("div", "pane");
  term: Terminal;
  /** Name of the program in front, "" when unknown, null when only the shell runs. */
  running: string | null = null;
  id = 0;
  marks: Marks;
  /** The project command that runs here. */
  launched = "";
  ghost: Ghost;
  private fit = new FitAddon();
  private webgl: WebglAddon | null = null;
  private started = false;
  private closed = false;
  private sending = false;
  private typed: Uint8Array[] = [];
  private drawn = 0;

  constructor(public cwd: string, private on: PaneEvents) {
    const link = {
      activate: (e: MouseEvent, url: string) => this.follow(e, "open_external", { url }),
      hover: (_: unknown, url: string) => (this.el.title = `${url}\n${t("linkHint", { key: isWindows ? "Ctrl" : "⌘" })}`),
      leave: () => this.el.removeAttribute("title"),
    };
    this.term = new Terminal({
      ...appearance(),
      allowProposedApi: true, // unicode widths
      cursorBlink: true,
      lineHeight: 1.2,
      scrollback: 10_000,
      windowsPty: isWindows ? { backend: "conpty", buildNumber: look.windowsBuild } : undefined,
      linkHandler: link,
    });
    this.term.loadAddon(this.fit);
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    this.term.loadAddon(new WebLinksAddon(link.activate, link));
    this.term.registerLinkProvider(pathLinks(this.term, () => this.cwd, { ...link, activate: (e, text) => this.follow(e, "open_path", { cwd: this.cwd, text }) }));
    this.marks = new Marks(this.term, this.el, {
      folder: () => {
        this.cwd = this.marks.cwd;
        on.folder(this);
      },
      prompt: () => {
        if (!this.ready) this.launched = ""; // it ended
        this.offerInstall(); // before the next command starts
        this.runReady();
      },
      insert: (text) => this.insert(text),
      explain: on.explain,
    });
    this.ghost = new Ghost(this.term, this.marks, () => this.cwd);
    this.term.onData((text) => {
      this.ghost.sent(text);
      this.send(encoder.encode(text));
    });
    this.term.onBinary((text) => this.send(Uint8Array.from(text, (c) => c.charCodeAt(0))));
    this.term.onResize(({ cols, rows }) => this.id && void invoke("pty_resize", { id: this.id, cols, rows }));
    this.term.attachCustomKeyEventHandler((e) => {
      const accept = e.type === "keydown" && /^(ArrowRight|End)$/.test(e.key) && !(e.ctrlKey || e.altKey || e.shiftKey || e.metaKey);
      const char = (accept && this.ghost.accepted) || (e.type === "keydown" && controlChar(e));
      if (!char) return true;
      e.preventDefault();
      this.term.input(char);
      return false;
    });
    this.el.addEventListener("focusin", () => on.focus(this));
    // An Escape inside pasted text could end the bracketed paste early and run the rest.
    this.el.addEventListener("paste", (e) => {
      if (e.target instanceof Element && e.target.closest(".search")) return;
      e.preventDefault();
      e.stopPropagation();
      this.term.paste((e.clipboardData?.getData("text/plain") ?? "").replace(/\x1b/g, ""));
    }, true);
    let frame = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => this.resize());
    }).observe(this.el);
  }

  /** Put text in the command line. It never runs until the user presses Enter. */
  insert(text: string) {
    text = text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trimEnd();
    if (this.marks.shell ? !this.marks.atPrompt : this.running !== null) return notice(t("insertBusy"));
    // Without bracketed paste every line would run at once.
    if (text.includes("\n") && !this.term.modes.bracketedPasteMode) {
      return void navigator.clipboard.writeText(text).then(() => notice(t("insertCopied")));
    }
    this.term.paste(text);
    this.term.focus();
  }

  /** Run a command as soon as the shell waits for one. If the program is missing, `install` waits in the command line. */
  launch(cmd: string, install = "") {
    this.launched = cmd;
    this.whenReady(() => {
      this.install = install;
      this.term.input(`${cmd}\r`);
    });
  }

  private install = "";
  private offerInstall() {
    const c = this.marks.list.at(-1);
    if (!this.install || c?.code === undefined) return;
    if (notFound(c.code, this.marks.output(c))) {
      this.insert(this.install);
      notice(t("aiInstall"));
    }
    this.install = "";
  }

  /** Put text in a new shell's command line. It never runs until the user presses Enter. */
  place(text: string) {
    this.whenReady(() => this.insert(text));
  }

  private ready?: () => void;
  private whenReady(run: () => void) {
    this.ready = run;
    window.setTimeout(() => this.runReady(), NO_MARKS_MS);
  }
  private runReady() {
    const run = this.ready;
    this.ready = undefined;
    run?.();
  }

  /** A link or path was pressed. Output can hold any text, so it needs Command or Ctrl, and Rust checks it. */
  private follow(e: MouseEvent, command: string, args: Record<string, string>) {
    if (isWindows ? e.ctrlKey : e.metaKey) invoke(command, args).catch(() => notice(t("linkFailed")));
  }

  clear() {
    this.term.clear();
    this.marks.cleared();
  }

  /** The element must be in the page and visible. */
  show() {
    if (!this.term.element) this.term.open(this.el);
    // Browsers allow about 16 WebGL views, so only visible panes have one.
    if (!this.webgl) {
      try {
        this.webgl = new WebglAddon();
        this.webgl.onContextLoss(() => this.dropWebgl());
        this.term.loadAddon(this.webgl);
      } catch {
        this.webgl = null; // xterm draws with plain elements then
      }
    }
    this.resize();
    if (!this.started) void this.start();
  }

  hide() {
    this.dropWebgl();
  }

  /** The settings changed. */
  restyle() {
    Object.assign(this.term.options, appearance());
    this.resize();
  }

  private dropWebgl() {
    this.webgl?.dispose();
    this.webgl = null;
  }

  private resize() {
    if (this.el.clientWidth > 0 && this.term.element && !this.closed) this.fit.fit();
  }

  private async start() {
    this.started = true;
    const began = Date.now();
    const output = new Channel<ArrayBuffer | number>();
    output.onmessage = (m) => {
      if (this.closed) return;
      if (typeof m !== "number") return this.term.write(new Uint8Array(m), () => this.ack(m.byteLength));
      this.id = 0;
      // A shell that fails at once would otherwise vanish without a word.
      if (m === 0 || Date.now() - began > 2000) this.on.ended(this);
      else this.fail(t("shellEnded", { code: m }));
    };
    const { cols, rows } = this.term;
    try {
      const id = await invoke<number>("pty_open", { cwd: this.cwd, cols, rows, onOutput: output });
      if (this.closed) return void invoke("pty_close", { id });
      this.id = id;
      if (cols !== this.term.cols || rows !== this.term.rows) void invoke("pty_resize", { id, cols: this.term.cols, rows: this.term.rows });
      this.ack(0); // output drawn before the id was known
      void this.flush();
    } catch (e) {
      this.fail(t("shellFailed", { error: String(e) }));
    }
  }

  private fail(text: string) {
    this.term.write(`\r\n\x1b[31m${text}\x1b[0m\r\n`);
    this.term.onKey(() => this.on.ended(this));
  }

  private ack(bytes: number) {
    this.drawn += bytes;
    if (this.drawn < ACK || !this.id) return;
    void invoke("pty_ack", { id: this.id, bytes: this.drawn });
    this.drawn = 0;
  }

  private send(bytes: Uint8Array) {
    this.typed.push(bytes);
    void this.flush();
  }

  /** One call at a time: two at once could arrive in the wrong order. */
  private async flush() {
    if (this.sending || !this.id) return;
    this.sending = true;
    while (this.typed.length && this.id) {
      const all = new Uint8Array(await new Blob(this.typed.splice(0) as BlobPart[]).arrayBuffer());
      await invoke("pty_write", all, { headers: { id: String(this.id) } }).catch(console.error);
    }
    this.sending = false;
  }

  dispose() {
    this.closed = true;
    if (this.id) void invoke("pty_close", { id: this.id });
    this.dropWebgl();
    this.term.dispose();
    this.el.remove();
  }
}
