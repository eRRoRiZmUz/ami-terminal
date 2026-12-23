import { invoke } from "@tauri-apps/api/core";
import { basename, el, escapeArg, prettyPath } from "./util";
import { t } from "./i18n";
import type { SavedProject } from "./saved";
import { ICON_PLUS } from "./icons";

/** A project started with one click: opens a tab in `dir` and runs `cmd`. */
export type Project = Pick<SavedProject, "id" | "name" | "dir" | "cmd">;

interface Stats { cpu: number; memUsed: number; memTotal: number; rx: number; tx: number }
interface Git { branch: string; changed: number; ahead: number; behind: number }
interface Server { port: number; name: string; dir: string }

interface HudDeps {
  cwd(): string;
  expandHome(dir: string): string;
  launch(p: Project): void;
  menu(anchor: HTMLElement, items: { label: string; run: () => void; confirm?: string }[]): void;
  projects(): Project[];
  /** A new project or a changed one, by id. */
  store(p: Project): void;
  remove(p: Project): void;
  /** Shown, hidden or effects switched: worth saving. */
  changed(): void;
}

const HISTORY = 40;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function bytes(n: number) {
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

export class Hud {
  private panel = $("hud");
  private cpu: number[] = [];
  private lastCwd = "";
  private busy = new Set<string>();
  private editing: Project | null = null;
  private modal = $<HTMLDialogElement>("project-modal");
  private timers: number[] = [];
  private name = $<HTMLInputElement>("pj-name");
  private dir = $<HTMLInputElement>("pj-dir");
  private cmd = $<HTMLInputElement>("pj-cmd");
  private error = $("pj-error");

  constructor(private deps: HudDeps, open: boolean, fx: boolean) {
    $("hud-toggle").addEventListener("click", () => this.toggle());
    $("hud-fx").addEventListener("click", () => {
      this.setFx(!this.fx);
      deps.changed();
    });
    const add = $("hud-add");
    add.innerHTML = ICON_PLUS;
    add.addEventListener("click", () => this.edit());
    $("project-form").addEventListener("submit", (e) => {
      e.preventDefault();
      this.submit();
    });
    $("pj-cancel").addEventListener("click", () => this.closeEditor());
    this.dir.addEventListener("input", () => this.suggestScripts());
    this.modal.addEventListener("close", () => (this.editing = null)); // also Escape
    // Focus events of the page's own fields don't reach the window.
    window.addEventListener("focus", () => this.isOpen && this.refresh());
    this.setFx(fx);
    this.setOpen(open);
  }

  get isOpen() {
    return !this.panel.hidden;
  }

  get fx() {
    return document.body.classList.contains("fx");
  }

  open() {
    if (this.panel.hidden) this.toggle();
  }

  toggle() {
    this.setOpen(!!this.panel.hidden);
    this.deps.changed();
  }

  private setOpen(open: boolean) {
    this.panel.hidden = !open;
    $("hud-toggle").setAttribute("aria-pressed", String(open));
    this.timers.forEach(clearInterval);
    this.timers = [];
    if (!open) return;
    this.timers = [
      window.setInterval(() => this.tick(), 1000),
      window.setInterval(() => this.pollStats(), 2000),
      window.setInterval(() => (this.pollGit(), this.pollServers()), 5000),
    ];
    this.refresh();
  }

  setFx(on: boolean) {
    document.body.classList.toggle("fx", on);
    $("hud-fx").textContent = t(on ? "fxOn" : "fxOff");
    $("hud-fx").setAttribute("aria-pressed", String(on));
  }

  /** Language or projects changed, or the user came back to the window. */
  refresh() {
    $("hud-fx").textContent = t(this.fx ? "fxOn" : "fxOff");
    this.renderProjects();
    this.tick();
    this.pollStats();
    this.pollGit();
    this.pollServers();
  }

  /** Called on every render: only does work when the folder changed. */
  sync() {
    if (this.deps.cwd() !== this.lastCwd) this.pollGit();
  }

  private tick() {
    if (this.panel.hidden) return;
    $("hud-clock").textContent = new Date().toLocaleTimeString("en-GB");
  }

  /** Ask the app for data; skipped while nobody looks or while the last request is still running. */
  private async poll<T>(cmd: string, args: Record<string, unknown>, show: (v: T) => void) {
    if (this.panel.hidden || !document.hasFocus() || this.busy.has(cmd)) return;
    this.busy.add(cmd);
    try {
      show(await invoke<T>(cmd, args));
    } catch (e) {
      console.warn(cmd, e);
    } finally {
      this.busy.delete(cmd);
    }
  }

  private pollStats() {
    return this.poll<Stats | null>("hud_stats", {}, (s) => {
      if (!s) return;
      this.cpu = [...this.cpu, s.cpu].slice(-HISTORY);
      $("hud-cpu").textContent = `${Math.round(s.cpu)}%`;
      const step = 100 / (HISTORY - 1);
      const from = HISTORY - this.cpu.length;
      const line = this.cpu.map((v, i) => `${((from + i) * step).toFixed(1)},${(29 - v * 0.28).toFixed(1)}`);
      $("hud-cpu-line").setAttribute("points", line.join(" "));
      $("hud-mem").textContent = `${bytes(s.memUsed)} / ${bytes(s.memTotal)}`;
      $("hud-mem-bar").style.width = `${s.memTotal ? (s.memUsed / s.memTotal) * 100 : 0}%`;
      $("hud-rx").textContent = `${bytes(s.rx)}/s`;
      $("hud-tx").textContent = `${bytes(s.tx)}/s`;
    });
  }

  private pollGit() {
    const cwd = this.deps.cwd();
    if (!cwd || this.busy.has("hud_git")) return;
    this.lastCwd = cwd;
    return this.poll<Git | null>("hud_git", { cwd }, (g) => {
      const rows: [string, string, string][] = !g
        ? []
        : [
            [t("hudBranch"), g.branch, ""],
            [t("hudChanged"), String(g.changed), g.changed ? "warn" : "ok"],
          ];
      if (g?.ahead) rows.push([t("hudAhead"), String(g.ahead), "warn"]);
      if (g?.behind) rows.push([t("hudBehind"), String(g.behind), "warn"]);
      $("hud-git").replaceChildren(
        ...(rows.length
          ? rows.map(([k, v, cls]) => {
              const r = el("div", "hud-row");
              r.append(el("span", "k", k), el("span", `v ${cls}`, v));
              return r;
            })
          : [el("div", "hud-empty", t("hudNoGit"))]),
      );
    })?.then(() => this.sync()); // the folder changed while git was running
  }

  private pollServers() {
    return this.poll<Server[]>("hud_servers", {}, (list) => {
      $("hud-servers").replaceChildren(
        ...(list.length
          ? list.map((s) => {
              const b = el("button", "hud-item");
              b.title = `http://localhost:${s.port}\n${prettyPath(s.dir)}`;
              b.append(el("span", "port", String(s.port)), el("span", "label", basename(s.dir) || s.name), el("span", "sub", s.name));
              b.addEventListener("click", () => invoke("open_external", { url: `http://localhost:${s.port}` }).catch(() => {}));
              return b;
            })
          : [el("div", "hud-empty", t("hudNoServers"))]),
      );
    });
  }

  renderProjects() {
    const list = this.deps.projects();
    $("hud-projects").replaceChildren(
      ...(list.length
        ? list.map((p) => {
            const b = el("button", "hud-item");
            b.title = `${prettyPath(p.dir)}\n${p.cmd}`;
            b.append(el("span", "label", p.name), el("span", "sub", p.cmd || prettyPath(p.dir)));
            b.addEventListener("click", () => this.launch(p));
            b.addEventListener("contextmenu", (e) => {
              e.preventDefault();
              this.deps.menu(b, [
                { label: t("edit"), run: () => this.edit(p) },
                { label: t("askDelete"), confirm: t("confirmDelete"), run: () => this.deps.remove(p) },
              ]);
            });
            return b;
          })
        : [el("div", "hud-empty", t("hudNoProjects"))]),
    );
  }

  private isDir = async (dir: string) =>
    (await invoke<string | null>("path_kind", { path: this.deps.expandHome(dir) }).catch(() => null)) === "dir";

  async launch(p: Project) {
    // A missing folder would open the home folder instead, and run the command there.
    if (await this.isDir(p.dir)) this.deps.launch(p);
    else {
      this.edit(p);
      this.error.textContent = t("projectNoFolder");
    }
  }

  // ── Project editor ──

  edit(p?: Project) {
    const cwd = this.deps.cwd();
    this.editing = p ?? { id: Math.random().toString(36).slice(2, 10), name: basename(cwd), dir: prettyPath(cwd), cmd: "" };
    this.name.value = this.editing.name;
    this.dir.value = this.editing.dir;
    this.cmd.value = this.editing.cmd;
    this.error.textContent = "";
    this.modal.showModal();
    this.name.focus();
    this.name.select();
    this.suggestScripts();
  }

  closeEditor() {
    this.modal.close();
  }

  /** package.json scripts of the folder, as buttons that fill in the command. */
  private async suggestScripts() {
    const cwd = this.deps.expandHome(this.dir.value);
    const box = $("pj-scripts");
    box.replaceChildren();
    const scripts = await invoke<string[]>("package_scripts", { cwd }).catch(() => []);
    const locks = ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
    const found = await Promise.all(locks.map((f) => invoke("path_kind", { path: `${cwd}/${f}` }).catch(() => null)));
    if (cwd !== this.deps.expandHome(this.dir.value)) return; // edited meanwhile
    const pm = ["pnpm", "yarn", "bun", "bun"][found.findIndex(Boolean)] ?? "npm";
    box.replaceChildren(
      ...scripts.slice(0, 8).map((s) => {
        const b = el("button", "", s);
        b.type = "button";
        b.addEventListener("click", () => (this.cmd.value = `${pm} run ${escapeArg(s)}`));
        return b;
      }),
    );
  }

  private async submit() {
    const p = this.editing;
    if (!p) return;
    const next = { id: p.id, name: this.name.value.trim(), dir: this.dir.value.trim(), cmd: this.cmd.value.trim() };
    if (!next.dir || !(await this.isDir(next.dir))) {
      this.error.textContent = t("projectNoFolder");
      this.dir.focus();
      return;
    }
    if (this.editing !== p) return; // closed while checking
    next.name ||= basename(next.dir);
    this.closeEditor();
    this.deps.store(next);
  }
}
