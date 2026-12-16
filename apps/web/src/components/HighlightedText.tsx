import { useMemo, useState, type MouseEvent } from "react";
import type { AnchorTargetType, PlayerNoteDto, TextHighlightDto } from "@new-novels/contracts";
import { segmentTextWithHighlights } from "../lib/anchors";
import { NOTE_TAG_LABELS } from "../lib/labels";

interface HighlightedTextProps {
  text: string;
  targetType: AnchorTargetType;
  targetId: string;
  paragraphIndex: number;
  sourceLabel: string;
  highlights: readonly TextHighlightDto[];
  notesById: ReadonlyMap<string, PlayerNoteDto>;
  onHighlightClick?: (highlight: TextHighlightDto, note: PlayerNoteDto | null) => void;
}

interface PreviewState {
  highlight: TextHighlightDto;
  note: PlayerNoteDto | null;
  top: number;
  left: number;
}

export function HighlightedText({
  text,
  targetType,
  targetId,
  paragraphIndex,
  sourceLabel,
  highlights,
  notesById,
  onHighlightClick
}: HighlightedTextProps) {
  const [preview, setPreview] = useState<PreviewState | null>(null);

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

  const openPreview = (hl: TextHighlightDto, ev: MouseEvent<HTMLElement>) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const note = hl.noteId ? notesById.get(hl.noteId) ?? null : null;
    const clampedLeft = Math.max(12, Math.min(rect.left, window.innerWidth - 320));
    const top = rect.bottom + 8 > window.innerHeight - 110 ? Math.max(12, rect.top - 96) : rect.bottom + 8;
    setPreview({ highlight: hl, note, top, left: clampedLeft });
  };

  return (
    <p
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
        const linkedNote = primary.noteId ? notesById.get(primary.noteId) ?? null : null;
        return (
          <mark
            key={`${seg.start}-${seg.end}-${primary.highlightId}`}
            className={`nn-mark hl-${seg.primaryColor} ${
              preview?.highlight.highlightId === primary.highlightId ? "is-active" : ""
            }`}
            tabIndex={0}
            data-highlight-id={primary.highlightId}
            title={linkedNote ? linkedNote.body : "查看批注"}
            onMouseEnter={(ev) => openPreview(primary, ev)}
            onMouseLeave={() => setPreview(null)}
            onClick={(ev) => {
              ev.stopPropagation();
              openPreview(primary, ev);
              onHighlightClick?.(primary, linkedNote);
            }}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                onHighlightClick?.(primary, linkedNote);
              } else if (ev.key === "Escape") {
                setPreview(null);
              }
            }}
          >
            {seg.text}
          </mark>
        );
      })}
      {preview && (
        <span
          className="annotation-preview-card"
          role="tooltip"
          style={{ top: preview.top, left: preview.left }}
        >
          {preview.note ? (
            <>
              <span className="pill pill-brass" style={{ marginBottom: 4 }}>
                {NOTE_TAG_LABELS[preview.note.tag]}
              </span>
              <div>{preview.note.body}</div>
            </>
          ) : (
            <span className="muted">已高亮标记原文</span>
          )}
        </span>
      )}
    </p>
  );
}
