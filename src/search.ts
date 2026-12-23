import { SearchAddon } from "@xterm/addon-search";
import { t } from "./i18n";
import { ICON_CLOSE, ICON_DOWN, ICON_UP } from "./icons";
import type { Pane } from "./pane";
import { el } from "./util";

const LIMIT = 1000;
const MARKS = {
  matchBackground: "#4a4320", matchOverviewRuler: "#ffc24b",
  activeMatchBackground: "#8a5a00", activeMatchBorder: "#ffc24b", activeMatchColorOverviewRuler: "#ffffff",
};

/** The search bar of a pane. Enter goes to the next match, Shift+Enter to the previous one. */
export function openSearch(pane: Pane) {
  const open = pane.el.querySelector<HTMLInputElement>(".search input");
  if (open) return open.focus(), open.select();
  const addon = new SearchAddon({ highlightLimit: LIMIT });
  pane.term.loadAddon(addon);
  let caseSensitive = false;
  const bar = el("div", "search");
  bar.setAttribute("role", "search");
  const field = el("input");
  field.placeholder = field.ariaLabel = t("do_search");
  field.spellcheck = false;
  const count = el("span");
  count.setAttribute("role", "status");
  const find = (back = false, incremental = false) => {
    const options = { caseSensitive, incremental, decorations: MARKS };
    if (!field.value) addon.clearDecorations(), pane.term.clearSelection(), (count.textContent = "");
    else if (back) addon.findPrevious(field.value, options);
    else addon.findNext(field.value, options);
  };
  const button = (label: string, icon: string, run: () => void) => {
    const b = el("button", "icon-button");
    b.innerHTML = icon;
    b.title = b.ariaLabel = label;
    b.addEventListener("click", run);
    return b;
  };
  const close = () => {
    addon.dispose();
    bar.remove();
    pane.term.focus();
  };
  const letters = button(t("searchCase"), "Aa", () => {
    caseSensitive = !caseSensitive;
    letters.setAttribute("aria-pressed", String(caseSensitive));
    addon.clearDecorations(); // the addon doesn't notice this change by itself
    find(false, true);
  });
  letters.setAttribute("aria-pressed", "false");
  addon.onDidChangeResults(({ resultIndex: i, resultCount: n }) => {
    if (!field.value) return;
    const all = n >= LIMIT ? `${LIMIT}+` : String(n);
    count.textContent = !n ? t("noMatches") : i < 0 ? all : `${i + 1} / ${all}`;
  });
  field.addEventListener("input", () => find(false, true));
  bar.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") close();
    else if (e.key === "Enter" && e.target === field) find(e.shiftKey);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  bar.append(field, count, letters, button(t("searchPrevious"), ICON_UP, () => find(true)), button(t("searchNext"), ICON_DOWN, () => find()), button(t("close"), ICON_CLOSE, close));
  pane.el.append(bar);
  // One line of selected text is what people look for most often.
  const chosen = pane.term.getSelection();
  if (chosen && !chosen.includes("\n")) field.value = chosen;
  field.focus();
  field.select();
  find(false, true);
}
