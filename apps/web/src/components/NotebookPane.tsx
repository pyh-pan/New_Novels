import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type {
  AnchorRef,
  CreateNoteRequest,
  GameSaveSnapshot,
  NoteTag,
  PatchNoteRequest,
  PlayerNoteDto
} from "@new-novels/contracts";
import { NOTE_TAG_LABELS, NOTE_TAG_LIST } from "../lib/labels";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  ArrowUpRightIcon,
  CheckIcon,
  CloseIcon,
  EditIcon,
  MessageIcon,
  NotebookIcon,
  PlusIcon,
  ScaleIcon,
  TrashIcon
} from "./Icons";

export interface FocusNoteRequest {
  noteId: string;
  nonce: number;
}

export interface FocusDossierRequest {
  entityKey: string;
  nonce: number;
}

export interface NotebookPaneProps {
  caseId: string;
  saveId: string;
  saveStatus: "active" | "solved" | "abandoned";
  rightTab: "notes" | "dossier";
  onRightTabChange: (tab: "notes" | "dossier") => void;
  notes: PlayerNoteDto[];
  discoveries: GameSaveSnapshot["discoveries"];
  focusNoteRequest?: FocusNoteRequest | null;
  focusDossierRequest?: FocusDossierRequest | null;
  newNoteTriggerNonce?: number;
  recentDossierKeys?: ReadonlySet<string>;
  onCreateNote: (req: CreateNoteRequest) => Promise<void>;
  onPatchNote: (noteId: string, patch: PatchNoteRequest, version: number) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onJumpToAnchor: (anchor: AnchorRef, highlightId: string | null) => void;
  onCiteText: (text: string) => void;
}

const NOTE_TAG_STAMP_CLASS: Record<NoteTag, string> = {
  comment: "stamp-slate",
  clue: "stamp-moss",
  testimony: "stamp-brass",
  doubt: "stamp-warm",
  contradiction: "stamp-oxide"
};

function isNoteTag(val: string): val is NoteTag {
  return (
    val === "comment" ||
    val === "clue" ||
    val === "testimony" ||
    val === "doubt" ||
    val === "contradiction"
  );
}

function resolveStampMeta(tag: string): { label: string; cls: string } {
  if (isNoteTag(tag)) {
    return { label: NOTE_TAG_LABELS[tag], cls: NOTE_TAG_STAMP_CLASS[tag] };
  }
  return { label: tag || "线索", cls: "stamp-moss" };
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

export function NotebookPane({
  caseId,
  saveId,
  saveStatus,
  rightTab,
  onRightTabChange,
  notes,
  discoveries,
  focusNoteRequest = null,
  focusDossierRequest = null,
  newNoteTriggerNonce = 0,
  recentDossierKeys,
  onCreateNote,
  onPatchNote,
  onDeleteNote,
  onJumpToAnchor,
  onCiteText
}: NotebookPaneProps) {
  const [activeFilter, setActiveFilter] = useState<NoteTag | "all">("all");
  const [showComposer, setShowComposer] = useState(false);
  const [newTag, setNewTag] = useState<NoteTag>("clue");
  const [newBody, setNewBody] = useState("");
  const [creating, setCreating] = useState(false);

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editTag, setEditTag] = useState<NoteTag>("clue");
  const [editBody, setEditBody] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<PlayerNoteDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [savingClueKey, setSavingClueKey] = useState<string | null>(null);
  const [flashingNoteId, setFlashingNoteId] = useState<string | null>(null);
  const [flashingDossierKey, setFlashingDossierKey] = useState<string | null>(null);

  const notesScrollRef = useRef<HTMLDivElement | null>(null);
  const dossierScrollRef = useRef<HTMLDivElement | null>(null);
  const newNoteTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const handledFocusNoteNonceRef = useRef<number | null>(null);
  const handledFocusDossierNonceRef = useRef<number | null>(null);
  const noteFlashTimerRef = useRef<number | null>(null);
  const dossierFlashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noteFlashTimerRef.current !== null) {
        window.clearTimeout(noteFlashTimerRef.current);
      }
      if (dossierFlashTimerRef.current !== null) {
        window.clearTimeout(dossierFlashTimerRef.current);
      }
    };
  }, []);

  const activeNotes = useMemo(
    () =>
      notes
        .filter((n) => !n.deletedAt)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [notes]
  );

  const visibleNotes = useMemo(
    () =>
      activeFilter === "all"
        ? activeNotes
        : activeNotes.filter((n) => n.tag === activeFilter),
    [activeNotes, activeFilter]
  );

  const factsByKey = useMemo(
    () => new Map(discoveries.facts.map((f) => [f.key, f.text])),
    [discoveries.facts]
  );

  const dossierCount = discoveries.clues.length + discoveries.contradictions.length;

  // Open and auto-focus new note composer when keyboard shortcut `n` triggers
  useEffect(() => {
    if (newNoteTriggerNonce === 0) return;
    onRightTabChange("notes");
    setShowComposer(true);
    const raf = window.requestAnimationFrame(() => {
      newNoteTextareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [newNoteTriggerNonce, onRightTabChange]);

  // Auto-focus new note textarea whenever composer opens
  useEffect(() => {
    if (!showComposer || rightTab !== "notes") return;
    const raf = window.requestAnimationFrame(() => {
      newNoteTextareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [showComposer, rightTab]);

  // Handle focusNoteRequest (from clicking a highlight mark or Cmd+K)
  useEffect(() => {
    if (!focusNoteRequest) return;
    if (handledFocusNoteNonceRef.current === focusNoteRequest.nonce) return;

    const targetNote = activeNotes.find((n) => n.noteId === focusNoteRequest.noteId);
    if (targetNote && activeFilter !== "all" && targetNote.tag !== activeFilter) {
      setActiveFilter("all");
      return; // Re-run effect once filter clears and card is mounted
    }

    if (rightTab !== "notes") {
      onRightTabChange("notes");
      return; // Re-run effect once notes tab is mounted
    }

    handledFocusNoteNonceRef.current = focusNoteRequest.nonce;

    if (noteFlashTimerRef.current !== null) {
      window.clearTimeout(noteFlashTimerRef.current);
    }
    setFlashingNoteId(focusNoteRequest.noteId);
    noteFlashTimerRef.current = window.setTimeout(() => {
      noteFlashTimerRef.current = null;
      setFlashingNoteId(null);
    }, 1450);

    const raf = window.requestAnimationFrame(() => {
      const card = notesScrollRef.current?.querySelector<HTMLElement>(
        `[data-note-card="${escapeAttrValue(focusNoteRequest.noteId)}"]`
      );
      if (card && typeof card.scrollIntoView === "function") {
        card.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });

    return () => window.cancelAnimationFrame(raf);
  }, [focusNoteRequest, activeNotes, activeFilter, rightTab, onRightTabChange]);

  // Handle focusDossierRequest (from clicking discovery chips or Cmd+K)
  useEffect(() => {
    if (!focusDossierRequest) return;
    if (handledFocusDossierNonceRef.current === focusDossierRequest.nonce) return;

    if (rightTab !== "dossier") {
      onRightTabChange("dossier");
      return;
    }

    handledFocusDossierNonceRef.current = focusDossierRequest.nonce;

    if (dossierFlashTimerRef.current !== null) {
      window.clearTimeout(dossierFlashTimerRef.current);
    }
    setFlashingDossierKey(focusDossierRequest.entityKey);
    dossierFlashTimerRef.current = window.setTimeout(() => {
      dossierFlashTimerRef.current = null;
      setFlashingDossierKey(null);
    }, 2200);

    const raf = window.requestAnimationFrame(() => {
      const card = dossierScrollRef.current?.querySelector<HTMLElement>(
        `[data-dossier-key="${escapeAttrValue(focusDossierRequest.entityKey)}"]`
      );
      if (card && typeof card.scrollIntoView === "function") {
        card.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });

    return () => window.cancelAnimationFrame(raf);
  }, [focusDossierRequest, rightTab, onRightTabChange]);

  const handleCreate = async () => {
    const trimmed = newBody.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    try {
      await onCreateNote({
        tag: newTag,
        body: trimmed,
        sourceLabel: "侦探手记",
        highlightColor: "amber"
      });
      setNewBody("");
      setShowComposer(false);
    } finally {
      setCreating(false);
    }
  };

  const beginEdit = (note: PlayerNoteDto) => {
    setEditingNoteId(note.noteId);
    setEditTag(note.tag);
    setEditBody(note.body);
  };

  const handleSaveEdit = async (note: PlayerNoteDto) => {
    const trimmed = editBody.trim();
    if (!trimmed || savingEdit) return;
    setSavingEdit(true);
    try {
      await onPatchNote(note.noteId, { tag: editTag, body: trimmed }, note.version);
      setEditingNoteId(null);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await onDeleteNote(deleteTarget.noteId);
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const handleSaveClueAsNote = async (
    clue: GameSaveSnapshot["discoveries"]["clues"][number]
  ) => {
    if (savingClueKey) return;
    setSavingClueKey(clue.key);
    try {
      await onCreateNote({
        tag: isNoteTag(clue.tag) ? clue.tag : "clue",
        body: `${clue.title}：${clue.text}`,
        sourceLabel: clue.sourceLabel || "卷宗线索",
        highlightColor: "sage"
      });
    } finally {
      setSavingClueKey(null);
    }
  };

  const accuseHref = `/cases/${encodeURIComponent(caseId)}/accuse?saveId=${encodeURIComponent(saveId)}`;

  return (
    <aside className="rail-pane" aria-label="笔记与卷宗">
      <div className="rail-head">
        <div className="seg-tabs" role="tablist" aria-label="笔记与卷宗切换">
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === "notes"}
            className={`seg-tab ${rightTab === "notes" ? "is-active" : ""}`}
            onClick={() => onRightTabChange("notes")}
          >
            <span>笔记</span>
            <span className="seg-count">{activeNotes.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === "dossier"}
            className={`seg-tab ${rightTab === "dossier" ? "is-active" : ""}`}
            onClick={() => onRightTabChange("dossier")}
          >
            <span>卷宗</span>
            <span className="seg-count">{dossierCount}</span>
          </button>
        </div>

        <div className="rail-head-actions">
          {rightTab === "notes" && (
            <button
              type="button"
              className={`icon-btn icon-btn-sm ${showComposer ? "is-active" : ""}`}
              aria-label="新建笔记"
              title="新建笔记（n）"
              onClick={() => setShowComposer((prev) => !prev)}
            >
              <PlusIcon size={16} />
            </button>
          )}
        </div>
      </div>

      {rightTab === "notes" ? (
        <>
          <div className="filter-rail" role="tablist" aria-label="按标签筛选笔记">
            <button
              type="button"
              role="tab"
              aria-selected={activeFilter === "all"}
              className={`filter-pill ${activeFilter === "all" ? "is-active" : ""}`}
              onClick={() => setActiveFilter("all")}
            >
              全部
            </button>
            {NOTE_TAG_LIST.map((tag) => (
              <button
                key={tag}
                type="button"
                role="tab"
                aria-selected={activeFilter === tag}
                className={`filter-pill ${activeFilter === tag ? "is-active" : ""}`}
                onClick={() => setActiveFilter(tag)}
              >
                {NOTE_TAG_LABELS[tag]}
              </button>
            ))}
          </div>

          <div ref={notesScrollRef} id="notes-scroll" className="right-scroll">
            {showComposer && (
              <div className="note-compose-card">
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    marginBottom: 8
                  }}
                >
                  <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-soft)" }}>
                    新建推理笔记
                  </span>
                  <select
                    className="select"
                    aria-label="新笔记标签"
                    style={{ width: "auto", padding: "2px 8px", fontSize: 12 }}
                    value={newTag}
                    onChange={(ev) => setNewTag(ev.target.value as NoteTag)}
                  >
                    {NOTE_TAG_LIST.map((t) => (
                      <option key={t} value={t}>
                        {NOTE_TAG_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>
                <textarea
                  ref={newNoteTextareaRef}
                  id="new-note-textarea"
                  className="textarea"
                  rows={3}
                  aria-label="新笔记正文"
                  placeholder="写下你的推理判断或关键疑点（Cmd/Ctrl + Enter 保存）…"
                  value={newBody}
                  onChange={(ev) => setNewBody(ev.target.value)}
                  onKeyDown={(ev) => {
                    if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
                      ev.preventDefault();
                      void handleCreate();
                    } else if (ev.key === "Escape") {
                      ev.preventDefault();
                      setShowComposer(false);
                    }
                  }}
                />
                <div
                  style={{
                    display: "flex",
                    justifyContent: "flex-end",
                    gap: 6,
                    marginTop: 8
                  }}
                >
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => setShowComposer(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    disabled={!newBody.trim() || creating}
                    onClick={() => void handleCreate()}
                  >
                    {creating ? "保存中…" : "保存笔记"}
                  </button>
                </div>
              </div>
            )}

            {visibleNotes.length === 0 ? (
              <p className="muted" style={{ fontSize: 13, padding: "8px 4px" }}>
                {activeFilter === "all"
                  ? "尚无笔记。点击右上角 + 或按 n 随时记录，也可在正文或对话中划选文字添加批注。"
                  : `当前「${NOTE_TAG_LABELS[activeFilter]}」分类下暂无笔记。`}
              </p>
            ) : (
              visibleNotes.map((note) => {
                const isEditing = editingNoteId === note.noteId;
                const isFlashing = flashingNoteId === note.noteId;
                const tm = resolveStampMeta(note.tag);
                const anchor = note.anchor;
                return (
                  <article
                    key={note.noteId}
                    className={`note-card ${isFlashing ? "is-flashing" : ""}`}
                    data-note-card={note.noteId}
                  >
                    <div className="note-card-head">
                      <div className="note-card-meta">
                        {isEditing ? (
                          <select
                            className="select"
                            aria-label="编辑笔记标签"
                            style={{ width: "auto", padding: "2px 6px", fontSize: 12 }}
                            value={editTag}
                            onChange={(ev) => setEditTag(ev.target.value as NoteTag)}
                          >
                            {NOTE_TAG_LIST.map((t) => (
                              <option key={t} value={t}>
                                {NOTE_TAG_LABELS[t]}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className={`stamp ${tm.cls}`}>{tm.label}</span>
                        )}
                        <span className="note-source-label" title={note.sourceLabel}>
                          {note.sourceLabel}
                        </span>
                      </div>

                      <div className="note-actions">
                        {isEditing ? (
                          <>
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm"
                              aria-label="保存修改"
                              title="保存修改"
                              disabled={!editBody.trim() || savingEdit}
                              onClick={() => void handleSaveEdit(note)}
                            >
                              <CheckIcon size={14} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm"
                              aria-label="取消编辑"
                              title="取消编辑"
                              onClick={() => setEditingNoteId(null)}
                            >
                              <CloseIcon size={14} />
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm"
                              aria-label="引用此笔记追问"
                              title="引用追问"
                              onClick={() =>
                                onCiteText(
                                  `关于我记录的这条疑点（${note.body.slice(0, 32)}），你能说明一下吗？`
                                )
                              }
                            >
                              <MessageIcon size={13} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm"
                              aria-label="编辑笔记"
                              title="编辑笔记"
                              onClick={() => beginEdit(note)}
                            >
                              <EditIcon size={13} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm icon-btn-danger"
                              aria-label="删除笔记"
                              title="删除笔记"
                              onClick={() => setDeleteTarget(note)}
                            >
                              <TrashIcon size={13} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {anchor?.quoteText && (
                      <button
                        type="button"
                        className="note-quote-jump"
                        title={
                          anchor.targetType === "turn"
                            ? "点击定位回对应对话段落"
                            : "点击定位回正文对应段落"
                        }
                        onClick={() => onJumpToAnchor(anchor, note.highlightId)}
                      >
                        <span className="note-quote-jump-text">“{anchor.quoteText}”</span>
                        <span className="note-quote-jump-tag">
                          <span>{anchor.targetType === "turn" ? "对话" : "原文"}</span>
                          <ArrowUpRightIcon size={11} />
                        </span>
                      </button>
                    )}

                    {isEditing ? (
                      <textarea
                        className="textarea"
                        rows={3}
                        aria-label="编辑笔记正文"
                        style={{ marginTop: 6 }}
                        value={editBody}
                        autoFocus
                        onChange={(ev) => setEditBody(ev.target.value)}
                        onKeyDown={(ev) => {
                          if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
                            ev.preventDefault();
                            void handleSaveEdit(note);
                          } else if (ev.key === "Escape") {
                            ev.preventDefault();
                            setEditingNoteId(null);
                          }
                        }}
                      />
                    ) : (
                      <p className="note-body">{note.body}</p>
                    )}
                  </article>
                );
              })
            )}
          </div>
        </>
      ) : (
        <div ref={dossierScrollRef} id="dossier-scroll" className="right-scroll">
          {discoveries.contradictions.length > 0 && (
            <>
              <div className="dossier-section-title">
                <span>已发现矛盾（{discoveries.contradictions.length}）</span>
              </div>
              {discoveries.contradictions.map((c) => {
                const linkedFacts = c.factKeys
                  .map((fk) => factsByKey.get(fk))
                  .filter((t): t is string => Boolean(t));
                const isHighlighted =
                  flashingDossierKey === c.key || Boolean(recentDossierKeys?.has(c.key));
                return (
                  <div
                    key={c.key}
                    className={`contra-card ${isHighlighted ? "is-new" : ""}`}
                    data-dossier-key={c.key}
                  >
                    <div className="contra-title">{c.title}</div>
                    <p className="contra-desc">{c.description}</p>
                    {linkedFacts.length > 0 && (
                      <ul
                        style={{
                          margin: "6px 0 0",
                          paddingLeft: 16,
                          fontSize: 11.5,
                          lineHeight: 1.5,
                          color: "var(--ink-muted)"
                        }}
                      >
                        {linkedFacts.map((factText, idx) => (
                          <li key={idx}>{factText}</li>
                        ))}
                      </ul>
                    )}
                    <div className="clue-card-actions" style={{ marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() =>
                          onCiteText(`关于「${c.title}」这处矛盾，你怎么解释？`)
                        }
                      >
                        <MessageIcon size={12} />
                        <span>举证逼问</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </>
          )}

          <div className="dossier-section-title" style={{ marginTop: 4 }}>
            <span>已获取线索（{discoveries.clues.length}）</span>
          </div>

          {discoveries.clues.length === 0 ? (
            <p className="muted" style={{ fontSize: 13, padding: "4px 2px" }}>
              调查中发现的物证与关键线索将自动归档于此。
            </p>
          ) : (
            discoveries.clues.map((c) => {
              const tm = resolveStampMeta(c.tag);
              const isHighlighted =
                flashingDossierKey === c.key || Boolean(recentDossierKeys?.has(c.key));
              return (
                <div
                  key={c.key}
                  className={`clue-card ${isHighlighted ? "is-new" : ""}`}
                  data-dossier-key={c.key}
                >
                  <div className="clue-card-head">
                    <h4 className="clue-title">{c.title}</h4>
                    <span className={`stamp ${tm.cls}`}>{tm.label}</span>
                  </div>
                  <p className="clue-text">{c.text}</p>
                  <div className="clue-card-actions">
                    <span
                      style={{
                        fontSize: 11,
                        color: "var(--ink-muted)",
                        marginRight: "auto",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap"
                      }}
                      title={c.sourceLabel}
                    >
                      {c.sourceLabel}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() =>
                        onCiteText(
                          `关于「${c.title}」（${c.text.slice(0, 28)}），你能详细说说吗？`
                        )
                      }
                    >
                      <MessageIcon size={12} />
                      <span>引用追问</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      disabled={savingClueKey === c.key}
                      onClick={() => void handleSaveClueAsNote(c)}
                    >
                      <NotebookIcon size={12} />
                      <span>{savingClueKey === c.key ? "保存中…" : "转存笔记"}</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}

          <details className="facts-disclosure">
            <summary>已核实客观事实（{discoveries.facts.length} 条）</summary>
            {discoveries.facts.length > 0 ? (
              <ul className="facts-list">
                {discoveries.facts.map((f) => (
                  <li key={f.key}>{f.text}</li>
                ))}
              </ul>
            ) : (
              <p className="muted" style={{ fontSize: 12, margin: "8px 0 0" }}>
                尚未核实客观事实。
              </p>
            )}
          </details>
        </div>
      )}

      <footer className="right-footer">
        <Link
          to={accuseHref}
          className="btn btn-primary"
          style={{ width: "100%", height: 38 }}
        >
          <ScaleIcon size={15} />
          <span>{saveStatus === "solved" ? "查看结案复盘" : "提出最终指认"}</span>
        </Link>
      </footer>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="确认删除笔记"
        description="删除后该笔记及其关联的原文高亮将无法恢复，确定要删除吗？"
        confirmLabel="确认删除"
        cancelLabel="保留"
        variant="danger"
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </aside>
  );
}
