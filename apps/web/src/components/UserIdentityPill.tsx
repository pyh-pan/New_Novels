import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { SessionMe } from "@new-novels/contracts";
import { useOptionalAppContext } from "../context/AppContext";
import { extractMonogram } from "../lib/format";
import { useOverlayLayer } from "../lib/overlay";
import {
  applyThemeToDocument,
  readThemePref,
  writeThemePref,
  type ReaderTheme
} from "../lib/prefs";

export interface UserIdentityPillProps {
  user: SessionMe["user"];
  theme?: ReaderTheme;
  onThemeChange?: (theme: ReaderTheme) => void;
  showThemeSwitcher?: boolean;
}

const THEME_OPTIONS: ReadonlyArray<{
  value: ReaderTheme;
  label: string;
  swatchBg: string;
  swatchFg: string;
}> = [
  { value: "ivory", label: "日间纸本", swatchBg: "#fcfaf5", swatchFg: "#1a1815" },
  { value: "sepia", label: "复古羊皮", swatchBg: "#f4ecdc", swatchFg: "#211a12" },
  { value: "charcoal", label: "深夜书房", swatchBg: "#201e1a", swatchFg: "#eae4d8" }
];

export function UserIdentityPill({
  user,
  theme: propTheme,
  onThemeChange,
  showThemeSwitcher = true
}: UserIdentityPillProps) {
  const ctx = useOptionalAppContext();
  const [localTheme, setLocalTheme] = useState<ReaderTheme>(() => readThemePref());
  const [imgFailed, setImgFailed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();

  useEffect(() => {
    setImgFailed(false);
  }, [user.avatarUrl]);

  const activeTheme: ReaderTheme = propTheme ?? ctx?.theme ?? localTheme;

  const handleSelectTheme = useCallback(
    (next: ReaderTheme) => {
      if (onThemeChange) {
        onThemeChange(next);
      } else if (ctx) {
        ctx.setTheme(next);
      } else {
        setLocalTheme(next);
        writeThemePref(next);
        applyThemeToDocument(next);
      }
    },
    [ctx, onThemeChange]
  );

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
  }, []);

  const { panelRef } = useOverlayLayer<HTMLDivElement>({
    open: menuOpen,
    onClose: closeMenu,
    trapFocus: false
  });

  useEffect(() => {
    if (!menuOpen || typeof document === "undefined") return;
    const handleOutside = (ev: PointerEvent) => {
      const target = ev.target;
      if (target instanceof Node && wrapRef.current && !wrapRef.current.contains(target)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handleOutside);
    return () => document.removeEventListener("pointerdown", handleOutside);
  }, [menuOpen]);

  const showImage = Boolean(user.avatarUrl) && !imgFailed;
  const avatarNode =
    showImage && user.avatarUrl ? (
      <img
        className="user-avatar user-avatar-img"
        src={user.avatarUrl}
        alt={user.displayName}
        onError={() => setImgFailed(true)}
      />
    ) : (
      <span className="user-avatar" aria-hidden="true">
        {extractMonogram(user.displayName)}
      </span>
    );

  if (!showThemeSwitcher) {
    return (
      <div className="user-chip" title={user.email ?? user.displayName}>
        {avatarNode}
        <span className="user-name">{user.displayName}</span>
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="user-chip-wrap">
      <button
        type="button"
        className={`user-chip ${menuOpen ? "is-open" : ""}`.trim()}
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? popoverId : undefined}
        aria-label="账号与外观设置"
        title={user.email ?? user.displayName}
        onClick={() => setMenuOpen((prev) => !prev)}
      >
        {avatarNode}
        <span className="user-name">{user.displayName}</span>
      </button>

      {menuOpen ? (
        <div
          id={popoverId}
          ref={panelRef}
          tabIndex={-1}
          className="popover-card user-theme-popover"
          role="dialog"
          aria-label="账号与纸墨阅读主题"
        >
          <div className="user-theme-header">
            <div className="user-theme-name">{user.displayName}</div>
            {user.email ? <div className="user-theme-email">{user.email}</div> : null}
          </div>
          <div className="menu-sep" />
          <div className="menu-section-label">纸墨阅读主题</div>
          <div className="theme-swatch-grid">
            {THEME_OPTIONS.map((opt) => {
              const selected = activeTheme === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={`theme-swatch-btn ${selected ? "is-active" : ""}`.trim()}
                  style={{
                    backgroundColor: opt.swatchBg,
                    color: opt.swatchFg
                  }}
                  aria-pressed={selected}
                  onClick={() => handleSelectTheme(opt.value)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
