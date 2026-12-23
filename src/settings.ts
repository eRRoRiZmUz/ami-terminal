import { setLang, type Lang } from "./i18n";
import { fontName, FONT_SIZES, THEMES } from "./saved";

export interface Look { lang: Lang; font: string; fontSize: number; theme: string; fx: boolean }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** The settings window. Every change is shown at once and saved. */
export function openSettings(now: Look, change: (next: Partial<Look>) => void) {
  const [lang, font, size, theme, fx] = [$<HTMLSelectElement>("st-lang"), $<HTMLInputElement>("st-font"), $<HTMLInputElement>("st-size"), $<HTMLSelectElement>("st-theme"), $<HTMLInputElement>("st-fx")];
  if (!theme.options.length) {
    for (const name of THEMES) {
      const o = new Option("", name);
      o.dataset.t = `theme_${name}`;
      theme.add(o);
    }
    setLang(now.lang); // fills in the names
  }
  lang.value = now.lang;
  font.value = now.font;
  size.value = String(now.fontSize);
  theme.value = now.theme;
  fx.checked = now.fx;
  lang.onchange = () => change({ lang: lang.value as Lang });
  font.onchange = () => {
    font.value = fontName(font.value);
    change({ font: font.value });
  };
  size.oninput = () => size.value && size.validity.valid && change({ fontSize: size.valueAsNumber });
  // A half typed or wrong number goes back to the size in use.
  size.onchange = () => size.validity.valid && size.value ? (now.fontSize = size.valueAsNumber) : (size.value = String(now.fontSize));
  [size.min, size.max] = FONT_SIZES.map(String);
  theme.onchange = () => change({ theme: theme.value });
  fx.onchange = () => change({ fx: fx.checked });
  $<HTMLDialogElement>("settings").showModal();
}
