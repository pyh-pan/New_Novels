import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from "react";

interface OverlayStackEntry {
  id: symbol;
  blockedRef: RefObject<boolean>;
  onCloseRef: RefObject<() => void>;
}

const overlayStack: OverlayStackEntry[] = [];
let keydownBound = false;

function handleGlobalEscape(ev: KeyboardEvent): void {
  if (ev.key !== "Escape") return;
  const top = overlayStack[overlayStack.length - 1];
  if (!top) return;
  ev.preventDefault();
  ev.stopPropagation();
  if (!top.blockedRef.current) {
    top.onCloseRef.current();
  }
}

function registerOverlay(entry: OverlayStackEntry): () => void {
  overlayStack.push(entry);
  if (!keydownBound && typeof window !== "undefined") {
    window.addEventListener("keydown", handleGlobalEscape, true);
    keydownBound = true;
  }

  return () => {
    const idx = overlayStack.findIndex((item) => item.id === entry.id);
    if (idx !== -1) {
      overlayStack.splice(idx, 1);
    }
    if (overlayStack.length === 0 && keydownBound && typeof window !== "undefined") {
      window.removeEventListener("keydown", handleGlobalEscape, true);
      keydownBound = false;
    }
  };
}

function isTopOverlay(id: symbol): boolean {
  const top = overlayStack[overlayStack.length - 1];
  return top?.id === id;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])"
].join(",");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    if (el.hasAttribute("disabled")) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.closest("[inert], [hidden]")) return false;
    return true;
  });
}

export interface UseOverlayLayerOptions {
  open: boolean;
  blocked?: boolean;
  onClose: () => void;
  trapFocus?: boolean;
  restoreFocus?: boolean;
}

export interface OverlayBackdropHandlers {
  onPointerDown: (ev: ReactPointerEvent<HTMLElement>) => void;
  onClick: (ev: ReactMouseEvent<HTMLElement>) => void;
}

export interface UseOverlayLayerResult<T extends HTMLElement = HTMLDivElement> {
  panelRef: RefObject<T | null>;
  backdropHandlers: OverlayBackdropHandlers;
}

/**
 * Shared overlay behavior hook:
 * - Module-level LIFO Escape stack (only topmost unblocked overlay closes)
 * - Captures previously focused element on open and restores it on close
 * - Moves focus into the overlay and traps Tab / Shift+Tab inside panelRef
 * - Pointer-down backdrop guard prevents drag-selecting text into the backdrop from closing
 */
export function useOverlayLayer<T extends HTMLElement = HTMLDivElement>({
  open,
  blocked = false,
  onClose,
  trapFocus = true,
  restoreFocus = true
}: UseOverlayLayerOptions): UseOverlayLayerResult<T> {
  const panelRef = useRef<T | null>(null);
  const blockedRef = useRef(blocked);
  const onCloseRef = useRef(onClose);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const pointerDownTargetRef = useRef<EventTarget | null>(null);
  const idRef = useRef<symbol | null>(null);

  blockedRef.current = blocked;
  onCloseRef.current = onClose;

  if (idRef.current === null) {
    idRef.current = Symbol("overlay-layer");
  }

  // Register on LIFO Escape stack
  useEffect(() => {
    if (!open || !idRef.current) return;
    pointerDownTargetRef.current = null;
    const unregister = registerOverlay({
      id: idRef.current,
      blockedRef,
      onCloseRef
    });
    return unregister;
  }, [open]);

  // Capture focus on open, focus panel/first focusable, restore on close
  useEffect(() => {
    if (!open) return;

    const active = typeof document !== "undefined" ? document.activeElement : null;
    previousFocusRef.current = active instanceof HTMLElement ? active : null;

    const panel = panelRef.current;
    if (panel) {
      const alreadyInside = active instanceof Node && panel.contains(active);
      if (!alreadyInside) {
        const focusables = getFocusableElements(panel);
        if (focusables.length > 0) {
          focusables[0]?.focus();
        } else {
          if (!panel.hasAttribute("tabindex")) {
            panel.setAttribute("tabindex", "-1");
          }
          panel.focus();
        }
      }
    }

    return () => {
      if (!restoreFocus) return;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [open, restoreFocus]);

  // Trap Tab / Shift+Tab inside panelRef when this overlay is topmost
  useEffect(() => {
    if (!open || !trapFocus || typeof window === "undefined") return;
    const currentId = idRef.current;
    if (!currentId) return;

    const handleTab = (ev: KeyboardEvent) => {
      if (ev.key !== "Tab") return;
      if (!isTopOverlay(currentId)) return;
      const panel = panelRef.current;
      if (!panel) return;

      const focusables = getFocusableElements(panel);
      if (focusables.length === 0) {
        ev.preventDefault();
        panel.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) return;

      const active = document.activeElement;
      const inside = active instanceof Node && panel.contains(active);

      if (ev.shiftKey) {
        if (!inside || active === first || active === panel) {
          ev.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        ev.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleTab);
    return () => window.removeEventListener("keydown", handleTab);
  }, [open, trapFocus]);

  const handleBackdropPointerDown = useCallback((ev: ReactPointerEvent<HTMLElement>) => {
    pointerDownTargetRef.current = ev.target;
  }, []);

  const handleBackdropClick = useCallback((ev: ReactMouseEvent<HTMLElement>) => {
    const startedTarget = pointerDownTargetRef.current;
    pointerDownTargetRef.current = null;

    if (blockedRef.current) return;
    if (ev.target !== ev.currentTarget) return;
    // Block accidental close if drag started inside the dialog panel and released on backdrop
    if (startedTarget !== null && startedTarget !== ev.currentTarget) return;

    onCloseRef.current();
  }, []);

  const backdropHandlers = useMemo<OverlayBackdropHandlers>(
    () => ({
      onPointerDown: handleBackdropPointerDown,
      onClick: handleBackdropClick
    }),
    [handleBackdropPointerDown, handleBackdropClick]
  );

  return { panelRef, backdropHandlers };
}
