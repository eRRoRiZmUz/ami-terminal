import { invoke } from "@tauri-apps/api/core";
import { listen as on } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AIS } from "./ai";
import { Hud, type Project as Editable } from "./hud";
import { getLang, setLang, t } from "./i18n";
import { ICON_CLOSE, ICON_HOME, ICON_PLUS, ICON_SETTINGS } from "./icons";
import { ACTIONS, actionFor, shortcut, type Action } from "./keys";
import { leaves, map, Split, split, without, type Tree } from "./layout";
import { palette } from "./palette";
import { look, Pane } from "./pane";
import { FONT_SIZES, HOME, readSaved, type SavedProject, type SavedUi } from "./saved";
import { lastPart } from "./risk";
import { openSearch } from "./search";
import { openSettings, type Look } from "./settings";
import { ask, menu, notice } from "./ui";
import { Ultron } from "./ultron";
import { basename, el, expandHome, isWindows, prettyPath, scriptCommand, setHome } from "./util";

interface Tab { root: Tree<Pane>; active: Pane; el: HTMLElement }
interface Project extends Omit<SavedProject, "tabs" | "active"> { tabs: Tab[]; active: number }
interface Startup { ui: unknown; home: string; windowsBuild: number | null; selfTest: string | null }
interface Info { id: number; pid: number; cwd: string | null; running: string | null }

const COLORS = ["#3ef0ff", "#b388ff", "#4dffb8", "#ffc24b", "#ff7ac6", "#5aa9ff"];
const $ = (id: string) => document.getElementById(id)!;

let projects: Project[] = [];
let project: Project;
export let hud: Hud;
export let ultron: Ultron;

export const tab = (): Tab | undefined => project.tabs[project.active];
const allPanes = () => projects.flatMap((p) => p.tabs.flatMap((x) => leaves(x.root)));

// ── Saving ──

function toSave(): SavedUi {
  return {
    ...currentLook(),
    hud: hud.isOpen,
    project: project.id,
    projects: projects.map((p) => ({
      ...p,
      tabs: p.tabs.map((x) => ({ root: map(x.root, (pane) => ({ cwd: pane.cwd })), active: leaves(x.root).indexOf(x.active) })),
    })),
  };
}

export const save = () => invoke("state_save", { ui: toSave() }).catch((e) => notice(t("saveFailed", { error: String(e) })));

let saveTimer = 0;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, 500);
}

// ── Projects and tabs ──

function newPane(cwd: string): Pane {
  return new Pane(cwd, {
    focus(p) {
      const x = project.tabs.find((x) => leaves(x.root).includes(p));
      if (!x || x.active === p) return;
      x.active = p;
      render();
    },
    ended: removePane,
    folder() {
      drawChrome();
      saveSoon();
    },
    explain: (command, output) => ultron.explain(command, lastPart(output)),
  });
}

function makeTab(root: Tree<Pane>, active = leaves(root)[0]): Tab {
  return { root, active, el: el("div", "tab-panes") };
}

export function newTab(cwd = expandHome(project.dir)) {
  project.tabs.splice(project.active + 1, 0, makeTab(newPane(cwd)));
  selectTab(Math.min(project.active + 1, project.tabs.length - 1));
}

export function selectTab(i: number) {
  if (!project.tabs[i]) return;
  project.active = i;
  render();
}

export function selectProject(p: Project) {
  project = p;
  if (!p.tabs.length) newTab();
  else render();
}

export function splitPane(dir: "row" | "col") {
  const x = tab();
  if (!x) return newTab();
  const added = newPane(x.active.cwd);
  x.root = split(x.root, x.active, added, dir);
  x.active = added;
  render();
}

function removePane(pane: Pane) {
  for (const p of projects) {
    const i = p.tabs.findIndex((x) => leaves(x.root).includes(pane));
    if (i < 0) continue;
    const x = p.tabs[i];
    const at = leaves(x.root).indexOf(pane);
    const rest = without(x.root, pane);
    pane.dispose();
    if (rest) {
      x.root = rest;
      const left = leaves(rest);
      if (x.active === pane) x.active = left[Math.min(at, left.length - 1)];
    } else {
      x.el.remove();
      p.tabs.splice(i, 1);
      if (i < p.active || p.active >= p.tabs.length) p.active = Math.max(0, p.active - 1);
    }
  }
  render();
}

/** Close shells, asking first when a program is still running in one. */
export async function closePanes(panes: Pane[]): Promise<boolean> {
  await refreshInfo();
  const busy = panes.filter((p) => p.running !== null);
  if (busy.length && (await ask(t("askClose", { name: names(busy) }), t("close"))) === null) return false;
  panes.forEach(removePane);
  return true;
}

const names = (panes: Pane[]) => [...new Set(panes.map((p) => p.running || t("aProgram")))].join(", ");

/** From the editor: a new project or a changed one. */
function storeProject(next: Editable) {
  const p = projects.find((p) => p.id === next.id);
  if (p) {
    Object.assign(p, next);
    render();
  } else {
    projects.push({ ...next, tabs: [], active: 0 });
    selectProject(projects.at(-1)!);
  }
}

async function askDelete(p: Project) {
  if (p.id !== HOME && (await ask(t("confirmDelete"), t("askDelete"))) !== null) await removeProject(p);
}

async function removeProject(p: Project) {
  if (!(await closePanes(p.tabs.flatMap((x) => leaves(x.root))))) return;
  projects = projects.filter((x) => x !== p);
  selectProject(project === p ? projects[0] : project);
}

/** One click on a project: a tab in its folder that runs its command, or the tab where it still runs. */
export function launch(p: Project) {
  const at = p.cmd ? p.tabs.findIndex((x) => leaves(x.root).some((q) => q.launched === p.cmd && (q.marks.shell || q.running !== null))) : -1;
  project = p;
  if (at >= 0) return selectTab(at);
  if (!p.cmd && p.tabs.length) return render();
  newTab();
  if (p.cmd) tab()!.active.launch(p.cmd);
}

// ── Drawing ──

/** What the panes look like now, so an unchanged layout keeps its elements in place. */
let drawn: { tab?: Tab; shape: string } = { shape: "" };
const paneNumbers = new WeakMap<Pane, number>();
let paneCount = 0;
const numberOf = (p: Pane) => paneNumbers.get(p) ?? (paneNumbers.set(p, ++paneCount), paneCount);
const shapeOf = (tree: Tree<Pane>): string =>
  tree instanceof Split ? `(${shapeOf(tree.a)}${tree.dir}${shapeOf(tree.b)})` : String(numberOf(tree));

function treeElement(tree: Tree<Pane>): HTMLElement {
  if (!(tree instanceof Split)) return tree.el;
  const box = el("div", `split ${tree.dir}`);
  const [a, b] = [treeElement(tree.a), treeElement(tree.b)];
  const bar = el("div", "divider");
  const place = () => {
    a.style.flex = `${tree.ratio} 1 0`;
    b.style.flex = `${1 - tree.ratio} 1 0`;
  };
  place();
  bar.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    const all = box.getBoundingClientRect();
    bar.onpointermove = (m) => {
      const at = tree.dir === "row" ? (m.clientX - all.left) / all.width : (m.clientY - all.top) / all.height;
      tree.ratio = Math.min(0.9, Math.max(0.1, at));
      place();
    };
    bar.onlostpointercapture = () => {
      bar.onpointermove = null;
      saveSoon();
    };
  });
  box.append(a, bar, b);
  return box;
}

function drawPanes() {
  const x = tab();
  const shape = x ? shapeOf(x.root) : "";
  if (x === drawn.tab && shape === drawn.shape) return;
  if (drawn.tab !== x) drawn.tab && leaves(drawn.tab.root).forEach((p) => p.hide());
  drawn = { tab: x, shape };
  if (!x) {
    const box = el("div", "empty");
    const b = el("button", "primary", t("do_newTab"));
    b.addEventListener("click", () => newTab());
    box.append(el("p", "", t("emptyTabs")), b);
    $("stage").replaceChildren(box);
    return;
  }
  const root = treeElement(x.root);
  root.style.flex = "1 1 0";
  x.el.replaceChildren(root);
  $("stage").replaceChildren(x.el);
  leaves(x.root).forEach((p) => p.show());
}

const tabTitle = (x: Tab) => x.active.running || (prettyPath(x.active.cwd) === "~" ? "~" : basename(x.active.cwd));

function drawTabs() {
  $("tabs").replaceChildren(
    ...project.tabs.map((x, i) => {
      const box = el("div", "tab");
      box.classList.toggle("active", i === project.active);
      box.classList.toggle("running", x.active.running !== null);
      const b = el("button", "title", tabTitle(x));
      b.title = prettyPath(x.active.cwd);
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(i === project.active));
      b.addEventListener("click", () => selectTab(i));
      const count = leaves(x.root).length;
      const close = el("button", "icon-button close");
      close.innerHTML = ICON_CLOSE;
      close.title = close.ariaLabel = t("closeTab");
      close.addEventListener("click", () => void closePanes(leaves(x.root)));
      box.addEventListener("auxclick", (e) => e.button === 1 && void closePanes(leaves(x.root)));
      box.append(el("span", "dot"), b, ...(count > 1 ? [el("span", "count", String(count))] : []), close);
      return box;
    }),
  );
  $("tabs").querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function drawProjects() {
  const add = el("button", "icon-button add");
  add.innerHTML = ICON_PLUS;
  add.title = add.ariaLabel = t("addProject");
  add.addEventListener("click", () => hud.edit());
  const settings = el("button", "icon-button settings");
  settings.innerHTML = ICON_SETTINGS;
  settings.title = settings.ariaLabel = named("settings");
  settings.addEventListener("click", () => run("settings"));
  const lang = el("button", "lang", getLang() === "mn" ? "МН" : "EN");
  lang.title = lang.ariaLabel = t("do_language");
  lang.addEventListener("click", () => run("language"));
  $("projects").replaceChildren(
    ...projects.map((p, i) => {
      const home = p.id === HOME;
      const b = el("button", "project", home ? "" : [...p.name].slice(0, 2).join(""));
      if (home) b.innerHTML = ICON_HOME;
      b.classList.toggle("active", p === project);
      b.classList.toggle("running", p.tabs.some((x) => leaves(x.root).some((q) => q.running !== null)));
      b.style.setProperty("--pc", COLORS[i % COLORS.length]);
      const name = home ? t("home") : p.name;
      b.title = `${name}\n${p.dir}`;
      b.ariaLabel = name;
      if (p === project) b.setAttribute("aria-current", "true");
      b.addEventListener("click", () => selectProject(p));
      if (!home)
        b.addEventListener("contextmenu", () =>
          menu(b, [
            { label: t("edit"), run: () => hud.edit(p) },
            { label: t("askDelete"), confirm: t("confirmDelete"), run: () => void removeProject(p) },
          ]),
        );
      return b;
    }),
    add,
    settings,
    lang,
  );
}

function drawChrome() {
  const x = tab();
  drawTabs();
  drawProjects();
  hud.renderProjects();
  hud.sync();
  $("ai").title = named("ai");
  $("hud-toggle").title = named("hud");
  $("new-tab").innerHTML = ICON_PLUS;
  $("new-tab").title = $("new-tab").ariaLabel = named("newTab");
  if (x) leaves(x.root).forEach((p) => p.el.classList.toggle("active", p === x.active));
  $("stage").classList.toggle("many", !!x && x.root instanceof Split);
}

export function render() {
  drawPanes();
  drawChrome();
  if (!document.querySelector("dialog[open]")) tab()?.active.term.focus();
  saveSoon();
}

// ── What runs where ──

export async function refreshInfo(): Promise<Info[]> {
  const list = await invoke<Info[]>("pty_info").catch(() => []);
  const byId = new Map(list.map((i) => [i.id, i]));
  let changed = false;
  for (const p of allPanes()) {
    const i = byId.get(p.id);
    const cwd = p.marks.cwd || (i?.cwd ?? p.cwd);
    const running = i?.running ?? null;
    changed ||= cwd !== p.cwd || running !== p.running;
    p.cwd = cwd;
    p.running = running;
  }
  if (changed) {
    drawChrome();
    saveSoon();
  }
  return list;
}

// ── Shortcuts ──

/** The pane next to the active one, by where they are on the screen. */
function focusBeside(side: "left" | "right" | "up" | "down") {
  const x = tab();
  if (!x) return;
  const from = x.active.el.getBoundingClientRect();
  const distance = (p: Pane) => {
    const r = p.el.getBoundingClientRect();
    const along = { left: from.left - r.right, right: r.left - from.right, up: from.top - r.bottom, down: r.top - from.bottom }[side];
    const across = side === "left" || side === "right" ? Math.abs(r.top - from.top) : Math.abs(r.left - from.left);
    return along < -1 ? Infinity : along * 10_000 + across;
  };
  const best = leaves(x.root).filter((p) => p !== x.active).sort((a, b) => distance(a) - distance(b))[0];
  if (best && distance(best) < Infinity) best.term.focus();
}

// ── Settings ──

const currentLook = (): Look => ({ lang: getLang(), font: look.font, fontSize: look.fontSize, theme: document.documentElement.dataset.theme!, fx: hud.fx });

function changeLook(next: Partial<Look>) {
  const { lang, font, fontSize, theme, fx } = { ...currentLook(), ...next };
  look.font = font;
  look.fontSize = Math.min(FONT_SIZES[1], Math.max(FONT_SIZES[0], fontSize));
  document.documentElement.dataset.theme = theme;
  hud.setFx(fx);
  allPanes().forEach((p) => p.restyle());
  if (lang !== getLang()) {
    setLang(lang);
    hud.refresh();
    ultron.refresh();
    drawn = { shape: "" };
    render();
  }
  saveSoon();
}

// ── Actions ──

/** An action with its shortcut, for tooltips. */
function named(action: (typeof ACTIONS)[number]) {
  const keys = shortcut(action, isWindows);
  return t(`do_${action}`) + (keys && ` (${keys})`);
}

function openPalette() {
  const home = project.id === HOME;
  const actions = ACTIONS.filter((a) => a !== "palette" && !(home && (a === "editProject" || a === "deleteProject")));
  palette([
    ...actions.map((a) => ({ label: t(`do_${a}`), keys: shortcut(a, isWindows), run: () => run(a) })),
    ...projects.map((p) => ({ label: t("openProject", { name: p.id === HOME ? t("home") : p.name }), run: () => selectProject(p) })),
    ...projects.filter((p) => p.cmd).map((p) => ({ label: t("startProject", { name: p.name, cmd: p.cmd }), run: () => void hud.launch(p) })),
    ...project.tabs.map((x, i) => ({ label: t("goToTab", { n: i + 1, name: tabTitle(x) }), keys: i < 9 ? (isWindows ? "Alt+" : "⌘") + (i + 1) : "", run: () => selectTab(i) })),
  ]);
}

/** A coding assistant in a new tab, in the folder of the current one. */
function openAi() {
  palette(AIS.map((ai) => ({
    label: ai.name,
    keys: ai.from,
    run() {
      newTab(tab()?.active.cwd);
      tab()!.active.launch(ai.cmd, isWindows ? ai.windows : ai.unix);
    },
  })), t("do_ai"));
}

/** Folders and scripts from Finder or Explorer. A script only waits in the command line. */
async function openTargets() {
  for (const { dir, file } of await invoke<{ dir: string; file: string | null }[]>("take_opened")) {
    newTab(dir);
    const command = file && scriptCommand(file);
    if (command) tab()!.active.place(command);
    else if (file) notice(t("strangeName"));
  }
}

export function run(action: Action) {
  const x = tab();
  const step = <T>(list: T[], now: T, by: number) => list[(list.indexOf(now) + by + list.length) % list.length];
  switch (action) {
    case "newTab": return newTab();
    case "close": return void (x && closePanes([x.active]));
    case "splitRight": return splitPane("row");
    case "splitDown": return splitPane("col");
    case "nextTab": return selectTab((project.active + 1) % project.tabs.length);
    case "prevTab": return selectTab((project.active - 1 + project.tabs.length) % project.tabs.length);
    case "nextProject": return selectProject(step(projects, project, 1));
    case "prevProject": return selectProject(step(projects, project, -1));
    case "left": case "right": case "up": case "down": return focusBeside(action);
    case "copy": return void (x?.active.term.hasSelection() && navigator.clipboard.writeText(x.active.term.getSelection()));
    case "clear": return x?.active.clear();
    case "prevCommand": return x?.active.marks.jump(-1);
    case "nextCommand": return x?.active.marks.jump(1);
    case "hud": return hud.toggle();
    case "selectAll": return x?.active.term.selectAll();
    case "bigger": return changeLook({ fontSize: look.fontSize + 1 });
    case "smaller": return changeLook({ fontSize: look.fontSize - 1 });
    case "normalSize": return changeLook({ fontSize: 13 });
    case "palette": return openPalette();
    case "search": return void (x && openSearch(x.active));
    case "settings": return openSettings(currentLook(), changeLook);
    case "language": return changeLook({ lang: getLang() === "mn" ? "en" : "mn" });
    case "effects": return changeLook({ fx: !hud.fx });
    case "ultron": return hud.open(), $("ul-input").focus();
    case "ai": return openAi();
    case "addProject": return hud.edit();
    case "editProject": return project.id === HOME ? undefined : hud.edit(project);
    case "deleteProject": return void askDelete(project);
    default: return selectTab(Number(action.slice(3)) - 1);
  }
}

function listen() {
  window.addEventListener("keydown", (e) => {
    if (document.querySelector("dialog[open]")) return;
    const action = actionFor(e, isWindows);
    // In a text field "select all" and "copy" belong to the field.
    const field = e.target instanceof HTMLElement && e.target.matches("input, textarea:not(.xterm-helper-textarea)");
    if (!action || (field && (action === "selectAll" || action === "copy"))) return;
    e.preventDefault();
    e.stopPropagation();
    run(action);
  }, true);
  // The web view's own menu has "Reload", which would end every shell. Text keeps its menu.
  window.addEventListener("contextmenu", (e) => {
    if (!(e.target instanceof Element && e.target.closest(".xterm, input, textarea"))) e.preventDefault();
  });
  // Typing goes on in the terminal after a dialog. "close" doesn't bubble.
  document.addEventListener("close", () => tab()?.active.term.focus(), true);
  $("new-tab").addEventListener("click", () => newTab());
  $("ai").addEventListener("click", () => run("ai"));
  window.addEventListener("resize", saveSoon);
  window.setInterval(() => document.hidden || void refreshInfo(), 1500);
  let asking = false;
  void getCurrentWindow().onCloseRequested(async (e) => {
    if (asking) return e.preventDefault();
    asking = true;
    await refreshInfo();
    const busy = allPanes().filter((p) => p.running !== null);
    if (busy.length && (await ask(t("askQuit", { name: names(busy) }), t("quit"))) === null) e.preventDefault();
    else {
      clearTimeout(saveTimer);
      await save();
    }
    asking = false;
  });
}

async function start() {
  if (import.meta.env.DEV && location.search.startsWith("?mock")) await import("../test/mock");
  const s = await invoke<Startup>("startup");
  const saved = readSaved(s.ui);
  setHome(s.home);
  setLang(saved.lang);
  look.font = saved.font;
  look.fontSize = saved.fontSize;
  document.documentElement.dataset.theme = saved.theme;
  look.windowsBuild = s.windowsBuild ?? undefined;
  document.body.classList.toggle("mac", !isWindows);
  projects = saved.projects.map((p) => ({
    ...p,
    tabs: p.tabs.map((x) => {
      const root = map(x.root, (leaf) => newPane(leaf.cwd || s.home));
      return makeTab(root, leaves(root)[x.active]);
    }),
    active: Math.min(p.active, Math.max(0, p.tabs.length - 1)),
  }));
  const cwd = () => tab()?.active.cwd ?? expandHome(project.dir);
  project = projects.find((p) => p.id === saved.project)!;
  hud = new Hud({
    cwd, expandHome, menu,
    projects: () => projects.filter((p) => p.id !== HOME),
    launch: (p) => launch(projects.find((x) => x.id === p.id)!),
    store: storeProject,
    remove: (p) => void removeProject(projects.find((x) => x.id === p.id)!),
    changed() {
      ultron.refresh(); // the orb wakes up
      saveSoon();
    },
  }, saved.hud, saved.fx);
  ultron = new Ultron({
    cwd,
    shell: () => tab()?.active.marks.shell || (isWindows ? "PowerShell" : "zsh"),
    insert: (cmd) => (tab() ?? (newTab(), tab()!)).active.insert(cmd),
    openHud: () => hud.open(),
  });
  listen();
  selectProject(project);
  await on("opened", () => void openTargets());
  await openTargets();
  if (s.selfTest) await (await import("./selftest")).selfTest(s.selfTest);
}

void start();
