import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent
} from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type {
  AnchorRef,
  AnchorTargetType,
  CaseVersionBundle,
  CreateNoteRequest,
  GameSaveSnapshot,
  HighlightColor,
  ImmutableChapterDto,
  InspectSceneResponse,
  InvestigationTurnDto,
  PatchNoteRequest,
  PlayerNoteDto,
  PublicAgentCard,
  PublicSceneCard,
  SaveHintsResponse,
  SaveSummary,
  TextHighlightDto
} from "@new-novels/contracts";
import { ApiClientError } from "@new-novels/sdk";
import { ConfirmDialog } from "../components/ConfirmDialog";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BookIcon,
  ChevronDownIcon,
  CloseIcon,
  CommandIcon,
  FeatherIcon,
  HistoryIcon,
  LockIcon,
  MessageIcon,
  MoreHorizontalIcon,
  NotebookIcon,
  PanelLeftIcon,
  PanelRightIcon,
  RotateCcwIcon,
  ScaleIcon,
  SearchIcon,
  TrashIcon
} from "../components/Icons";
import {
  InvestigationPane,
  type JumpTurnHighlightRequest,
  type StreamingTurnState
} from "../components/InvestigationPane";
import {
  NotebookPane,
  type FocusDossierRequest,
  type FocusNoteRequest
} from "../components/NotebookPane";
import { SelectionPopover } from "../components/SelectionPopover";
import {
  StoryReaderPane,
  type JumpStoryHighlightRequest
} from "../components/StoryReaderPane";
import { useAppContext } from "../context/AppContext";
import { splitNfcParagraphs } from "../lib/anchors";
import { formatShortDate } from "../lib/format";
import { formatApiError, MOOD_LABELS } from "../lib/labels";
import { useOverlayLayer } from "../lib/overlay";
import {
  PANE_WIDTH_BOUNDS,
  readFontSizePref,
  readMobileTabPref,
  readPaneWidthPref,
  readPrefBool,
  writeFontSizePref,
  writeMobileTabPref,
  writePaneWidthPref,
  writePrefBool,
  type MobileWorkspaceTab,
  type PaneSide,
  type ReaderFontSize,
  type ReaderTheme
} from "../lib/prefs";

interface ActUnlockBannerState {
  toActKey: string;
  unlockNarrative: string;
  unlockedChapterKeys: string[];
  newlyAvailableAgents: PublicAgentCard[];
  newlyAvailableScenes: PublicSceneCard[];
}

type TopbarPopoverKind = "chapter" | "act" | "aa" | "more";

interface TopbarPopoverState {
  kind: TopbarPopoverKind;
  rect: {
    top: number;
    bottom: number;
    left: number;
    right: number;
  };
}

interface CmdkItem {
  id: string;
  group: string;
  label: string;
  action: () => void;
}

const THEME_OPTIONS: ReadonlyArray<{
  value: ReaderTheme;
  label: string;
  bg: string;
  fg: string;
}> = [
  { value: "ivory", label: "日间纸本", bg: "#fcfaf5", fg: "#1a1815" },
  { value: "sepia", label: "复古羊皮", bg: "#f4ecdc", fg: "#211a12" },
  { value: "charcoal", label: "深夜书房", bg: "#201e1a", fg: "#eae4d8" }
];

const FONT_SIZE_OPTIONS: ReadonlyArray<{ value: ReaderFontSize; label: string }> = [
  { value: "sm", label: "小 16" },
  { value: "md", label: "标准 18" },
  { value: "lg", label: "大 20" },
  { value: "xl", label: "特大 22" }
];

function mergeByKey<T extends { key: string }>(existing: T[], incoming: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of existing) map.set(item.key, item);
  for (const item of incoming) map.set(item.key, item);
  return Array.from(map.values());
}

function isNarrowDesktop(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth >= 1024 && window.innerWidth < 1280;
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return el instanceof HTMLElement && el.isContentEditable;
}

function formatUnlockActLabel(
  bundle: CaseVersionBundle,
  unlockActKey: string | null
): string {
  if (!unlockActKey) return "推进解锁";
  const act = bundle.acts.find((a) => a.key === unlockActKey);
  if (!act) return "推进解锁";
  const prefix = act.title.split("·")[0]?.trim() || act.title.trim();
  return `${prefix}解锁`;
}

function formatSaveStatusLabel(status: SaveSummary["status"]): { label: string; cls: string } {
  if (status === "solved") return { label: "已破案", cls: "stamp-moss" };
  if (status === "abandoned") return { label: "已封存", cls: "stamp-warm" };
  return { label: "调查中", cls: "stamp-brass" };
}

interface CmdkPaletteModalProps {
  open: boolean;
  items: CmdkItem[];
  onClose: () => void;
}

function CmdkPaletteModal({ open, items, onClose }: CmdkPaletteModalProps) {
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const { panelRef, backdropHandlers } = useOverlayLayer<HTMLDivElement>({
    open,
    onClose
  });

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIdx(0);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => `${it.group} ${it.label}`.toLowerCase().includes(q));
  }, [items, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="overlay-backdrop"
      role="presentation"
      {...backdropHandlers}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="cmdk-card"
        role="dialog"
        aria-modal="true"
        aria-label="快速跳转"
      >
        <div className="cmdk-input-wrap">
          <SearchIcon size={16} />
          <input
            ref={inputRef}
            id="cmdk-input"
            className="cmdk-input"
            type="text"
            placeholder="快速跳转到章节、人物、现场、线索或笔记…"
            value={query}
            onChange={(ev) => setQuery(ev.target.value)}
            onKeyDown={(ev) => {
              if (filtered.length === 0) return;
              if (ev.key === "ArrowDown") {
                ev.preventDefault();
                setSelectedIdx((i) => (i + 1) % filtered.length);
              } else if (ev.key === "ArrowUp") {
                ev.preventDefault();
                setSelectedIdx((i) => (i - 1 + filtered.length) % filtered.length);
              } else if (ev.key === "Enter") {
                ev.preventDefault();
                const picked = filtered[selectedIdx];
                if (picked) {
                  onClose();
                  picked.action();
                }
              }
            }}
          />
          <span className="kbd">Esc</span>
        </div>
        <div className="cmdk-list">
          {filtered.length === 0 ? (
            <div style={{ padding: "14px 12px", fontSize: 13, color: "var(--ink-muted)" }}>
              未找到匹配项
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className={`menu-item ${idx === selectedIdx ? "is-active" : ""}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => {
                  onClose();
                  item.action();
                }}
              >
                <span className="menu-item-left">
                  <span className="stamp stamp-warm">{item.group}</span>
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap"
                    }}
                  >
                    {item.label}
                  </span>
                </span>
                <ArrowRightIcon size={13} />
              </button>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

interface SaveSlotsModalProps {
  open: boolean;
  loading: boolean;
  slots: SaveSummary[];
  currentSaveId: string;
  actsByKey: ReadonlyMap<string, string>;
  deletingSaveId: string | null;
  onSwitchSave: (saveId: string) => void;
  onRequestDeleteSave: (slot: SaveSummary) => void;
  onRequestNewReplay: () => void;
  onClose: () => void;
}

function SaveSlotsModal({
  open,
  loading,
  slots,
  currentSaveId,
  actsByKey,
  deletingSaveId,
  onSwitchSave,
  onRequestDeleteSave,
  onRequestNewReplay,
  onClose
}: SaveSlotsModalProps) {
  const { panelRef, backdropHandlers } = useOverlayLayer<HTMLDivElement>({
    open,
    blocked: deletingSaveId !== null,
    onClose
  });

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="overlay-backdrop"
      role="presentation"
      {...backdropHandlers}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="存档槽位管理"
      >
        <div className="modal-head">
          <h2>存档槽位管理</h2>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="关闭存档槽位弹窗"
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        {loading ? (
          <div style={{ padding: "8px 0" }}>
            <span className="skeleton-line" style={{ width: "86%" }} />
            <span className="skeleton-line skeleton-line-sm" style={{ width: "64%" }} />
            <span className="skeleton-line" style={{ width: "80%", marginTop: 14 }} />
          </div>
        ) : slots.length === 0 ? (
          <p className="modal-body">暂无可用存档槽位。</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {slots.map((slot) => {
              const isCurrent = slot.saveId === currentSaveId;
              const statusMeta = formatSaveStatusLabel(slot.status);
              const actTitle = actsByKey.get(slot.currentActKey) ?? slot.currentActKey;
              return (
                <div
                  key={slot.saveId}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: 12,
                    border: `1px solid ${isCurrent ? "var(--accent)" : "var(--border-subtle)"}`,
                    borderRadius: "var(--radius-md)",
                    background: "var(--surface-page)"
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontWeight: 600,
                        fontSize: 13.5
                      }}
                    >
                      <span className="tnum">存档 #{slot.slotNo}</span>
                      <span className={`stamp ${statusMeta.cls}`}>{statusMeta.label}</span>
                    </div>
                    <div
                      className="tnum"
                      style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3 }}
                    >
                      {actTitle} · 线索 {slot.discoveredCluesCount} / {slot.totalCluesCount} ·{" "}
                      {formatShortDate(slot.lastPlayedAt)}
                    </div>
                  </div>

                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    {isCurrent ? (
                      <button type="button" className="btn btn-xs btn-primary" disabled>
                        当前
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={deletingSaveId !== null}
                          onClick={() => onSwitchSave(slot.saveId)}
                        >
                          切换
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn-sm icon-btn-danger"
                          aria-label={`删除存档 #${slot.slotNo}`}
                          title="删除此存档"
                          disabled={deletingSaveId !== null}
                          onClick={() => onRequestDeleteSave(slot)}
                        >
                          <TrashIcon size={13} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              onClose();
              onRequestNewReplay();
            }}
          >
            <RotateCcwIcon size={14} />
            <span>新建存档重新开始</span>
          </button>
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

function WorkspaceSkeleton() {
  return (
    <div className="workspace-root" aria-busy="true" aria-label="正在打开案卷">
      <header className="workspace-topbar">
        <div className="topbar-zone-left">
          <span className="skeleton-line" style={{ width: 64, height: 22 }} />
          <span className="topbar-sep" />
          <span className="skeleton-line" style={{ width: 180, height: 22 }} />
        </div>
        <div className="topbar-zone-right">
          <span className="skeleton-line" style={{ width: 96, height: 22 }} />
        </div>
      </header>
      <main
        className="workspace-shell"
        style={
          {
            "--left-track": "324px",
            "--left-handle": "1px",
            "--right-handle": "1px",
            "--right-track": "308px"
          } as CSSProperties
        }
      >
        <div className="pane-slot pane-slot-left desktop-only">
          <div className="pane-inner-fixed">
            <aside className="rail-pane" style={{ padding: 14 }}>
              <div className="skeleton-card">
                <span className="skeleton-line" style={{ width: "62%" }} />
                <span className="skeleton-line skeleton-line-sm" style={{ width: "88%" }} />
                <span className="skeleton-line skeleton-line-sm" style={{ width: "74%" }} />
              </div>
              <div className="skeleton-card" style={{ marginTop: 12 }}>
                <span className="skeleton-line" style={{ width: "48%" }} />
                <span className="skeleton-line" style={{ width: "92%" }} />
                <span className="skeleton-line skeleton-line-sm" style={{ width: "68%" }} />
              </div>
            </aside>
          </div>
        </div>
        <div className="pane-splitter desktop-only" />
        <div className="pane-slot is-mobile-active">
          <section className="reader-pane">
            <div className="reader-inner">
              <span className="skeleton-line skeleton-line-sm" style={{ width: 160 }} />
              <span
                className="skeleton-line skeleton-line-lg"
                style={{ width: "58%", marginTop: 14 }}
              />
              <span
                className="skeleton-line skeleton-line-sm"
                style={{ width: "40%", marginTop: 10 }}
              />
              <div className="chapter-fleuron" aria-hidden="true">
                <span>✦</span>
              </div>
              <span className="skeleton-line" style={{ width: "96%" }} />
              <span className="skeleton-line" style={{ width: "91%" }} />
              <span className="skeleton-line" style={{ width: "86%" }} />
              <span className="skeleton-line" style={{ width: "94%", marginTop: 22 }} />
              <span className="skeleton-line" style={{ width: "89%" }} />
              <span className="skeleton-line" style={{ width: "72%" }} />
            </div>
          </section>
        </div>
        <div className="pane-splitter desktop-only" />
        <div className="pane-slot pane-slot-right desktop-only">
          <div className="pane-inner-fixed">
            <aside className="rail-pane" style={{ padding: 14 }}>
              <div className="skeleton-card">
                <span className="skeleton-line" style={{ width: "52%" }} />
                <span className="skeleton-line skeleton-line-sm" style={{ width: "90%" }} />
                <span className="skeleton-line skeleton-line-sm" style={{ width: "76%" }} />
              </div>
            </aside>
          </div>
        </div>
      </main>
    </div>
  );
}

export function CaseWorkspacePage() {
  const { caseId = "" } = useParams<{ caseId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { client, session, pushToast, theme, setTheme } = useAppContext();

  const saveIdParam = searchParams.get("saveId");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [save, setSave] = useState<GameSaveSnapshot | null>(null);
  const [bundle, setBundle] = useState<CaseVersionBundle | null>(null);
  const [chaptersByKey, setChaptersByKey] = useState<Record<string, ImmutableChapterDto>>({});
  const [loadingChapter, setLoadingChapter] = useState(false);
  const [turns, setTurns] = useState<InvestigationTurnDto[]>([]);
  const [notes, setNotes] = useState<PlayerNoteDto[]>([]);
  const [highlights, setHighlights] = useState<TextHighlightDto[]>([]);

  // Workspace interactive states
  const [leftTab, setLeftTab] = useState<"chat" | "scenes">("chat");
  const [rightTab, setRightTab] = useState<"notes" | "dossier">("notes");
  const [activeAgentKey, setActiveAgentKey] = useState<string>("");
  const [composerText, setComposerText] = useState("");
  const [composerFocusNonce, setComposerFocusNonce] = useState(0);
  const [streamingTurn, setStreamingTurn] = useState<StreamingTurnState | null>(null);
  const [readProgress, setReadProgress] = useState(6);

  // Calm act unlock ribbon
  const [actBanner, setActBanner] = useState<ActUnlockBannerState | null>(null);
  const [actRibbonOpen, setActRibbonOpen] = useState(false);

  // Bidirectional jump & highlight flash requests
  const [focusNoteRequest, setFocusNoteRequest] = useState<FocusNoteRequest | null>(null);
  const [focusDossierRequest, setFocusDossierRequest] = useState<FocusDossierRequest | null>(null);
  const [jumpStoryRequest, setJumpStoryRequest] = useState<JumpStoryHighlightRequest | null>(null);
  const [jumpTurnRequest, setJumpTurnRequest] = useState<JumpTurnHighlightRequest | null>(null);
  const [newNoteTriggerNonce, setNewNoteTriggerNonce] = useState(0);
  const [recentDossierKeys, setRecentDossierKeys] = useState<Set<string>>(() => new Set());

  // Popovers & Modals
  const [topbarPopover, setTopbarPopover] = useState<TopbarPopoverState | null>(null);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [saveSlotsOpen, setSaveSlotsOpen] = useState(false);
  const [saveSlotsLoading, setSaveSlotsLoading] = useState(false);
  const [saveSlots, setSaveSlots] = useState<SaveSummary[]>([]);
  const [deleteSaveTarget, setDeleteSaveTarget] = useState<SaveSummary | null>(null);
  const [deletingSaveId, setDeletingSaveId] = useState<string | null>(null);
  const [restartOpen, setRestartOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);

  // Local UI preferences (ui.prefs.* ONLY)
  const [leftOpen, setLeftOpen] = useState(() => readPrefBool("leftOpen", true));
  const [rightOpen, setRightOpen] = useState(() => readPrefBool("notesOpen", true));
  const [leftWidth, setLeftWidth] = useState(() => readPaneWidthPref("left"));
  const [rightWidth, setRightWidth] = useState(() => readPaneWidthPref("right"));
  const [resizingSide, setResizingSide] = useState<PaneSide | null>(null);
  const [fontSize, setFontSize] = useState<ReaderFontSize>(() => readFontSizePref());
  const [mobileTab, setMobileTab] = useState<MobileWorkspaceTab>(() => readMobileTabPref());
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 1023px)").matches
      : false
  );

  const workspaceContainerRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLElement | null>(null);
  const topbarPopoverRef = useRef<HTMLDivElement | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const syncedSaveIdRef = useRef<string | null>(null);
  const hintsCacheRef = useRef<{ cacheKey: string; data: SaveHintsResponse } | null>(null);
  const nonceCounterRef = useRef(1);
  const liveDragWidthRef = useRef<number | null>(null);
  const recentDossierTimerRef = useRef<number | null>(null);

  const nextNonce = () => {
    nonceCounterRef.current += 1;
    return nonceCounterRef.current;
  };

  // Unconditional unmount cleanup — ALWAYS abort dangling SSE streams & timers
  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      if (recentDossierTimerRef.current !== null) {
        window.clearTimeout(recentDossierTimerRef.current);
      }
    };
  }, []);

  // Track mobile breakpoint so collapsed desktop panes never apply `inert` on mobile
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 1023px)");
    const update = () => setIsMobileViewport(mq.matches);
    update();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", update);
      return () => mq.removeEventListener("change", update);
    }
    mq.addListener(update);
    return () => mq.removeListener(update);
  }, []);

  const markRecentDossierKeys = useCallback((keys: string[]) => {
    if (keys.length === 0) return;
    setRecentDossierKeys(new Set(keys));
    if (recentDossierTimerRef.current !== null) {
      window.clearTimeout(recentDossierTimerRef.current);
    }
    recentDossierTimerRef.current = window.setTimeout(() => {
      recentDossierTimerRef.current = null;
      setRecentDossierKeys(new Set());
    }, 2400);
  }, []);

  const fetchChapterIfNeeded = useCallback(
    async (
      versionId: string,
      chapterKey: string,
      activeSaveId: string,
      existing: Record<string, ImmutableChapterDto>
    ) => {
      if (existing[chapterKey]) return;
      setLoadingChapter(true);
      try {
        const res = await client.getChapter(versionId, chapterKey, activeSaveId);
        setChaptersByKey((prev) => ({ ...prev, [chapterKey]: res.data }));
      } catch (err) {
        pushToast(formatApiError(err, "加载章节内容失败"), "error");
      } finally {
        setLoadingChapter(false);
      }
    },
    [client, pushToast]
  );

  const loadWorkspace = useCallback(async () => {
    if (!caseId) return;
    streamAbortRef.current?.abort();
    setLoading(true);
    setError(null);
    setStreamingTurn(null);
    setActBanner(null);
    setActRibbonOpen(false);
    setComposerText("");
    hintsCacheRef.current = null;

    try {
      const saveRes = saveIdParam
        ? await client.getSave(saveIdParam)
        : await client.createOrResumeSave({ caseId, slotMode: "resume_or_create" });
      const activeSave = saveRes.data;

      if (!saveIdParam) {
        syncedSaveIdRef.current = activeSave.saveId;
        setSearchParams({ saveId: activeSave.saveId }, { replace: true });
      } else {
        syncedSaveIdRef.current = saveIdParam;
      }

      const [bundleRes, turnsRes, notesRes, highlightsRes] = await Promise.all([
        client.getCaseBundle(activeSave.caseVersionId),
        client.listTurns(activeSave.saveId),
        client.listNotes(activeSave.saveId),
        client.listHighlights(activeSave.saveId)
      ]);

      const initialChapters: Record<string, ImmutableChapterDto> = {};
      for (const ch of bundleRes.data.chapters) {
        initialChapters[ch.key] = ch;
      }

      const defaultAgent =
        activeSave.availableAgents.find((a) => a.type === "general")?.key ??
        activeSave.availableAgents[0]?.key ??
        "";

      setSave(activeSave);
      setBundle(bundleRes.data);
      setChaptersByKey(initialChapters);
      setTurns(turnsRes.data);
      setNotes(notesRes.data);
      setHighlights(highlightsRes.data);
      setActiveAgentKey(defaultAgent);
      setReadProgress(6);

      if (!initialChapters[activeSave.currentChapterKey]) {
        void fetchChapterIfNeeded(
          activeSave.caseVersionId,
          activeSave.currentChapterKey,
          activeSave.saveId,
          initialChapters
        );
      }
    } catch (err) {
      setError(formatApiError(err, "加载案件工作台失败"));
    } finally {
      setLoading(false);
    }
  }, [caseId, saveIdParam, client, setSearchParams, fetchChapterIfNeeded]);

  useEffect(() => {
    if (saveIdParam && syncedSaveIdRef.current === saveIdParam) {
      return;
    }
    void loadWorkspace();
  }, [loadWorkspace, saveIdParam]);

  // Ensure activeAgentKey stays valid whenever availableAgents updates
  useEffect(() => {
    if (!save || save.availableAgents.length === 0) return;
    if (!save.availableAgents.some((a) => a.key === activeAgentKey)) {
      const fallback =
        save.availableAgents.find((a) => a.type === "general")?.key ??
        save.availableAgents[0]?.key ??
        "";
      setActiveAgentKey(fallback);
    }
  }, [save, activeAgentKey]);

  const notesById = useMemo(() => {
    const map = new Map<string, PlayerNoteDto>();
    for (const n of notes) {
      if (!n.deletedAt) map.set(n.noteId, n);
    }
    return map;
  }, [notes]);

  const sortedOutline = useMemo(
    () => (bundle ? [...bundle.chapterOutline].sort((a, b) => a.sortOrder - b.sortOrder) : []),
    [bundle]
  );

  const sortedActs = useMemo(
    () => (bundle ? [...bundle.acts].sort((a, b) => a.sortOrder - b.sortOrder) : []),
    [bundle]
  );

  const actsByKey = useMemo(
    () => new Map(sortedActs.map((a) => [a.key, a.title])),
    [sortedActs]
  );

  const duplicateTitleSet = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of sortedOutline) {
      counts.set(item.title, (counts.get(item.title) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [title, count] of counts.entries()) {
      if (count > 1) dups.add(title);
    }
    return dups;
  }, [sortedOutline]);

  const getOutlineLabel = useCallback(
    (item: CaseVersionBundle["chapterOutline"][number]): string => {
      if (!bundle) return item.title;
      if (
        (duplicateTitleSet.has(item.title) || item.title === bundle.title) &&
        item.subtitle.trim().length > 0
      ) {
        return item.subtitle.trim();
      }
      return item.title;
    },
    [duplicateTitleSet, bundle]
  );

  const currentChapterLabel = useMemo(() => {
    if (!save) return "";
    const item = sortedOutline.find((c) => c.key === save.currentChapterKey);
    return item ? getOutlineLabel(item) : save.currentChapterKey;
  }, [save, sortedOutline, getOutlineLabel]);

  const currentActTitle = useMemo(() => {
    if (!save) return "";
    return actsByKey.get(save.currentActKey) ?? save.currentActKey;
  }, [save, actsByKey]);

  const remainingSceneObjects = useMemo(() => {
    if (!save) return 0;
    let total = 0;
    for (const s of save.availableScenes) {
      for (const o of s.objects) {
        if (!o.inspected) total += 1;
      }
    }
    return total;
  }, [save]);

  const openLeftPane = useCallback(() => {
    setLeftOpen(true);
    writePrefBool("leftOpen", true);
    if (isNarrowDesktop()) {
      setRightOpen(false);
      writePrefBool("notesOpen", false);
    }
  }, []);

  const openRightPane = useCallback(() => {
    setRightOpen(true);
    writePrefBool("notesOpen", true);
    if (isNarrowDesktop()) {
      setLeftOpen(false);
      writePrefBool("leftOpen", false);
    }
  }, []);

  const handleToggleLeft = useCallback(() => {
    setLeftOpen((prev) => {
      const next = !prev;
      writePrefBool("leftOpen", next);
      if (next && isNarrowDesktop()) {
        setRightOpen(false);
        writePrefBool("notesOpen", false);
      }
      return next;
    });
  }, []);

  const handleToggleRight = useCallback(() => {
    setRightOpen((prev) => {
      const next = !prev;
      writePrefBool("notesOpen", next);
      if (next && isNarrowDesktop()) {
        setLeftOpen(false);
        writePrefBool("leftOpen", false);
      }
      return next;
    });
  }, []);

  const handleFontSizeChange = (size: ReaderFontSize) => {
    setFontSize(size);
    writeFontSizePref(size);
  };

  const handleMobileTabChange = useCallback((tab: MobileWorkspaceTab) => {
    setMobileTab(tab);
    writeMobileTabPref(tab);
  }, []);

  // Dismiss topbar popovers on outside click or Escape
  useEffect(() => {
    if (!topbarPopover) return;
    const handlePointerDown = (ev: PointerEvent) => {
      const target = ev.target;
      if (target instanceof Node && topbarPopoverRef.current?.contains(target)) return;
      if (target instanceof HTMLElement && target.closest("[data-topbar-popover-trigger]")) return;
      setTopbarPopover(null);
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        setTopbarPopover(null);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [topbarPopover]);

  // Global keyboard shortcuts (Cmd/Ctrl+K, [, ], /, n)
  useEffect(() => {
    const handleKeyDown = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        setTopbarPopover(null);
        setCmdkOpen((prev) => !prev);
        return;
      }

      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (cmdkOpen || saveSlotsOpen || restartOpen || deleteSaveTarget !== null) return;
      if (isEditableElement(document.activeElement)) return;

      if (ev.key === "[") {
        ev.preventDefault();
        handleToggleLeft();
      } else if (ev.key === "]") {
        ev.preventDefault();
        handleToggleRight();
      } else if (ev.key === "/") {
        ev.preventDefault();
        openLeftPane();
        setLeftTab("chat");
        handleMobileTabChange("investigation");
        setComposerFocusNonce((n) => n + 1);
      } else if (ev.key === "n" || ev.key === "N") {
        ev.preventDefault();
        openRightPane();
        setRightTab("notes");
        handleMobileTabChange("notes");
        setNewNoteTriggerNonce((n) => n + 1);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    cmdkOpen,
    saveSlotsOpen,
    restartOpen,
    deleteSaveTarget,
    handleToggleLeft,
    handleToggleRight,
    openLeftPane,
    openRightPane,
    handleMobileTabChange
  ]);

  // Pointer drag-resize splitter handling
  useEffect(() => {
    if (!resizingSide) return;

    const handlePointerMove = (ev: PointerEvent) => {
      const shell = shellRef.current;
      if (!shell) return;
      const bounds = PANE_WIDTH_BOUNDS[resizingSide];
      const raw =
        resizingSide === "left"
          ? Math.round(ev.clientX)
          : Math.round(window.innerWidth - ev.clientX);
      const otherTrack =
        resizingSide === "left"
          ? rightOpen
            ? rightWidth
            : 0
          : leftOpen
            ? leftWidth
            : 0;
      const maxForCenter = Math.max(bounds.min, window.innerWidth - otherTrack - 520);
      const maxAllowed = Math.min(bounds.max, maxForCenter);
      const clamped = Math.min(maxAllowed, Math.max(bounds.min, raw));
      liveDragWidthRef.current = clamped;
      shell.style.setProperty(
        resizingSide === "left" ? "--left-track" : "--right-track",
        `${clamped}px`
      );
    };

    const finishDrag = () => {
      const finalWidth = liveDragWidthRef.current;
      liveDragWidthRef.current = null;
      if (finalWidth !== null) {
        if (resizingSide === "left") {
          setLeftWidth(finalWidth);
        } else {
          setRightWidth(finalWidth);
        }
        writePaneWidthPref(resizingSide, finalWidth);
      }
      setResizingSide(null);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", finishDrag);
      window.removeEventListener("pointercancel", finishDrag);
    };
  }, [resizingSide, leftOpen, rightOpen, leftWidth, rightWidth]);

  const handleSplitterPointerDown = (
    side: PaneSide,
    ev: ReactPointerEvent<HTMLDivElement>
  ) => {
    ev.preventDefault();
    liveDragWidthRef.current = side === "left" ? leftWidth : rightWidth;
    setResizingSide(side);
  };

  const handleSplitterDoubleClick = (side: PaneSide) => {
    const defWidth = PANE_WIDTH_BOUNDS[side].default;
    if (side === "left") {
      setLeftWidth(defWidth);
    } else {
      setRightWidth(defWidth);
    }
    writePaneWidthPref(side, defWidth);
    pushToast("已恢复默认侧栏宽度", "info");
  };

  const handleSelectChapter = useCallback(
    async (chapterKey: string) => {
      if (!save || !bundle) return;
      setTopbarPopover(null);
      setSave((prev) => (prev ? { ...prev, currentChapterKey: chapterKey } : prev));
      void fetchChapterIfNeeded(bundle.versionId, chapterKey, save.saveId, chaptersByKey);
      try {
        const res = await client.patchSave(
          save.saveId,
          { currentChapterKey: chapterKey },
          save.stateVersion
        );
        setSave(res.data);
      } catch (err) {
        if (err instanceof ApiClientError && err.code === "VERSION_CONFLICT") {
          const refreshed = await client.getSave(save.saveId).catch(() => null);
          if (refreshed) setSave({ ...refreshed.data, currentChapterKey: chapterKey });
        }
      }
    },
    [save, bundle, chaptersByKey, client, fetchChapterIfNeeded]
  );

  const handleFetchHints = useCallback(async (): Promise<SaveHintsResponse | null> => {
    if (!save) return null;
    const cacheKey = `${save.saveId}:${save.stateVersion}`;
    if (hintsCacheRef.current?.cacheKey === cacheKey) {
      return hintsCacheRef.current.data;
    }
    try {
      const res = await client.getSaveHints(save.saveId);
      hintsCacheRef.current = { cacheKey, data: res.data };
      return res.data;
    } catch (err) {
      pushToast(formatApiError(err, "获取灵感提示失败"), "error");
      return null;
    }
  }, [save, client, pushToast]);

  const handleSubmitQuestion = async (targetAgentKey: string, message: string) => {
    if (!save || streamingTurn) return;
    const savedInput = composerText;
    setComposerText("");

    const controller = new AbortController();
    streamAbortRef.current = controller;

    let liveTurnId: string | null = null;
    let liveAgentKey = targetAgentKey;
    let liveText = "";
    let liveRepaired = false;
    let liveCreatedAt = new Date().toISOString();
    let liveMoodAfter: "calm" | "guarded" | "cornered" | null = null;
    let liveActUnlockedKey: string | null = null;
    let addedClues: StreamingTurnState["addedClues"] = [];
    let addedContradictions: StreamingTurnState["addedContradictions"] = [];
    let addedFactKeys: string[] = [];
    let addedSceneKeys: string[] = [];
    let completed = false;

    setStreamingTurn({
      turnId: null,
      agentKey: targetAgentKey,
      userMessage: message,
      assistantText: "",
      repaired: false,
      addedClues: [],
      addedContradictions: []
    });

    try {
      const stream = client.streamTurn(
        save.saveId,
        {
          targetId: targetAgentKey,
          message,
          clientSentAt: liveCreatedAt
        },
        {
          ifMatchVersion: save.stateVersion,
          signal: controller.signal
        }
      );

      for await (const ev of stream) {
        if (ev.event === "turn.started") {
          liveTurnId = ev.data.turnId;
          liveAgentKey = ev.data.agentKey;
          liveCreatedAt = ev.data.createdAt;
          setStreamingTurn((prev) =>
            prev ? { ...prev, turnId: ev.data.turnId, agentKey: ev.data.agentKey } : prev
          );
        } else if (ev.event === "message.delta") {
          liveText += ev.data.text;
          setStreamingTurn((prev) => (prev ? { ...prev, assistantText: liveText } : prev));
        } else if (ev.event === "guard.repaired") {
          liveText = ev.data.replacementText;
          liveRepaired = true;
          setStreamingTurn((prev) =>
            prev ? { ...prev, assistantText: liveText, repaired: true } : prev
          );
        } else if (ev.event === "state.patched") {
          liveMoodAfter = ev.data.agentSession.mood;
          addedClues = [...addedClues, ...ev.data.addedClues];
          addedContradictions = [...addedContradictions, ...ev.data.addedContradictions];
          addedFactKeys = [...addedFactKeys, ...ev.data.addedFacts.map((f) => f.key)];
          addedSceneKeys = [...addedSceneKeys, ...ev.data.addedSceneInteractionKeys];

          const newlyAddedKeys = [
            ...ev.data.addedClues.map((c) => c.key),
            ...ev.data.addedContradictions.map((c) => c.key)
          ];
          if (newlyAddedKeys.length > 0) {
            markRecentDossierKeys(newlyAddedKeys);
          }

          setStreamingTurn((prev) =>
            prev
              ? { ...prev, addedClues, addedContradictions, repaired: liveRepaired }
              : prev
          );

          setSave((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              stateVersion: ev.data.stateVersion,
              latestTurnSeq: Math.max(prev.latestTurnSeq, ev.data.seqNo),
              availableAgents: prev.availableAgents.map((a) =>
                a.key === ev.data.agentSession.agentKey
                  ? { ...a, mood: ev.data.agentSession.mood }
                  : a
              ),
              discoveries: {
                clues: mergeByKey(prev.discoveries.clues, ev.data.addedClues),
                facts: mergeByKey(prev.discoveries.facts, ev.data.addedFacts),
                contradictions: mergeByKey(
                  prev.discoveries.contradictions,
                  ev.data.addedContradictions
                ),
                sceneInteractionKeys: Array.from(
                  new Set([
                    ...prev.discoveries.sceneInteractionKeys,
                    ...ev.data.addedSceneInteractionKeys
                  ])
                )
              }
            };
          });
        } else if (ev.event === "act.unlocked") {
          liveActUnlockedKey = ev.data.gateKey;
          setSave((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              currentActKey: ev.data.toActKey,
              unlockedActKeys: Array.from(new Set([...prev.unlockedActKeys, ev.data.toActKey])),
              unlockedChapterKeys: Array.from(
                new Set([...prev.unlockedChapterKeys, ...ev.data.unlockedChapterKeys])
              ),
              availableAgents: mergeByKey(prev.availableAgents, ev.data.newlyAvailableAgents),
              availableScenes: mergeByKey(prev.availableScenes, ev.data.newlyAvailableScenes)
            };
          });
          setActBanner({
            toActKey: ev.data.toActKey,
            unlockNarrative: ev.data.unlockNarrative,
            unlockedChapterKeys: ev.data.unlockedChapterKeys,
            newlyAvailableAgents: ev.data.newlyAvailableAgents,
            newlyAvailableScenes: ev.data.newlyAvailableScenes
          });
          setActRibbonOpen(true);
        } else if (ev.event === "turn.completed") {
          completed = true;
          const finalText = ev.data.finalText || liveText;
          const finalizedTurn: InvestigationTurnDto = {
            turnId: ev.data.turnId || liveTurnId || `turn-${Date.now()}`,
            saveId: save.saveId,
            agentKey: liveAgentKey,
            seqNo: ev.data.seqNo,
            userMessage: message,
            assistantReply: finalText,
            assistantParagraphs: splitNfcParagraphs(finalText),
            revealedFactKeys: addedFactKeys,
            discoveredClueKeys: addedClues.map((c) => c.key),
            discoveredContradictionKeys: addedContradictions.map((c) => c.key),
            sceneInteractionKeys: addedSceneKeys,
            actGateUnlockedKey: liveActUnlockedKey,
            moodAfter: liveMoodAfter,
            guardStatus: ev.data.guardStatus,
            createdAt: liveCreatedAt
          };
          setTurns((prev) => [...prev, finalizedTurn]);
          setSave((prev) =>
            prev
              ? {
                  ...prev,
                  stateVersion: ev.data.stateVersion,
                  latestTurnSeq: Math.max(prev.latestTurnSeq, ev.data.seqNo)
                }
              : prev
          );
          setStreamingTurn(null);
        } else if (ev.event === "turn.error") {
          setStreamingTurn(null);
          setComposerText(savedInput);
          pushToast(ev.data.message || "对话请求失败，请重试", "error");
          return;
        }
      }

      if (!completed) {
        setStreamingTurn(null);
        if (liveText.trim()) {
          const latest = await client.listTurns(save.saveId).catch(() => null);
          if (latest) setTurns(latest.data);
        } else {
          setComposerText(savedInput);
        }
      }
    } catch (err) {
      setStreamingTurn(null);
      if (err instanceof DOMException && err.name === "AbortError") {
        setComposerText(savedInput);
        pushToast("已取消本次提问", "info");
        return;
      }
      setComposerText(savedInput);
      pushToast(formatApiError(err, "对话请求失败，请重试"), "error");
    } finally {
      streamAbortRef.current = null;
    }
  };

  const handleAbortStream = () => {
    streamAbortRef.current?.abort();
  };

  const handleJumpToDossier = useCallback(
    (entityKey: string) => {
      openRightPane();
      setRightTab("dossier");
      handleMobileTabChange("notes");
      setFocusDossierRequest({ entityKey, nonce: nextNonce() });
    },
    [openRightPane, handleMobileTabChange]
  );

  const handleInspectScene = async (
    sceneKey: string,
    objectId: string
  ): Promise<InspectSceneResponse | null> => {
    if (!save) return null;
    try {
      const res = await client.inspectScene(
        save.saveId,
        sceneKey,
        { objectId },
        { ifMatchVersion: save.stateVersion }
      );
      const data = res.data;
      setSave((prev) => {
        if (!prev) return prev;
        let next: GameSaveSnapshot = {
          ...prev,
          stateVersion: data.stateVersion,
          availableScenes: prev.availableScenes.map((sc) =>
            sc.key === sceneKey
              ? {
                  ...sc,
                  objects: sc.objects.map((o) =>
                    o.id === objectId
                      ? { ...o, inspected: true, inspectResult: data.description }
                      : o
                  )
                }
              : sc
          ),
          discoveries: {
            clues: mergeByKey(prev.discoveries.clues, data.addedClues),
            facts: mergeByKey(prev.discoveries.facts, data.addedFacts),
            contradictions: mergeByKey(prev.discoveries.contradictions, data.addedContradictions),
            sceneInteractionKeys: Array.from(
              new Set([...prev.discoveries.sceneInteractionKeys, `${sceneKey}:${objectId}`])
            )
          }
        };
        if (data.actUnlocked) {
          next = {
            ...next,
            currentActKey: data.actUnlocked.toActKey,
            unlockedActKeys: Array.from(
              new Set([...next.unlockedActKeys, data.actUnlocked.toActKey])
            ),
            unlockedChapterKeys: Array.from(
              new Set([...next.unlockedChapterKeys, ...data.actUnlocked.unlockedChapterKeys])
            ),
            availableAgents: mergeByKey(
              next.availableAgents,
              data.actUnlocked.newlyAvailableAgents
            ),
            availableScenes: mergeByKey(
              next.availableScenes,
              data.actUnlocked.newlyAvailableScenes
            )
          };
        }
        return next;
      });

      if (data.actUnlocked) {
        setActBanner({
          toActKey: data.actUnlocked.toActKey,
          unlockNarrative: data.actUnlocked.unlockNarrative,
          unlockedChapterKeys: data.actUnlocked.unlockedChapterKeys,
          newlyAvailableAgents: data.actUnlocked.newlyAvailableAgents,
          newlyAvailableScenes: data.actUnlocked.newlyAvailableScenes
        });
        setActRibbonOpen(true);
      }

      const newlyDiscoveredKeys = [
        ...data.addedContradictions.map((c) => c.key),
        ...data.addedClues.map((c) => c.key)
      ];
      if (newlyDiscoveredKeys.length > 0) {
        markRecentDossierKeys(newlyDiscoveredKeys);
        const firstKey = newlyDiscoveredKeys[0]!;
        if (data.addedContradictions.length > 0) {
          pushToast(
            `勘查触发关键矛盾：${data.addedContradictions.map((c) => c.title).join("、")}`,
            "success",
            { action: { label: "查看卷宗", onClick: () => handleJumpToDossier(firstKey) } }
          );
        } else if (data.addedClues.length > 0) {
          pushToast(
            `现场勘查获得线索：${data.addedClues.map((c) => c.title).join("、")}`,
            "success",
            { action: { label: "查看卷宗", onClick: () => handleJumpToDossier(firstKey) } }
          );
        }
      }
      return data;
    } catch (err) {
      pushToast(formatApiError(err, "现场勘查失败"), "error");
      return null;
    }
  };

  const handleCreateNote = useCallback(
    async (req: CreateNoteRequest) => {
      if (!save) return;
      try {
        const res = await client.createNote(save.saveId, req);
        setNotes((prev) => [res.data.note, ...prev]);
        if (res.data.highlight) {
          setHighlights((prev) => [...prev, res.data.highlight!]);
        }
        pushToast(req.anchor ? "已保存划词批注" : "已保存笔记", "success");
      } catch (err) {
        pushToast(formatApiError(err, "保存笔记失败"), "error");
        throw err;
      }
    },
    [save, client, pushToast]
  );

  const handleQuickHighlight = useCallback(
    async (anchor: AnchorRef, color: HighlightColor, _sourceLabel: string) => {
      if (!save) return;
      try {
        const res = await client.createHighlight(save.saveId, { anchor, color });
        setHighlights((prev) => [...prev, res.data]);
        pushToast("已添加高亮标记", "success");
      } catch (err) {
        pushToast(formatApiError(err, "添加高亮失败"), "error");
        throw err;
      }
    },
    [save, client, pushToast]
  );

  const handleSaveSceneNote = useCallback(
    async ({
      sceneTitle,
      objectName,
      body
    }: {
      sceneTitle: string;
      objectName: string;
      body: string;
    }) => {
      await handleCreateNote({
        tag: "clue",
        body,
        sourceLabel: `${sceneTitle} · ${objectName}`,
        highlightColor: "sage"
      });
      openRightPane();
      setRightTab("notes");
    },
    [handleCreateNote, openRightPane]
  );

  const handlePatchNote = async (
    noteId: string,
    patch: PatchNoteRequest,
    version: number
  ) => {
    if (!save) return;
    try {
      const res = await client.patchNote(save.saveId, noteId, patch, version);
      setNotes((prev) => prev.map((n) => (n.noteId === noteId ? res.data : n)));
      pushToast("笔记已更新", "success");
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "VERSION_CONFLICT") {
        const refreshed = await client.listNotes(save.saveId).catch(() => null);
        if (refreshed) setNotes(refreshed.data);
      }
      pushToast(formatApiError(err, "更新笔记失败"), "error");
      throw err;
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (!save) return;
    try {
      await client.deleteNote(save.saveId, noteId);
      setNotes((prev) => prev.filter((n) => n.noteId !== noteId));
      setHighlights((prev) => prev.filter((h) => h.noteId !== noteId));
      pushToast("笔记已删除", "info");
    } catch (err) {
      pushToast(formatApiError(err, "删除笔记失败"), "error");
      throw err;
    }
  };

  const handleCiteText = useCallback(
    (text: string) => {
      openLeftPane();
      setLeftTab("chat");
      handleMobileTabChange("investigation");
      setComposerText(text);
      setComposerFocusNonce((n) => n + 1);
    },
    [openLeftPane, handleMobileTabChange]
  );

  const handleQuoteToQuestion = useCallback(
    (quoteText: string, targetType: AnchorTargetType) => {
      const snippet = quoteText.slice(0, 48);
      const prefix = targetType === "turn" ? "关于对话中" : "关于原文中";
      handleCiteText(`${prefix}「${snippet}」，你能解释一下吗？`);
    },
    [handleCiteText]
  );

  const handleHighlightClick = useCallback(
    (_hl: TextHighlightDto, note: PlayerNoteDto | null) => {
      if (!note) return;
      openRightPane();
      setRightTab("notes");
      handleMobileTabChange("notes");
      setFocusNoteRequest({ noteId: note.noteId, nonce: nextNonce() });
    },
    [openRightPane, handleMobileTabChange]
  );

  const handleJumpToAnchor = useCallback(
    (anchor: AnchorRef, highlightId: string | null) => {
      if (!save) return;
      if (anchor.targetType === "chapter") {
        if (anchor.targetId !== save.currentChapterKey) {
          void handleSelectChapter(anchor.targetId);
        }
        handleMobileTabChange("story");
        setJumpStoryRequest({
          chapterKey: anchor.targetId,
          highlightId,
          paragraphIndex: anchor.paragraphIndex,
          nonce: nextNonce()
        });
      } else {
        const targetTurn = turns.find((t) => t.turnId === anchor.targetId);
        openLeftPane();
        setLeftTab("chat");
        handleMobileTabChange("investigation");
        if (targetTurn) {
          setActiveAgentKey(targetTurn.agentKey);
        }
        setJumpTurnRequest({
          turnId: anchor.targetId,
          agentKey: targetTurn?.agentKey ?? null,
          highlightId,
          paragraphIndex: anchor.paragraphIndex,
          nonce: nextNonce()
        });
      }
    },
    [save, turns, handleSelectChapter, handleMobileTabChange, openLeftPane]
  );

  const openSaveSlotsModal = async () => {
    if (!save) return;
    setTopbarPopover(null);
    setSaveSlotsOpen(true);
    setSaveSlotsLoading(true);
    try {
      const res = await client.listSaves(save.caseId);
      setSaveSlots(res.data);
    } catch (err) {
      pushToast(formatApiError(err, "加载存档列表失败"), "error");
    } finally {
      setSaveSlotsLoading(false);
    }
  };

  const handleSwitchSaveSlot = (targetSaveId: string) => {
    if (!save || targetSaveId === save.saveId) return;
    setSaveSlotsOpen(false);
    syncedSaveIdRef.current = null;
    navigate(
      `/cases/${encodeURIComponent(save.caseId)}?saveId=${encodeURIComponent(targetSaveId)}`,
      { replace: true }
    );
  };

  const handleConfirmDeleteSave = async () => {
    if (!deleteSaveTarget) return;
    const targetId = deleteSaveTarget.saveId;
    setDeletingSaveId(targetId);
    try {
      await client.deleteSave(targetId);
      setSaveSlots((prev) => prev.filter((s) => s.saveId !== targetId));
      setDeleteSaveTarget(null);
      pushToast(`已删除存档 #${deleteSaveTarget.slotNo}`, "info");
    } catch (err) {
      pushToast(formatApiError(err, "删除存档失败"), "error");
    } finally {
      setDeletingSaveId(null);
    }
  };

  const handleRestartSave = async () => {
    if (!save) return;
    setRestarting(true);
    try {
      const res = await client.createOrResumeSave({
        caseId: save.caseId,
        slotMode: "new_replay"
      });
      setRestartOpen(false);
      syncedSaveIdRef.current = null;
      navigate(
        `/cases/${encodeURIComponent(save.caseId)}?saveId=${encodeURIComponent(res.data.saveId)}`,
        { replace: true }
      );
      pushToast(`已开启全新存档 #${res.data.slotNo}（旧档已保留）`, "success");
    } catch (err) {
      pushToast(formatApiError(err, "重新开始调查失败"), "error");
    } finally {
      setRestarting(false);
    }
  };

  const cmdkItems = useMemo<CmdkItem[]>(() => {
    if (!save || !bundle) return [];
    const unlockedChSet = new Set(save.unlockedChapterKeys);
    const items: CmdkItem[] = [];

    for (const ch of sortedOutline) {
      if (!unlockedChSet.has(ch.key)) continue;
      items.push({
        id: `ch:${ch.key}`,
        group: "章节",
        label: getOutlineLabel(ch),
        action: () => {
          void handleSelectChapter(ch.key);
          handleMobileTabChange("story");
        }
      });
    }

    for (const a of save.availableAgents) {
      const moodText = a.type === "npc" ? MOOD_LABELS[a.mood] : "随行";
      items.push({
        id: `agent:${a.key}`,
        group: "人物",
        label: `${a.name} · ${moodText}`,
        action: () => {
          openLeftPane();
          setLeftTab("chat");
          setActiveAgentKey(a.key);
          handleMobileTabChange("investigation");
          setComposerFocusNonce((n) => n + 1);
        }
      });
    }

    for (const sc of save.availableScenes) {
      items.push({
        id: `scene:${sc.key}`,
        group: "现场",
        label: `${sc.title}（${sc.location}）`,
        action: () => {
          openLeftPane();
          setLeftTab("scenes");
          handleMobileTabChange("investigation");
        }
      });
    }

    for (const c of save.discoveries.contradictions) {
      items.push({
        id: `contra:${c.key}`,
        group: "矛盾",
        label: c.title,
        action: () => handleJumpToDossier(c.key)
      });
    }

    for (const c of save.discoveries.clues) {
      items.push({
        id: `clue:${c.key}`,
        group: "线索",
        label: c.title,
        action: () => handleJumpToDossier(c.key)
      });
    }

    for (const n of notes) {
      if (n.deletedAt) continue;
      items.push({
        id: `note:${n.noteId}`,
        group: "笔记",
        label: n.body.slice(0, 38),
        action: () => {
          openRightPane();
          setRightTab("notes");
          handleMobileTabChange("notes");
          setFocusNoteRequest({ noteId: n.noteId, nonce: nextNonce() });
        }
      });
    }

    return items;
  }, [
    save,
    bundle,
    sortedOutline,
    notes,
    getOutlineLabel,
    handleSelectChapter,
    handleMobileTabChange,
    openLeftPane,
    openRightPane,
    handleJumpToDossier
  ]);

  const toggleTopbarPopover = (kind: TopbarPopoverKind, el: HTMLElement) => {
    if (topbarPopover?.kind === kind) {
      setTopbarPopover(null);
      return;
    }
    const r = el.getBoundingClientRect();
    setTopbarPopover({
      kind,
      rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
    });
  };

  if (loading) {
    return <WorkspaceSkeleton />;
  }

  if (error || !save || !bundle) {
    return (
      <div className="state-screen">
        <div className="state-card">
          <h1>无法打开案件工作台</h1>
          <p>{error ?? "案件数据缺失或不存在。"}</p>
          <div className="state-card-actions">
            <Link to="/" className="btn">
              返回书架
            </Link>
            <button type="button" className="btn btn-primary" onClick={() => void loadWorkspace()}>
              重试
            </button>
          </div>
        </div>
      </div>
    );
  }

  const currentChapter = chaptersByKey[save.currentChapterKey] ?? null;
  const unlockedChapterSet = new Set(save.unlockedChapterKeys);
  const unlockedActSet = new Set([...save.unlockedActKeys, save.currentActKey]);
  const accuseHref = `/cases/${encodeURIComponent(save.caseId)}/accuse?saveId=${encodeURIComponent(save.saveId)}`;

  const shellStyle = {
    "--left-track": leftOpen ? `${leftWidth}px` : "0px",
    "--left-handle": leftOpen ? "1px" : "0px",
    "--right-handle": rightOpen ? "1px" : "0px",
    "--right-track": rightOpen ? `${rightWidth}px` : "0px"
  } as CSSProperties;

  const renderTopbarPopover = () => {
    if (!topbarPopover || typeof document === "undefined") return null;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const vh = typeof window !== "undefined" ? window.innerHeight : 768;

    const place = (width: number, alignRight = false): CSSProperties => {
      const rawLeft = alignRight ? topbarPopover.rect.right - width : topbarPopover.rect.left;
      const left = Math.max(10, Math.min(rawLeft, vw - width - 10));
      const top = Math.min(topbarPopover.rect.bottom + 6, vh - 220);
      return { left: Math.round(left), top: Math.round(top), width };
    };

    if (topbarPopover.kind === "chapter") {
      return createPortal(
        <div
          ref={topbarPopoverRef}
          className="popover-card"
          style={{ ...place(296), maxHeight: 360, overflowY: "auto" }}
          role="menu"
          aria-label="章节目录"
        >
          <div className="menu-section-label">章节目录 · {bundle.title}</div>
          {sortedOutline.map((item) => {
            const isUnlocked = unlockedChapterSet.has(item.key);
            const isCurrent = item.key === save.currentChapterKey;
            const label = getOutlineLabel(item);
            const readMinutes = Math.max(1, Math.round(item.charCount / 400));
            return (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                className={`menu-item ${isCurrent ? "is-active" : ""}`}
                disabled={!isUnlocked}
                onClick={() => {
                  if (isUnlocked) {
                    void handleSelectChapter(item.key);
                    handleMobileTabChange("story");
                  }
                }}
              >
                <span className="menu-item-left">
                  {isUnlocked ? <BookIcon size={14} /> : <LockIcon size={13} />}
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap"
                    }}
                  >
                    {label}
                  </span>
                </span>
                <span className="menu-item-meta tnum">
                  {isUnlocked
                    ? `${readMinutes} 分钟`
                    : formatUnlockActLabel(bundle, item.unlockActKey)}
                </span>
              </button>
            );
          })}
        </div>,
        document.body
      );
    }

    if (topbarPopover.kind === "act") {
      return createPortal(
        <div
          ref={topbarPopoverRef}
          className="popover-card"
          style={{ ...place(316), maxHeight: 380, overflowY: "auto" }}
          role="dialog"
          aria-label="故事推进脉络"
        >
          <div className="menu-section-label">故事推进脉络（无剧透）</div>
          {sortedActs.map((act) => {
            const isCurrent = act.key === save.currentActKey;
            const isUnlocked = unlockedActSet.has(act.key);
            return (
              <div
                key={act.key}
                style={{
                  padding: "8px 10px",
                  borderRadius: "var(--radius-sm)",
                  background: isCurrent ? "var(--accent-soft)" : "transparent",
                  marginBottom: 4,
                  opacity: isUnlocked ? 1 : 0.58
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: isCurrent
                      ? "var(--accent)"
                      : isUnlocked
                        ? "var(--ink)"
                        : "var(--ink-muted)"
                  }}
                >
                  <span>{act.title}</span>
                  <span style={{ fontSize: 11.5, fontWeight: 500 }}>
                    {isCurrent ? "当前所在" : isUnlocked ? "已解锁" : "待推进"}
                  </span>
                </div>
                {act.summary && (
                  <div
                    style={{
                      fontSize: 12,
                      lineHeight: 1.5,
                      color: "var(--ink-soft)",
                      marginTop: 3
                    }}
                  >
                    {act.summary}
                  </div>
                )}
              </div>
            );
          })}
        </div>,
        document.body
      );
    }

    if (topbarPopover.kind === "aa") {
      return createPortal(
        <div
          ref={topbarPopoverRef}
          className="popover-card"
          style={place(276, true)}
          role="dialog"
          aria-label="排版与阅读主题"
        >
          <div className="menu-section-label">纸墨阅读主题</div>
          <div className="theme-swatch-grid">
            {THEME_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`theme-swatch-btn ${theme === opt.value ? "is-active" : ""}`}
                style={{ backgroundColor: opt.bg, color: opt.fg }}
                aria-pressed={theme === opt.value}
                onClick={() => setTheme(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="menu-sep" />
          <div className="menu-section-label">正文字号</div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(4, 1fr)",
              gap: 5,
              padding: "4px 6px 6px"
            }}
            role="group"
            aria-label="正文字号"
          >
            {FONT_SIZE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`btn btn-xs ${fontSize === opt.value ? "btn-primary" : ""}`}
                style={{ padding: 0 }}
                aria-pressed={fontSize === opt.value}
                onClick={() => handleFontSizeChange(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>,
        document.body
      );
    }

    if (topbarPopover.kind === "more") {
      return createPortal(
        <div
          ref={topbarPopoverRef}
          className="popover-card"
          style={place(252, true)}
          role="menu"
          aria-label="更多操作"
        >
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setTopbarPopover(null);
              setCmdkOpen(true);
            }}
          >
            <span className="menu-item-left">
              <CommandIcon size={14} />
              <span>快速跳转</span>
            </span>
            <span className="kbd">⌘K</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => void openSaveSlotsModal()}
          >
            <span className="menu-item-left">
              <HistoryIcon size={14} />
              <span>存档槽位切换</span>
            </span>
            <span className="menu-item-meta tnum">#{save.slotNo}</span>
          </button>
          {session?.capabilities.studioEnabled && (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                setTopbarPopover(null);
                navigate("/studio");
              }}
            >
              <span className="menu-item-left">
                <FeatherIcon size={14} />
                <span>前往创作者 Studio</span>
              </span>
            </button>
          )}
          <div className="menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="menu-item is-danger"
            onClick={() => {
              setTopbarPopover(null);
              setRestartOpen(true);
            }}
          >
            <span className="menu-item-left">
              <RotateCcwIcon size={14} />
              <span>重新开始调查（新建存档）</span>
            </span>
          </button>
        </div>,
        document.body
      );
    }

    return null;
  };

  return (
    <div className="workspace-root" ref={workspaceContainerRef}>
      <header className="workspace-topbar">
        <div className="topbar-zone-left">
          <Link
            to="/"
            className="btn btn-ghost"
            style={{ padding: "0 8px" }}
            title="返回故事书架"
          >
            <ArrowLeftIcon size={15} />
            <span>书架</span>
          </Link>

          <button
            type="button"
            className={`icon-btn desktop-only ${leftOpen ? "is-active" : ""}`}
            aria-label={leftOpen ? "收起左侧调查台" : "展开左侧调查台"}
            title={leftOpen ? "收起调查台（[）" : "展开调查台（[）"}
            onClick={handleToggleLeft}
          >
            <PanelLeftIcon active={leftOpen} />
          </button>

          <span className="topbar-sep" aria-hidden="true" />

          <button
            type="button"
            data-topbar-popover-trigger="chapter"
            className="topbar-crumb-btn"
            aria-label="切换章节目录"
            aria-expanded={topbarPopover?.kind === "chapter"}
            onClick={(ev) => toggleTopbarPopover("chapter", ev.currentTarget)}
          >
            <span className="topbar-case-name">{bundle.title}</span>
            <span className="topbar-slash desktop-only">/</span>
            <span className="topbar-chapter-label desktop-only">{currentChapterLabel}</span>
            <ChevronDownIcon size={14} />
          </button>

          <button
            type="button"
            data-topbar-popover-trigger="act"
            className="topbar-act-btn desktop-only"
            aria-label="查看当前幕进度"
            aria-expanded={topbarPopover?.kind === "act"}
            title="查看当前幕进度"
            onClick={(ev) => toggleTopbarPopover("act", ev.currentTarget)}
          >
            <span>{currentActTitle}</span>
            <ChevronDownIcon size={12} />
          </button>
        </div>

        <div className="topbar-zone-right">
          <button
            type="button"
            data-topbar-popover-trigger="aa"
            className={`icon-btn aa-trigger ${topbarPopover?.kind === "aa" ? "is-active" : ""}`}
            aria-label="排版与阅读主题"
            aria-expanded={topbarPopover?.kind === "aa"}
            title="字号与纸墨主题"
            onClick={(ev) => toggleTopbarPopover("aa", ev.currentTarget)}
          >
            Aa
          </button>

          <Link to={accuseHref} className="btn desktop-only">
            <ScaleIcon size={14} />
            <span>{save.status === "solved" ? "结案复盘" : "最终指认"}</span>
          </Link>

          <button
            type="button"
            data-topbar-popover-trigger="more"
            className={`icon-btn ${topbarPopover?.kind === "more" ? "is-active" : ""}`}
            aria-label="更多操作"
            aria-expanded={topbarPopover?.kind === "more"}
            title="存档、快捷键与重开"
            onClick={(ev) => toggleTopbarPopover("more", ev.currentTarget)}
          >
            <MoreHorizontalIcon size={16} />
          </button>

          <span className="topbar-sep desktop-only" aria-hidden="true" />

          <button
            type="button"
            className={`icon-btn desktop-only ${rightOpen ? "is-active" : ""}`}
            aria-label={rightOpen ? "收起右侧笔记与卷宗" : "展开右侧笔记与卷宗"}
            title={rightOpen ? "收起笔记与卷宗（]）" : "展开笔记与卷宗（]）"}
            onClick={handleToggleRight}
          >
            <PanelRightIcon active={rightOpen} />
          </button>
        </div>

        <div className="reading-progress-bar" aria-hidden="true">
          <div className="reading-progress-fill" style={{ width: `${readProgress}%` }} />
        </div>
      </header>

      <div
        className={`act-ribbon-wrap ${actRibbonOpen && actBanner ? "is-open" : ""}`}
        role="status"
        aria-live="polite"
      >
        <div className="act-ribbon-inner">
          {actBanner && (
            <div className="act-ribbon">
              <div className="act-ribbon-copy">
                <span className="stamp stamp-brass">剧情推进</span>
                <span>{actBanner.unlockNarrative}</span>
                {actBanner.newlyAvailableAgents.length > 0 && (
                  <span className="muted">
                    新登场：{actBanner.newlyAvailableAgents.map((a) => a.name).join("、")}
                  </span>
                )}
              </div>
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  flexShrink: 0
                }}
              >
                {actBanner.unlockedChapterKeys[0] && (
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    onClick={() => {
                      const targetCh = actBanner.unlockedChapterKeys[0]!;
                      void handleSelectChapter(targetCh);
                      handleMobileTabChange("story");
                      setActRibbonOpen(false);
                    }}
                  >
                    前往新章节
                  </button>
                )}
                <button
                  type="button"
                  className="icon-btn icon-btn-sm"
                  aria-label="关闭推进横幅"
                  onClick={() => setActRibbonOpen(false)}
                >
                  <CloseIcon size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <main
        ref={shellRef}
        id="workspace-shell"
        className="workspace-shell"
        data-resizing={resizingSide ? "true" : undefined}
        style={shellStyle}
      >
        <div
          className={`pane-slot pane-slot-left ${leftOpen ? "" : "is-collapsed"} ${
            mobileTab === "investigation" ? "is-mobile-active" : ""
          }`}
          inert={!isMobileViewport && !leftOpen ? true : undefined}
        >
          <div className="pane-inner-fixed">
            <InvestigationPane
              key={save.saveId}
              leftTab={leftTab}
              onLeftTabChange={setLeftTab}
              activeAgentKey={activeAgentKey}
              onSelectAgent={setActiveAgentKey}
              agents={save.availableAgents}
              scenes={save.availableScenes}
              turns={turns}
              discoveries={save.discoveries}
              streamingTurn={streamingTurn}
              highlights={highlights}
              notesById={notesById}
              composerText={composerText}
              composerFocusNonce={composerFocusNonce}
              jumpTurnRequest={jumpTurnRequest}
              saveStateVersion={save.stateVersion}
              resolveBlobUrl={(blobId) =>
                client.resolveUrl(`api/v1/blobs/${encodeURIComponent(blobId)}`)
              }
              onComposerTextChange={setComposerText}
              onSubmitQuestion={handleSubmitQuestion}
              onAbortStream={handleAbortStream}
              onInspectScene={handleInspectScene}
              onSaveSceneNote={handleSaveSceneNote}
              onJumpToDossier={handleJumpToDossier}
              onHighlightClick={handleHighlightClick}
              onFetchHints={handleFetchHints}
              onGoAccuse={() => navigate(accuseHref)}
            />
          </div>
        </div>

        <div
          className={`pane-splitter ${leftOpen ? "" : "is-hidden"} ${
            resizingSide === "left" ? "is-dragging" : ""
          }`}
          data-splitter="left"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整调查台宽度"
          title="拖动调整宽度，双击恢复默认"
          onPointerDown={(ev) => handleSplitterPointerDown("left", ev)}
          onDoubleClick={() => handleSplitterDoubleClick("left")}
        />

        <div className={`pane-slot ${mobileTab === "story" ? "is-mobile-active" : ""}`}>
          <StoryReaderPane
            bundle={bundle}
            saveId={save.saveId}
            saveStatus={save.status}
            currentChapterKey={save.currentChapterKey}
            chapter={currentChapter}
            loadingChapter={loadingChapter}
            unlockedChapterKeys={save.unlockedChapterKeys}
            fontSize={fontSize}
            highlights={highlights}
            notesById={notesById}
            jumpHighlightRequest={jumpStoryRequest}
            onSelectChapter={(chKey) => void handleSelectChapter(chKey)}
            onHighlightClick={handleHighlightClick}
            onScrollProgress={setReadProgress}
          />
        </div>

        <div
          className={`pane-splitter ${rightOpen ? "" : "is-hidden"} ${
            resizingSide === "right" ? "is-dragging" : ""
          }`}
          data-splitter="right"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整笔记与卷宗宽度"
          title="拖动调整宽度，双击恢复默认"
          onPointerDown={(ev) => handleSplitterPointerDown("right", ev)}
          onDoubleClick={() => handleSplitterDoubleClick("right")}
        />

        <div
          className={`pane-slot pane-slot-right ${rightOpen ? "" : "is-collapsed"} ${
            mobileTab === "notes" ? "is-mobile-active" : ""
          }`}
          inert={!isMobileViewport && !rightOpen ? true : undefined}
        >
          <div className="pane-inner-fixed">
            <NotebookPane
              key={save.saveId}
              caseId={save.caseId}
              saveId={save.saveId}
              saveStatus={save.status}
              rightTab={rightTab}
              onRightTabChange={setRightTab}
              notes={notes}
              discoveries={save.discoveries}
              focusNoteRequest={focusNoteRequest}
              focusDossierRequest={focusDossierRequest}
              newNoteTriggerNonce={newNoteTriggerNonce}
              recentDossierKeys={recentDossierKeys}
              onCreateNote={handleCreateNote}
              onPatchNote={handlePatchNote}
              onDeleteNote={handleDeleteNote}
              onJumpToAnchor={handleJumpToAnchor}
              onCiteText={handleCiteText}
            />
          </div>
        </div>
      </main>

      <nav className="mobile-tabbar" aria-label="移动端视图切换">
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === "story" ? "is-active" : ""}`}
          onClick={() => handleMobileTabChange("story")}
        >
          <BookIcon size={18} />
          <span>故事</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === "investigation" ? "is-active" : ""}`}
          onClick={() => handleMobileTabChange("investigation")}
        >
          <MessageIcon size={18} />
          <span>
            调查{remainingSceneObjects > 0 ? ` · ${remainingSceneObjects}` : ""}
          </span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === "notes" ? "is-active" : ""}`}
          onClick={() => handleMobileTabChange("notes")}
        >
          <NotebookIcon size={18} />
          <span>笔记与卷宗</span>
        </button>
      </nav>

      <SelectionPopover
        containerRef={workspaceContainerRef}
        onSubmitAnchoredNote={handleCreateNote}
        onQuickHighlight={handleQuickHighlight}
        onQuoteToQuestion={handleQuoteToQuestion}
      />

      {renderTopbarPopover()}

      <CmdkPaletteModal
        open={cmdkOpen}
        items={cmdkItems}
        onClose={() => setCmdkOpen(false)}
      />

      <SaveSlotsModal
        open={saveSlotsOpen}
        loading={saveSlotsLoading}
        slots={saveSlots}
        currentSaveId={save.saveId}
        actsByKey={actsByKey}
        deletingSaveId={deletingSaveId}
        onSwitchSave={handleSwitchSaveSlot}
        onRequestDeleteSave={(slot) => setDeleteSaveTarget(slot)}
        onRequestNewReplay={() => setRestartOpen(true)}
        onClose={() => setSaveSlotsOpen(false)}
      />

      <ConfirmDialog
        open={deleteSaveTarget !== null}
        title="确认删除存档"
        description={
          deleteSaveTarget
            ? `确定要删除存档 #${deleteSaveTarget.slotNo} 吗？该存档内的对话记录、笔记与高亮将被永久删除，此操作不可撤销。`
            : ""
        }
        confirmLabel="确认删除"
        cancelLabel="保留"
        variant="danger"
        busy={deletingSaveId !== null}
        onCancel={() => setDeleteSaveTarget(null)}
        onConfirm={handleConfirmDeleteSave}
      />

      <ConfirmDialog
        open={restartOpen}
        title="重新开始调查"
        description={`确定要为《${bundle.title}》创建一份全新存档槽位并从第一幕重新体验吗？原有存档与笔记不会被覆盖，你随时可以在「存档槽位切换」中切回旧档。`}
        confirmLabel="新建存档重新开始"
        cancelLabel="取消"
        variant="danger"
        busy={restarting}
        onCancel={() => setRestartOpen(false)}
        onConfirm={handleRestartSave}
      />
    </div>
  );
}
