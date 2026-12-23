import { Split, type Tree } from "./layout.ts";

/** What state.json keeps under "ui". */
export interface SavedTab { root: Tree<{ cwd: string }>; active: number }
export interface SavedProject { id: string; name: string; dir: string; cmd: string; tabs: SavedTab[]; active: number }
export interface SavedUi { lang: "mn" | "en"; font: string; fontSize: number; theme: string; hud: boolean; fx: boolean; project: string; projects: SavedProject[] }

const str = (v: unknown) => (typeof v === "string" ? v : "");

export const HOME = "home";
/** Their colours are in styles.css. */
export const THEMES = ["ami", "taiga", "dusk", "plain"];
export const FONT_SIZES = [8, 32] as const;

/** A font's name without anything that means something else in CSS. "" is the usual font. */
export const fontName = (v: unknown) => str(v).replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 60);

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const num = (v: unknown, min: number, max: number, other: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : other;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function tree(v: unknown): Tree<{ cwd: string }> {
  const o = obj(v);
  if (o.a && o.b) return new Split(o.dir === "col" ? "col" : "row", num(o.ratio, 0.1, 0.9, 0.5), tree(o.a), tree(o.b));
  return { cwd: str(o.cwd) };
}

/** People edit files by hand and older versions differ, so nothing in it is trusted. */
export function readSaved(value: unknown): SavedUi {
  const o = obj(value);
  const projects = list(o.projects).map(obj).filter((p) => str(p.id)).map((p): SavedProject => ({
    id: str(p.id),
    name: str(p.name),
    dir: str(p.dir) || "~",
    cmd: str(p.cmd),
    tabs: list(p.tabs).map(obj).map((tab) => ({ root: tree(tab.root), active: num(tab.active, 0, 99, 0) })),
    active: num(p.active, 0, 999, 0),
  }));
  if (!projects.some((p) => p.id === HOME)) projects.unshift({ id: HOME, name: "", dir: "~", cmd: "", tabs: [], active: 0 });
  return {
    lang: o.lang === "en" ? "en" : "mn",
    hud: o.hud !== false,
    fx: o.fx !== false,
    font: fontName(o.font),
    fontSize: Math.round(num(o.fontSize, ...FONT_SIZES, 13)),
    theme: THEMES.includes(str(o.theme)) ? str(o.theme) : THEMES[0],
    project: projects.some((p) => p.id === o.project) ? str(o.project) : HOME,
    projects,
  };
}
