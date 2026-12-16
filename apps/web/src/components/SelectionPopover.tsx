import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { CreateNoteRequest, HighlightColor, NoteTag } from "@new-novels/contracts";
import { computeSelectionAnchor, type DraftSelectionAnchor } from "../lib/anchors";
import { HIGHLIGHT_COLORS, NOTE_TAG_LABELS, NOTE_TAG_LIST } from "../lib/labels";
import { sha256Hex } from "../lib/sha256";
import { CloseIcon, EditIcon } from "./Icons";

interface SelectionPopoverProps {
  containerRef: RefObject<HTMLElement | null>;
  onSubmitAnchoredNote: (req: CreateNoteRequest) => Promise<void>;
}

export function SelectionPopover({ containerRef, onSubmitAnchoredNote }: SelectionPopoverProps) {
  const [draft, setDraft] = useState<DraftSelectionAnchor | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [tag, setTag] = useState<NoteTag>("comment");
  const [color, setColor] = useState<HighlightColor>("amber");
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const expandedRef = useRef(false);

  useEffect(() => {
    expandedRef.current = expanded;
  }, [expanded]);

  const dismiss = useCallback(() => {
    setDraft(null);
    setExpanded(false);
    setBody("");
    setTag("comment");
    setColor("amber");
  }, []);

  const readCurrentSelection = useCallback(() => {
    if (expandedRef.current) return;
    const root = containerRef.current;
    if (!root) return;
    const sel = window.getSelection();
    const anchor = computeSelectionAnchor(sel, root);
    if (anchor) {
      setDraft(anchor);
    } else {
      setDraft(null);
    }
  }, [containerRef]);

  useEffect(() => {
    let selectionTimer: ReturnType<typeof setTimeout> | null = null;

    const handleMouseUp = (ev: MouseEvent) => {
      if (popoverRef.current?.contains(ev.target as Node)) return;
      // Delay one tick so browser updates selection after click/double-click
      window.setTimeout(readCurrentSelection, 10);
    };

    const handleSelectionChange = () => {
      if (expandedRef.current) return;
      if (selectionTimer) clearTimeout(selectionTimer);
      selectionTimer = setTimeout(() => {
        readCurrentSelection();
      }, 140);
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        dismiss();
      }
    };

    const handleMouseDown = (ev: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(ev.target as Node)) {
        if (expandedRef.current) {
          dismiss();
        }
      }
    };

    document.addEventListener("mouseup", handleMouseUp);
    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleMouseDown);

    return () => {
      if (selectionTimer) clearTimeout(selectionTimer);
      document.removeEventListener("mouseup", handleMouseUp);
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [readCurrentSelection, dismiss]);

  if (!draft) return null;

  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1024;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 768;
  const widthEstimate = expanded ? 320 : 124;
  const left = Math.max(
    12,
    Math.min(draft.rect.left + draft.rect.width / 2 - widthEstimate / 2, viewportWidth - widthEstimate - 12)
  );
  const preferBelow = draft.rect.top < 170;
  const top = preferBelow
    ? Math.min(viewportHeight - (expanded ? 260 : 54), draft.rect.bottom + 8)
    : Math.max(12, draft.rect.top - (expanded ? 245 : 44));

  const handleSave = async () => {
    const trimmed = body.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const quoteSha256 = await sha256Hex(draft.quoteText);
      await onSubmitAnchoredNote({
        tag,
        body: trimmed,
        sourceLabel: draft.sourceLabel,
        highlightColor: color,
        anchor: {
          targetType: draft.targetType,
          targetId: draft.targetId,
          paragraphIndex: draft.paragraphIndex,
          charStart: draft.charStart,
          charEnd: draft.charEnd,
          quoteText: draft.quoteText,
          quoteSha256,
          prefixContext: draft.prefixContext,
          suffixContext: draft.suffixContext
        }
      });
      window.getSelection()?.removeAllRanges();
      dismiss();
    } finally {
      setSubmitting(false);
    }
  };

  if (!expanded) {
    return (
      <div
        ref={popoverRef}
        className="selection-popover selection-popover-compact"
        style={{ top, left }}
        role="toolbar"
        aria-label="划词操作"
      >
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={() => setExpanded(true)}
        >
          <EditIcon small />
          添加批注
        </button>
      </div>
    );
  }

  return (
    <div
      ref={popoverRef}
      className="selection-popover"
      style={{ top, left }}
      role="dialog"
      aria-label="添加划词批注"
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
        <strong style={{ fontSize: 13 }}>添加批注</strong>
        <button type="button" className="icon-btn" aria-label="关闭批注框" onClick={dismiss}>
          <CloseIcon small />
        </button>
      </div>
      <p className="selection-quote-preview">“{draft.quoteText}”</p>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <select
          className="select"
          style={{ width: "auto", minWidth: 94, padding: "4px 8px", fontSize: 12 }}
          aria-label="批注标签"
          value={tag}
          onChange={(ev) => setTag(ev.target.value as NoteTag)}
        >
          {NOTE_TAG_LIST.map((t) => (
            <option key={t} value={t}>
              {NOTE_TAG_LABELS[t]}
            </option>
          ))}
        </select>
        <div className="color-swatches" role="radiogroup" aria-label="高亮颜色">
          {HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c.value}
              type="button"
              className={`color-swatch swatch-${c.value} ${color === c.value ? "is-selected" : ""}`}
              aria-label={`高亮颜色：${c.label}`}
              aria-checked={color === c.value}
              role="radio"
              onClick={() => setColor(c.value)}
            />
          ))}
        </div>
      </div>
      <textarea
        className="textarea"
        rows={3}
        placeholder="写下你的推理批注（Cmd/Ctrl + Enter 保存）"
        aria-label="批注内容"
        value={body}
        autoFocus
        onChange={(ev) => setBody(ev.target.value)}
        onKeyDown={(ev) => {
          if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
            ev.preventDefault();
            void handleSave();
          }
        }}
      />
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 8 }}>
        <button type="button" className="btn btn-sm" onClick={dismiss}>
          取消
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={!body.trim() || submitting}
          onClick={() => {
            void handleSave();
          }}
        >
          {submitting ? "保存中…" : "保存批注"}
        </button>
      </div>
    </div>
  );
}
