export type ReaderFontSize = "sm" | "md" | "lg";
export type MobileWorkspaceTab = "story" | "investigation" | "notes";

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

export function readFontSizePref(): ReaderFontSize {
  const v = readPrefString("readerFontSize", "md");
  if (v === "sm" || v === "md" || v === "lg") return v;
  return "md";
}

export function writeFontSizePref(size: ReaderFontSize): void {
  writePrefString("readerFontSize", size);
}

export function readMobileTabPref(): MobileWorkspaceTab {
  const v = readPrefString("mobileTab", "story");
  if (v === "story" || v === "investigation" || v === "notes") return v;
  return "story";
}

export function writeMobileTabPref(tab: MobileWorkspaceTab): void {
  writePrefString("mobileTab", tab);
}
