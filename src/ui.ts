import { t } from "./i18n";
import { el } from "./util";

/** A question. Gives the text (or "" without `input`), or null when cancelled. */
export function ask(message: string, ok: string, input?: string): Promise<string | null> {
  const box = el("dialog", "dialog");
  const form = el("form");
  form.method = "dialog";
  const field = el("input");
  const buttons = el("div", "buttons");
  const no = el("button", "", t("cancel"));
  no.type = "button";
  no.addEventListener("click", () => box.close());
  const yes = el("button", "primary", ok);
  yes.value = "yes";
  buttons.append(no, yes);
  const label = el("label", "", message);
  form.append(label);
  if (input !== undefined) {
    field.value = input;
    label.append(field);
  }
  form.append(buttons);
  box.append(form);
  document.body.append(box);
  box.showModal();
  if (input === undefined) yes.focus();
  else field.select();
  return new Promise((done) =>
    box.addEventListener("close", () => {
      box.remove();
      done(box.returnValue === "yes" ? field.value.trim() : null);
    }),
  );
}

export interface MenuItem { label: string; run: () => void; confirm?: string }

/** A small menu beside `anchor`. It closes on a click elsewhere or Escape. */
export function menu(anchor: HTMLElement, items: MenuItem[]) {
  const box = el("div", "menu");
  box.setAttribute("role", "menu");
  const outside = (e: Event) => {
    if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.contains(e.target as Node)) close();
  };
  const close = () => {
    box.remove();
    for (const type of ["mousedown", "keydown"]) window.removeEventListener(type, outside, true);
  };
  for (const item of items) {
    const b = el("button", "", item.label);
    b.setAttribute("role", "menuitem");
    b.addEventListener("click", async () => {
      close();
      if (!item.confirm || (await ask(item.confirm, item.label)) !== null) item.run();
    });
    box.append(b);
  }
  document.body.append(box);
  const at = anchor.getBoundingClientRect();
  box.style.left = `${Math.min(at.right + 6, innerWidth - box.offsetWidth - 8)}px`;
  box.style.top = `${Math.min(at.top, innerHeight - box.offsetHeight - 8)}px`;
  for (const type of ["mousedown", "keydown"]) window.addEventListener(type, outside, true);
  box.querySelector("button")?.focus();
}

export function notice(text: string) {
  document.querySelector(".notice")?.remove();
  const box = el("div", "notice", text);
  box.setAttribute("role", "status");
  document.body.append(box);
  setTimeout(() => box.remove(), 5000);
}
