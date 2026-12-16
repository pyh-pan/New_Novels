import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { CreateNoteRequest, NoteTag, PatchNoteRequest, PlayerNoteDto } from "@new-novels/contracts";
import { NOTE_TAG_LABELS, NOTE_TAG_LIST } from "../lib/labels";
import { ConfirmDialog } from "./ConfirmDialog";
import { CheckIcon, CloseIcon, EditIcon, PlusIcon, TrashIcon } from "./Icons";

interface NotebookPaneProps {
  caseId: string;
  saveId: string;
  saveStatus: "active" | "solved" | "abandoned";
  notes: PlayerNoteDto[];
  focusedNoteId: string | null;
  onCreateNote: (req: CreateNoteRequest) => Promise<void>;
  onPatchNote: (noteId: string, patch: PatchNoteRequest, version: number) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
}

export function NotebookPane({
  caseId,
  saveId,
  saveStatus,
  notes,
  focusedNoteId,
  onCreateNote,
  onPatchNote,
  onDeleteNote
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

  const visibleNotes = useMemo(() => {
    const active = notes.filter((n) => !n.deletedAt);
    const filtered = activeFilter === "all" ? active : active.filter((n) => n.tag === activeFilter);
    return [...filtered].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [notes, activeFilter]);

  const handleCreate = async () => {
    const trimmed = newBody.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    try {
      await onCreateNote({
        tag: newTag,
        body: trimmed,
        sourceLabel: "手动记录",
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

  return (
    <aside className="workspace-pane notebook-pane" aria-label="侦探笔记">
      <header className="pane-head">
        <h2>侦探笔记</h2>
        <button
          type="button"
          className={`icon-btn ${showComposer ? "is-active" : ""}`}
          aria-label="新建笔记"
          title="新建手动笔记"
          onClick={() => setShowComposer((prev) => !prev)}
        >
          <PlusIcon small />
        </button>
      </header>

      <div className="notebook-filters" role="tablist" aria-label="笔记标签筛选">
        <button
          type="button"
          role="tab"
          aria-selected={activeFilter === "all"}
          className={`filter-tab ${activeFilter === "all" ? "is-active" : ""}`}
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
            className={`filter-tab ${activeFilter === tag ? "is-active" : ""}`}
            onClick={() => setActiveFilter(tag)}
          >
            {NOTE_TAG_LABELS[tag]}
          </button>
        ))}
      </div>

      <div className="notebook-list">
        {showComposer && (
          <div className="note-compose-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <select
                className="select"
                aria-label="新笔记标签"
                style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
                value={newTag}
                onChange={(ev) => setNewTag(ev.target.value as NoteTag)}
              >
                {NOTE_TAG_LIST.map((t) => (
                  <option key={t} value={t}>
                    {NOTE_TAG_LABELS[t]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="icon-btn"
                aria-label="取消新建笔记"
                onClick={() => setShowComposer(false)}
              >
                <CloseIcon small />
              </button>
            </div>
            <textarea
              className="textarea"
              rows={3}
              aria-label="新笔记正文"
              placeholder="记录你发现的线索、疑点或推理假设…"
              value={newBody}
              onChange={(ev) => setNewBody(ev.target.value)}
              onKeyDown={(ev) => {
                if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
                  ev.preventDefault();
                  void handleCreate();
                }
              }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-sm btn-primary"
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
              ? "尚无笔记。可点击右上角 + 手动记录，或在正文与对话中划选文字添加批注。"
              : `当前“${NOTE_TAG_LABELS[activeFilter]}”分类下暂无笔记。`}
          </p>
        ) : (
          visibleNotes.map((note) => {
            const isEditing = editingNoteId === note.noteId;
            const isFocused = focusedNoteId === note.noteId;
            return (
              <article
                key={note.noteId}
                className="note-item"
                style={
                  isFocused
                    ? {
                        background: "rgba(170, 139, 80, 0.14)",
                        borderRadius: 6,
                        paddingLeft: 8,
                        paddingRight: 8
                      }
                    : undefined
                }
              >
                <div className="note-item-head">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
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
                      <span className={`pill ${note.tag === "contradiction" ? "pill-oxide" : "pill-moss"}`}>
                        {NOTE_TAG_LABELS[note.tag]}
                      </span>
                    )}
                    <span className="note-item-source" title={note.sourceLabel}>
                      {note.sourceLabel}
                    </span>
                  </div>

                  <div className="note-item-actions">
                    {isEditing ? (
                      <>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label="保存修改"
                          disabled={!editBody.trim() || savingEdit}
                          onClick={() => void handleSaveEdit(note)}
                        >
                          <CheckIcon small />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label="取消编辑"
                          onClick={() => setEditingNoteId(null)}
                        >
                          <CloseIcon small />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label="编辑笔记"
                          onClick={() => beginEdit(note)}
                        >
                          <EditIcon small />
                        </button>
                        <button
                          type="button"
                          className="icon-btn danger"
                          aria-label="删除笔记"
                          onClick={() => setDeleteTarget(note)}
                        >
                          <TrashIcon small />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {note.anchor?.quoteText && (
                  <details className="note-quote-details">
                    <summary>展开原文引用</summary>
                    <blockquote>{note.anchor.quoteText}</blockquote>
                  </details>
                )}

                {isEditing ? (
                  <textarea
                    className="textarea"
                    rows={3}
                    aria-label="编辑笔记正文"
                    style={{ marginTop: 6 }}
                    value={editBody}
                    onChange={(ev) => setEditBody(ev.target.value)}
                    onKeyDown={(ev) => {
                      if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
                        ev.preventDefault();
                        void handleSaveEdit(note);
                      }
                    }}
                  />
                ) : (
                  <p className="note-body-text">{note.body}</p>
                )}
              </article>
            );
          })
        )}
      </div>

      <footer className="notebook-footer">
        <Link
          to={`/cases/${encodeURIComponent(caseId)}/accuse?saveId=${encodeURIComponent(saveId)}`}
          className="btn btn-primary notebook-accuse-cta"
        >
          {saveStatus === "solved" ? "查看结案复盘" : "提出最终指认"}
        </Link>
      </footer>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="确认删除笔记"
        description="删除后该笔记及其关联的原文高亮将无法恢复，确定要删除吗？"
        confirmLabel="确认删除"
        variant="danger"
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </aside>
  );
}
