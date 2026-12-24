import { t } from "./i18n";
import { matching } from "./suggest";
import { el } from "./util";

export interface Item { label: string; keys?: string; run(): void }

/** A list, usually of every action: type to filter, arrows to choose, Enter to run. */
export function palette(items: Item[], title = t("do_palette")) {
  const box = el("dialog", "dialog palette");
  box.ariaLabel = title;
  const field = el("input");
  field.placeholder = field.ariaLabel = title === t("do_palette") ? t("paletteHint") : title;
  field.spellcheck = false;
  field.setAttribute("role", "combobox");
  field.setAttribute("aria-expanded", "true");
  field.setAttribute("aria-controls", "palette-list");
  const list = el("ul");
  list.id = "palette-list";
  list.setAttribute("role", "listbox");
  list.ariaLabel = title;
  const none = el("p", "hint");
  none.setAttribute("role", "status");
  let shown: Item[] = [];
  let at = 0;
  let chosen: Item | undefined;
  const choose = (i: number) => {
    at = i;
    [...list.children].forEach((row, n) => row.setAttribute("aria-selected", String(n === at)));
    field.setAttribute("aria-activedescendant", shown[at] ? `palette-${at}` : "");
    list.children[at]?.scrollIntoView({ block: "nearest" });
  };
  const draw = () => {
    shown = matching(items, field.value);
    list.replaceChildren(
      ...shown.map((item, i) => {
        const row = el("li");
        row.id = `palette-${i}`;
        row.setAttribute("role", "option");
        row.append(el("span", "", item.label), el("kbd", "", item.keys));
        row.addEventListener("mousedown", (e) => e.preventDefault()); // typing stays in the field
        row.addEventListener("click", () => finish(item));
        return row;
      }),
    );
    none.textContent = shown.length ? "" : t("noMatches");
    choose(0);
  };
  const finish = (item?: Item) => {
    chosen = item;
    box.close();
  };
  field.addEventListener("input", draw);
  field.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (by && shown.length) choose((at + by + shown.length) % shown.length);
    else if (e.key === "Enter" && shown[at]) finish(shown[at]);
    else if (!by && e.key !== "Enter") return;
    e.preventDefault();
  });
  box.addEventListener("click", (e) => e.target === box && finish());
  // Closing gives the keyboard back to the terminal first; the action may then move it on.
  box.addEventListener("close", () => {
    box.remove();
    chosen?.run();
  });
  box.append(field, list, none);
  document.body.append(box);
  draw();
  box.showModal();
  field.focus();
}
