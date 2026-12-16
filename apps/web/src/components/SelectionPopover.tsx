import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject
} from "react";
import { createPortal } from "react-dom";
import type {
  AnchorRef,
  AnchorTargetType,
  CreateNoteRequest,
  HighlightColor,
  NoteTag
} from "@new-novels/contracts";
import { computeSelectionAnchor, type DraftSelectionAnchor } from "../lib/anchors";
import { HIGHLIGHT_COLORS, NOTE_TAG_LABELS, NOTE_TAG_LIST } from "../lib/labels";
import { sha256Hex } from "../lib/sha256";
import { CloseIcon, EditIcon, MessageIcon } from "./Icons";

export interface SelectionPopoverProps {
  containerRef: RefObject<HTMLElement | null>;
  onSubmitAnchoredNote: (req: CreateNoteRequest) => Promise<void>;
  onQuickHighlight: (
    anchor: AnchorRef,
    color: HighlightColor,
    sourceLabel: string
  ) => Promise<void>;
  onQuoteToQuestion: (quoteText: string, targetType: AnchorTargetType) => void;
}

const SWATCH_SHORTCUT_COLORS: readonly HighlightColor[] = [
  "amber",
  "sage",
  "crimson",
  "slate"
];

function computePopoverCoords(
  rect: DraftSelectionAnchor["rect"],
  width: number,
  height: number
): { top: number; left: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight : 768;
  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, vw - width - 12));
  const preferAbove = rect.top > height + 16;
  const rawTop = preferAbove ? rect.top - height - 8 : rect.bottom + 8;
  const top = Math.max(12, Math.min(rawTop, vh - height - 12));
  return { top: Math.round(top), left: Math.round(left) };
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return el instanceof HTMLElement && el.isContentEditable;
}

export function SelectionPopover({
  containerRef,
  onSubmitAnchoredNote,
  onQuickHighlight,
  onQuoteToQuestion
}: SelectionPopoverProps) {
  const [draft, setDraft] = useState<DraftSelectionAnchor | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [tag, setTag] = useState<NoteTag>("comment");
  const [color, setColor] = useState<HighlightColor>("amber");
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const expandedRef = useRef(false);
  const draftRef = useRef<DraftSelectionAnchor | null>(null);
  const submittingRef = useRef(false);

  expandedRef.current = expanded;
  draftRef.current = draft;
  submittingRef.current = submitting;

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

  const buildAnchorRef = useCallback(async (source: DraftSelectionAnchor): Promise<AnchorRef> => {
    const quoteSha256 = await sha256Hex(source.quoteText);
    return {
      targetType: source.targetType,
      targetId: source.targetId,
      paragraphIndex: source.paragraphIndex,
      charStart: source.charStart,
      charEnd: source.charEnd,
      quoteText: source.quoteText,
      quoteSha256,
      prefixContext: source.prefixContext,
      suffixContext: source.suffixContext
    };
  }, []);

  const handleQuickHighlight = useCallback(
    async (pickedColor: HighlightColor) => {
      const current = draftRef.current;
      if (!current || submittingRef.current) return;
      setSubmitting(true);
      try {
        const anchor = await buildAnchorRef(current);
        await onQuickHighlight(anchor, pickedColor, current.sourceLabel);
        window.getSelection()?.removeAllRanges();
        dismiss();
      } catch {
        // Parent displays error toast; keep popover dismissible
      } finally {
        setSubmitting(false);
      }
    },
    [buildAnchorRef, onQuickHighlight, dismiss]
  );

  const handleQuoteToQuestion = useCallback(() => {
    const current = draftRef.current;
    if (!current) return;
    window.getSelection()?.removeAllRanges();
    dismiss();
    onQuoteToQuestion(current.quoteText, current.targetType);
  }, [dismiss, onQuoteToQuestion]);

  useEffect(() => {
    let selectionTimer: number | null = null;
    let mouseUpTimer: number | null = null;

    const handleMouseUp = (ev: MouseEvent) => {
      if (popoverRef.current?.contains(ev.target as Node)) return;
      if (mouseUpTimer !== null) window.clearTimeout(mouseUpTimer);
      mouseUpTimer = window.setTimeout(() => {
        mouseUpTimer = null;
        readCurrentSelection();
      }, 10);
    };

    const handleSelectionChange = () => {
      if (expandedRef.current) return;
      if (selectionTimer !== null) window.clearTimeout(selectionTimer);
      selectionTimer = window.setTimeout(() => {
        selectionTimer = null;
        readCurrentSelection();
      }, 140);
    };

    const handlePointerDown = (ev: PointerEvent) => {
      if (!draftRef.current) return;
      if (popoverRef.current && !popoverRef.current.contains(ev.target as Node)) {
        if (expandedRef.current) {
          dismiss();
        }
      }
    };

    const handleScroll = () => {
      if (draftRef.current && !expandedRef.current) {
        dismiss();
      }
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (!draftRef.current) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        dismiss();
        return;
      }
      if (
        !expandedRef.current &&
        !ev.metaKey &&
        !ev.ctrlKey &&
        !ev.altKey &&
        !isEditableElement(document.activeElement)
      ) {
        const digitIdx = ["1", "2", "3", "4"].indexOf(ev.key);
        if (digitIdx !== -1) {
          const pickedColor = SWATCH_SHORTCUT_COLORS[digitIdx];
          if (pickedColor) {
            ev.preventDefault();
            void handleQuickHighlight(pickedColor);
          }
        }
      }
    };

    document.addEventListener("mouseup", handleMouseUp);
    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("scroll", handleScroll, true);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      if (selectionTimer !== null) window.clearTimeout(selectionTimer);
      if (mouseUpTimer !== null) window.clearTimeout(mouseUpTimer);
      document.removeEventListener("mouseup", handleMouseUp);
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("scroll", handleScroll, true);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [readCurrentSelection, dismiss, handleQuickHighlight]);

  useLayoutEffect(() => {
    if (!draft) {
      setCoords(null);
      return;
    }
    const el = popoverRef.current;
    const width = el && el.offsetWidth > 0 ? el.offsetWidth : expanded ? 320 : 276;
    const height = el && el.offsetHeight > 0 ? el.offsetHeight : expanded ? 236 : 42;
    setCoords(computePopoverCoords(draft.rect, width, height));
  }, [draft, expanded]);

  if (!draft || typeof document === "undefined") return null;

  const fallbackCoords = computePopoverCoords(
    draft.rect,
    expanded ? 320 : 276,
    expanded ? 236 : 42
  );
  const pos = coords ?? fallbackCoords;

  const handleSave = async () => {
    const trimmed = body.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const anchor = await buildAnchorRef(draft);
      await onSubmitAnchoredNote({
        tag,
        body: trimmed,
        sourceLabel: draft.sourceLabel,
        highlightColor: color,
        anchor
      });
      window.getSelection()?.removeAllRanges();
      dismiss();
    } catch {
      // Parent displays error toast
    } finally {
      setSubmitting(false);
    }
  };

  if (!expanded) {
    return createPortal(
      <div
        ref={popoverRef}
        className="selection-bar"
        style={{ top: pos.top, left: pos.left }}
        role="toolbar"
        aria-label="划词操作"
        onMouseDown={(ev) => ev.preventDefault()}
      >
        <div className="swatch-row" title="点击色点直接高亮（快捷键 1–4）">
          {HIGHLIGHT_COLORS.map((c, idx) => (
            <button
              key={c.value}
              type="button"
              className={`swatch-btn swatch-${c.value}`}
              disabled={submitting}
              aria-label={`直接高亮：${c.label}（快捷键 ${idx + 1}）`}
              title={`${c.label}高亮（按 ${idx + 1}）`}
              onClick={() => {
                void handleQuickHighlight(c.value);
              }}
            />
          ))}
        </div>
        <span className="topbar-sep" style={{ height: 18 }} aria-hidden="true" />
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          disabled={submitting}
          onClick={() => setExpanded(true)}
        >
          <EditIcon size={13} />
          <span>批注</span>
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          disabled={submitting}
          onClick={handleQuoteToQuestion}
        >
          <MessageIcon size={13} />
          <span>追问</span>
        </button>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div
      ref={popoverRef}
      className="selection-bar is-expanded"
      style={{ top: pos.top, left: pos.left }}
      role="dialog"
      aria-label="添加划词批注"
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong style={{ fontSize: 13 }}>添加划词批注</strong>
        <button
          type="button"
          className="icon-btn icon-btn-sm"
          aria-label="关闭批注框"
          onClick={dismiss}
        >
          <CloseIcon size={14} />
        </button>
      </div>
      <p className="selection-quote-preview" style={{ margin: 0 }}>
        “{draft.quoteText}”
      </p>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8
        }}
      >
        <select
          className="select"
          style={{ width: "auto", minWidth: 92, padding: "4px 8px", fontSize: 12 }}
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
        <div className="swatch-row" role="radiogroup" aria-label="高亮颜色">
          {HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c.value}
              type="button"
              className={`swatch-btn swatch-${c.value} ${color === c.value ? "is-selected" : ""}`}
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
        placeholder="写下批注内容（Cmd/Ctrl + Enter 保存）…"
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
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
        <button type="button" className="btn btn-ghost btn-xs" onClick={dismiss}>
          取消
        </button>
        <button
          type="button"
          className="btn btn-primary btn-xs"
          disabled={!body.trim() || submitting}
          onClick={() => {
            void handleSave();
          }}
        >
          {submitting ? "保存中…" : "保存批注"}
        </button>
      </div>
    </div>,
    document.body
  );
}
