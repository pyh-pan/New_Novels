export type ReaderTheme = "ivory" | "sepia" | "charcoal";
export type ReaderFontSize = "sm" | "md" | "lg" | "xl";
export type MobileWorkspaceTab = "story" | "investigation" | "notes";
export type PaneSide = "left" | "right";

export const PANE_WIDTH_BOUNDS = {
  left: { default: 324, min: 260, max: 440 },
  right: { default: 308, min: 260, max: 420 }
} as const;

const PREF_PREFIX = "ui.prefs.";

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function readPrefString(name: string, fallback: string): string {
  const storage = getStorage();
  if (!storage) return fallback;
  try {
    const val = storage.getItem(`${PREF_PREFIX}${name}`);
    return val !== null ? val : fallback;
  } catch {
    return fallback;
  }
}

export function writePrefString(name: string, value: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(`${PREF_PREFIX}${name}`, value);
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function readPrefBool(name: string, fallback: boolean): boolean {
  const raw = readPrefString(name, fallback ? "1" : "0");
  return raw === "1" || raw === "true";
}

export function writePrefBool(name: string, value: boolean): void {
  writePrefString(name, value ? "1" : "0");
}

export function readPrefNumber(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(readPrefString(name, String(fallback)));
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

export function writePrefNumber(name: string, value: number): void {
  writePrefString(name, String(Math.round(value)));
}

export function readThemePref(): ReaderTheme {
  const v = readPrefString("readerTheme", "ivory");
  if (v === "ivory" || v === "sepia" || v === "charcoal") return v;
  return "ivory";
}

export function writeThemePref(theme: ReaderTheme): void {
  writePrefString("readerTheme", theme);
}

export function applyThemeToDocument(theme: ReaderTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = theme;
}

export function readFontSizePref(): ReaderFontSize {
  const v = readPrefString("readerFontSize", "md");
  if (v === "sm" || v === "md" || v === "lg" || v === "xl") return v;
  return "md";
}

export function writeFontSizePref(size: ReaderFontSize): void {
  writePrefString("readerFontSize", size);
}

export function readPaneWidthPref(side: PaneSide): number {
  const bounds = PANE_WIDTH_BOUNDS[side];
  const key = side === "left" ? "leftPaneWidth" : "rightPaneWidth";
  return readPrefNumber(key, bounds.default, bounds.min, bounds.max);
}

export function writePaneWidthPref(side: PaneSide, width: number): void {
  const bounds = PANE_WIDTH_BOUNDS[side];
  const key = side === "left" ? "leftPaneWidth" : "rightPaneWidth";
  const clamped = Math.min(bounds.max, Math.max(bounds.min, Math.round(width)));
  writePrefNumber(key, clamped);
}

export function readMobileTabPref(): MobileWorkspaceTab {
  const v = readPrefString("mobileTab", "story");
  if (v === "story" || v === "investigation" || v === "notes") return v;
  return "story";
}

export function writeMobileTabPref(tab: MobileWorkspaceTab): void {
  writePrefString("mobileTab", tab);
}
