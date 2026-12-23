const icon = (paths: string, size = 14) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

export const ICON_PLUS = icon(`<path d="M8 3v10M3 8h10"/>`);
export const ICON_CLOSE = icon(`<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>`, 12);
export const ICON_UP = icon(`<path d="M3.5 10L8 5.5l4.5 4.5"/>`);
export const ICON_DOWN = icon(`<path d="M3.5 6L8 10.5 12.5 6"/>`);
export const ICON_SETTINGS = icon(`<path d="M2 4.5h7M13 4.5h1M2 11.5h1M7 11.5h7"/><circle cx="11" cy="4.5" r="2"/><circle cx="5" cy="11.5" r="2"/>`, 16);
export const ICON_HOME = icon(`<path d="M2.5 7.5L8 3l5.5 4.5M4 6.5V13h8V6.5"/>`, 18);
