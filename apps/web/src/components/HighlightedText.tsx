import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type MouseEvent as ReactMouseEvent
} from "react";
import { createPortal } from "react-dom";
import type {
  AnchorTargetType,
  NoteTag,
  PlayerNoteDto,
  TextHighlightDto
} from "@new-novels/contracts";
import { segmentTextWithHighlights } from "../lib/anchors";
import { NOTE_TAG_LABELS } from "../lib/labels";

export interface HighlightedTextProps {
  text: string;
  targetType: AnchorTargetType;
  targetId: string;
  paragraphIndex: number;
  sourceLabel: string;
  highlights: readonly TextHighlightDto[];
  notesById: ReadonlyMap<string, PlayerNoteDto>;
  flashingHighlightId?: string | null;
  onHighlightClick?: (highlight: TextHighlightDto, note: PlayerNoteDto | null) => void;
}

interface PreviewAnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

interface PreviewState {
  highlight: TextHighlightDto;
  note: PlayerNoteDto | null;
  rect: PreviewAnchorRect;
}

const NOTE_TAG_STAMP_CLASS: Record<NoteTag, string> = {
  comment: "stamp-slate",
  clue: "stamp-moss",
  testimony: "stamp-brass",
  doubt: "stamp-warm",
  contradiction: "stamp-oxide"
};

const HOVER_OPEN_DELAY_MS = 240;
const HOVER_CLOSE_DELAY_MS = 120;

function computePreviewCoords(
  rect: PreviewAnchorRect,
  cardWidth: number,
  cardHeight: number
): { top: number; left: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight : 768;
  const clampedLeft = Math.max(12, Math.min(rect.left, vw - cardWidth - 12));
  const preferAbove = rect.top > cardHeight + 16;
  const rawTop = preferAbove ? rect.top - cardHeight - 8 : rect.bottom + 8;
  const clampedTop = Math.max(12, Math.min(rawTop, vh - cardHeight - 12));
  return { top: Math.round(clampedTop), left: Math.round(clampedLeft) };
}

export function HighlightedText({
  text,
  targetType,
  targetId,
  paragraphIndex,
  sourceLabel,
  highlights,
  notesById,
  flashingHighlightId = null,
  onHighlightClick
}: HighlightedTextProps) {
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  // Dismiss hover preview immediately on any container scroll so it never detaches
  useEffect(() => {
    if (!preview) return;
    const handleScroll = () => {
      clearTimers();
      setPreview(null);
    };
    document.addEventListener("scroll", handleScroll, true);
    return () => document.removeEventListener("scroll", handleScroll, true);
  }, [preview, clearTimers]);

  useLayoutEffect(() => {
    if (!preview) {
      setCoords(null);
      return;
    }
    const el = cardRef.current;
    const width = el ? Math.max(200, Math.min(300, el.offsetWidth)) : 280;
    const height = el ? el.offsetHeight : 88;
    setCoords(computePreviewCoords(preview.rect, width, height));
  }, [preview]);

  const matchingHighlights = useMemo(
    () =>
      highlights.filter(
        (h) =>
          !h.deletedAt &&
          h.anchor.targetType === targetType &&
          h.anchor.targetId === targetId &&
          h.anchor.paragraphIndex === paragraphIndex
      ),
    [highlights, targetType, targetId, paragraphIndex]
  );

  const segments = useMemo(
    () => segmentTextWithHighlights(text, matchingHighlights),
    [text, matchingHighlights]
  );

  const isQuoteStart = useMemo(() => /^[“「『《（]/.test(text.trim()), [text]);

  const snapshotRect = (el: HTMLElement): PreviewAnchorRect => {
    const r = el.getBoundingClientRect();
    return {
      top: r.top,
      bottom: r.bottom,
      left: r.left,
      right: r.right,
      width: r.width,
      height: r.height
    };
  };

  const showPreviewNow = useCallback(
    (hl: TextHighlightDto, el: HTMLElement) => {
      const note = hl.noteId ? (notesById.get(hl.noteId) ?? null) : null;
      const rect = snapshotRect(el);
      setPreview({ highlight: hl, note, rect });
      setCoords(computePreviewCoords(rect, 280, 88));
    },
    [notesById]
  );

  const scheduleOpenPreview = useCallback(
    (hl: TextHighlightDto, ev: ReactMouseEvent<HTMLElement>) => {
      clearTimers();
      const targetEl = ev.currentTarget;
      openTimerRef.current = window.setTimeout(() => {
        openTimerRef.current = null;
        if (!targetEl.isConnected) return;
        showPreviewNow(hl, targetEl);
      }, HOVER_OPEN_DELAY_MS);
    },
    [clearTimers, showPreviewNow]
  );

  const scheduleClosePreview = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setPreview(null);
    }, HOVER_CLOSE_DELAY_MS);
  }, []);

  const handleFocusPreview = useCallback(
    (hl: TextHighlightDto, ev: ReactFocusEvent<HTMLElement>) => {
      clearTimers();
      showPreviewNow(hl, ev.currentTarget);
    },
    [clearTimers, showPreviewNow]
  );

  const portalNode =
    preview && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={cardRef}
            className="portal-preview-card"
            role="tooltip"
            style={
              coords
                ? { top: coords.top, left: coords.left }
                : { top: -9999, left: -9999 }
            }
            onMouseEnter={() => {
              if (closeTimerRef.current !== null) {
                window.clearTimeout(closeTimerRef.current);
                closeTimerRef.current = null;
              }
            }}
            onMouseLeave={scheduleClosePreview}
          >
            {preview.note ? (
              <>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    marginBottom: 4
                  }}
                >
                  <span className={`stamp ${NOTE_TAG_STAMP_CLASS[preview.note.tag]}`}>
                    {NOTE_TAG_LABELS[preview.note.tag]}
                  </span>
                  <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>点击定位笔记</span>
                </div>
                <div>{preview.note.body}</div>
              </>
            ) : (
              <>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    marginBottom: 4
                  }}
                >
                  <span className="stamp stamp-brass">高亮摘录</span>
                  <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>原文标记</span>
                </div>
                <div style={{ color: "var(--ink-soft)" }}>
                  “{preview.highlight.anchor.quoteText}”
                </div>
              </>
            )}
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <p
        className={isQuoteStart ? "is-quote-start" : undefined}
        data-anchor-target-type={targetType}
        data-anchor-target-id={targetId}
        data-paragraph-index={paragraphIndex}
        data-anchor-source-label={sourceLabel}
      >
        {segments.map((seg) => {
          if (seg.highlights.length === 0 || !seg.primaryColor) {
            return <span key={`${seg.start}-${seg.end}`}>{seg.text}</span>;
          }
          const primary = seg.highlights[seg.highlights.length - 1]!;
          const linkedNote = primary.noteId ? (notesById.get(primary.noteId) ?? null) : null;
          const isFlashing =
            flashingHighlightId !== null &&
            seg.highlights.some((h) => h.highlightId === flashingHighlightId);
          const isActive = preview?.highlight.highlightId === primary.highlightId;

          return (
            <mark
              key={`${seg.start}-${seg.end}-${primary.highlightId}`}
              className={`nn-mark c-${seg.primaryColor} hl-${seg.primaryColor}${isActive ? " is-active" : ""}${isFlashing ? " is-flashing" : ""}`}
              tabIndex={0}
              data-highlight-id={primary.highlightId}
              data-note-id={linkedNote?.noteId ?? ""}
              onMouseEnter={(ev) => scheduleOpenPreview(primary, ev)}
              onMouseLeave={scheduleClosePreview}
              onFocus={(ev) => handleFocusPreview(primary, ev)}
              onBlur={scheduleClosePreview}
              onClick={(ev) => {
                ev.stopPropagation();
                clearTimers();
                setPreview(null);
                onHighlightClick?.(primary, linkedNote);
              }}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" || ev.key === " ") {
                  ev.preventDefault();
                  clearTimers();
                  setPreview(null);
                  onHighlightClick?.(primary, linkedNote);
                } else if (ev.key === "Escape") {
                  clearTimers();
                  setPreview(null);
                }
              }}
            >
              {seg.text}
            </mark>
          );
        })}
      </p>
      {portalNode}
    </>
  );
}
