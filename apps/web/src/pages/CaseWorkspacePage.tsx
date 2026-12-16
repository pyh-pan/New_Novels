import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type {
  CaseVersionBundle,
  CreateNoteRequest,
  GameSaveSnapshot,
  ImmutableChapterDto,
  InspectSceneResponse,
  InvestigationTurnDto,
  PatchNoteRequest,
  PlayerNoteDto,
  PublicAgentCard,
  PublicSceneCard,
  TextHighlightDto
} from "@new-novels/contracts";
import { ApiClientError } from "@new-novels/sdk";
import { ConfirmDialog } from "../components/ConfirmDialog";
import {
  ArrowLeftIcon,
  BookIcon,
  CloseIcon,
  EyeIcon,
  MessageIcon,
  NotebookIcon,
  PanelLeftIcon,
  PanelRightIcon,
  RefreshIcon
} from "../components/Icons";
import { InvestigationPane, type StreamingTurnState } from "../components/InvestigationPane";
import { NotebookPane } from "../components/NotebookPane";
import { SceneInspectionDrawer } from "../components/SceneInspectionDrawer";
import { SelectionPopover } from "../components/SelectionPopover";
import { StoryReaderPane } from "../components/StoryReaderPane";
import { useAppContext } from "../context/AppContext";
import { splitNfcParagraphs } from "../lib/anchors";
import { formatApiError } from "../lib/labels";
import {
  readFontSizePref,
  readMobileTabPref,
  readPrefBool,
  writeFontSizePref,
  writeMobileTabPref,
  writePrefBool,
  type MobileWorkspaceTab,
  type ReaderFontSize
} from "../lib/prefs";

interface ActUnlockBannerState {
  toActKey: string;
  unlockNarrative: string;
  unlockedChapterKeys: string[];
  newlyAvailableAgents: PublicAgentCard[];
  newlyAvailableScenes: PublicSceneCard[];
}

function mergeByKey<T extends { key: string }>(existing: T[], incoming: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of existing) map.set(item.key, item);
  for (const item of incoming) map.set(item.key, item);
  return Array.from(map.values());
}

export function CaseWorkspacePage() {
  const { caseId = "" } = useParams<{ caseId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { client, pushToast } = useAppContext();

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

  const [composerText, setComposerText] = useState("");
  const [streamingTurn, setStreamingTurn] = useState<StreamingTurnState | null>(null);
  const [actBanner, setActBanner] = useState<ActUnlockBannerState | null>(null);
  const [sceneDrawerOpen, setSceneDrawerOpen] = useState(false);
  const [restartOpen, setRestartOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [focusedNoteId, setFocusedNoteId] = useState<string | null>(null);

  // Local UI preferences (ui.prefs.* ONLY)
  const [leftOpen, setLeftOpen] = useState(() => readPrefBool("leftOpen", true));
  const [rightOpen, setRightOpen] = useState(() => readPrefBool("notesOpen", true));
  const [fontSize, setFontSize] = useState<ReaderFontSize>(() => readFontSizePref());
  const [mobileTab, setMobileTab] = useState<MobileWorkspaceTab>(() => readMobileTabPref());

  const workspaceContainerRef = useRef<HTMLDivElement | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const syncedSaveIdRef = useRef<string | null>(null);

  const fetchChapterIfNeeded = useCallback(
    async (versionId: string, chapterKey: string, activeSaveId: string, existing: Record<string, ImmutableChapterDto>) => {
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
    setLoading(true);
    setError(null);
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

      setSave(activeSave);
      setBundle(bundleRes.data);
      setChaptersByKey(initialChapters);
      setTurns(turnsRes.data);
      setNotes(notesRes.data);
      setHighlights(highlightsRes.data);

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
    return () => {
      streamAbortRef.current?.abort();
    };
  }, [loadWorkspace, saveIdParam]);

  const notesById = useMemo(() => {
    const map = new Map<string, PlayerNoteDto>();
    for (const n of notes) {
      if (!n.deletedAt) map.set(n.noteId, n);
    }
    return map;
  }, [notes]);

  const currentActTitle = useMemo(() => {
    if (!save || !bundle) return "";
    const act = bundle.acts.find((a) => a.key === save.currentActKey);
    return act ? act.title : save.currentActKey;
  }, [save, bundle]);

  const handleToggleLeft = () => {
    setLeftOpen((prev) => {
      const next = !prev;
      writePrefBool("leftOpen", next);
      return next;
    });
  };

  const handleToggleRight = () => {
    setRightOpen((prev) => {
      const next = !prev;
      writePrefBool("notesOpen", next);
      return next;
    });
  };

  const handleFontSizeChange = (size: ReaderFontSize) => {
    setFontSize(size);
    writeFontSizePref(size);
  };

  const handleMobileTabChange = (tab: MobileWorkspaceTab) => {
    setMobileTab(tab);
    writeMobileTabPref(tab);
  };

  const handleSelectChapter = async (chapterKey: string) => {
    if (!save || !bundle) return;
    setSave((prev) => (prev ? { ...prev, currentChapterKey: chapterKey } : prev));
    void fetchChapterIfNeeded(bundle.versionId, chapterKey, save.saveId, chaptersByKey);
    try {
      const res = await client.patchSave(save.saveId, { currentChapterKey: chapterKey }, save.stateVersion);
      setSave(res.data);
    } catch (err) {
      // If version conflict, gently sync snapshot without interrupting reading
      if (err instanceof ApiClientError && err.code === "VERSION_CONFLICT") {
        const refreshed = await client.getSave(save.saveId).catch(() => null);
        if (refreshed) setSave({ ...refreshed.data, currentChapterKey: chapterKey });
      }
    }
  };

  const handleSubmitQuestion = async (targetAgentKey: string, message: string) => {
    if (!save || streamingTurn) return;
    const savedInput = composerText;
    setComposerText("");

    const controller = new AbortController();
    streamAbortRef.current = controller;

    let liveTurnId: string | null = null;
    let liveText = "";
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
          liveCreatedAt = ev.data.createdAt;
          setStreamingTurn((prev) =>
            prev ? { ...prev, turnId: ev.data.turnId, agentKey: ev.data.agentKey } : prev
          );
        } else if (ev.event === "message.delta") {
          liveText += ev.data.text;
          setStreamingTurn((prev) => (prev ? { ...prev, assistantText: liveText } : prev));
        } else if (ev.event === "guard.repaired") {
          liveText = ev.data.replacementText;
          setStreamingTurn((prev) => (prev ? { ...prev, assistantText: liveText } : prev));
        } else if (ev.event === "state.patched") {
          liveMoodAfter = ev.data.agentSession.mood;
          addedClues = [...addedClues, ...ev.data.addedClues];
          addedContradictions = [...addedContradictions, ...ev.data.addedContradictions];
          addedFactKeys = [...addedFactKeys, ...ev.data.addedFacts.map((f) => f.key)];
          addedSceneKeys = [...addedSceneKeys, ...ev.data.addedSceneInteractionKeys];

          setStreamingTurn((prev) =>
            prev ? { ...prev, addedClues, addedContradictions } : prev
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
          // Calm non-intrusive banner WITHOUT forcibly scrolling reader
          setActBanner({
            toActKey: ev.data.toActKey,
            unlockNarrative: ev.data.unlockNarrative,
            unlockedChapterKeys: ev.data.unlockedChapterKeys,
            newlyAvailableAgents: ev.data.newlyAvailableAgents,
            newlyAvailableScenes: ev.data.newlyAvailableScenes
          });
        } else if (ev.event === "turn.completed") {
          completed = true;
          const finalText = ev.data.finalText || liveText;
          const finalizedTurn: InvestigationTurnDto = {
            turnId: ev.data.turnId || liveTurnId || `turn-${Date.now()}`,
            saveId: save.saveId,
            agentKey: targetAgentKey,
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
          // Refresh persisted turns if stream closed after partial output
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
                    o.id === objectId ? { ...o, inspected: true } : o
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
      }
      if (data.addedClues.length > 0) {
        pushToast(`现场勘查获得新线索：${data.addedClues.map((c) => c.title).join("、")}`, "success");
      }
      return data;
    } catch (err) {
      pushToast(formatApiError(err, "现场勘查失败"), "error");
      return null;
    }
  };

  const handleCreateNote = async (req: CreateNoteRequest) => {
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
  };

  const handlePatchNote = async (noteId: string, patch: PatchNoteRequest, version: number) => {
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

  const handleHighlightClick = (_hl: TextHighlightDto, note: PlayerNoteDto | null) => {
    if (note) {
      setFocusedNoteId(note.noteId);
      if (!rightOpen) {
        setRightOpen(true);
        writePrefBool("notesOpen", true);
      }
      window.setTimeout(() => setFocusedNoteId(null), 2400);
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
      navigate(`/cases/${encodeURIComponent(save.caseId)}?saveId=${encodeURIComponent(res.data.saveId)}`, {
        replace: true
      });
    } catch (err) {
      pushToast(formatApiError(err, "重新开始调查失败"), "error");
    } finally {
      setRestarting(false);
    }
  };

  if (loading) {
    return (
      <div className="state-screen">
        <div className="state-card">
          <h1>正在打开案卷…</h1>
          <p>加载章节正文、人物状态与调查笔记中。</p>
        </div>
      </div>
    );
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

  const gridColumns = [
    leftOpen ? "minmax(300px, 25vw)" : null,
    "minmax(0, 1fr)",
    rightOpen ? "minmax(286px, 22vw)" : null
  ]
    .filter(Boolean)
    .join(" ");

  const currentChapter = chaptersByKey[save.currentChapterKey] ?? null;

  return (
    <div className="workspace-root" ref={workspaceContainerRef}>
      <header className="workspace-topbar">
        <div className="topbar-left">
          <Link to="/" className="topbar-back">
            <ArrowLeftIcon small />
            <span>书架</span>
          </Link>
          <span className="topbar-divider" aria-hidden="true" />
          <h1 className="topbar-case-title" title={bundle.title}>
            {bundle.title}
          </h1>
          <span className="pill pill-moss desktop-only">{currentActTitle}</span>
        </div>

        <div className="topbar-right">
          <span className="topbar-discovery-count desktop-only" title="当前已发现的线索与矛盾">
            线索 {save.discoveries.clues.length} · 矛盾 {save.discoveries.contradictions.length}
          </span>

          <button
            type="button"
            className="btn btn-sm topbar-scene-btn"
            aria-label="打开现场勘查"
            onClick={() => setSceneDrawerOpen(true)}
          >
            <EyeIcon small />
            <span>现场勘查</span>
            {save.availableScenes.length > 0 && (
              <span className="pill pill-brass" style={{ minHeight: 18, padding: "0 6px" }}>
                {save.availableScenes.length}
              </span>
            )}
          </button>

          <div className="font-size-group desktop-only" role="group" aria-label="正文字号">
            {(["sm", "md", "lg"] as const).map((sz) => (
              <button
                key={sz}
                type="button"
                className={fontSize === sz ? "is-active" : ""}
                aria-label={`字号 ${sz}`}
                onClick={() => handleFontSizeChange(sz)}
              >
                {sz === "sm" ? "小" : sz === "md" ? "中" : "大"}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="icon-btn"
            aria-label="重新开始调查"
            title="新建存档重新开始"
            onClick={() => setRestartOpen(true)}
          >
            <RefreshIcon small />
          </button>

          <button
            type="button"
            className={`icon-btn desktop-only ${leftOpen ? "is-active" : ""}`}
            aria-label="切换调查台"
            title={leftOpen ? "收起调查台" : "展开调查台"}
            onClick={handleToggleLeft}
          >
            <PanelLeftIcon small />
          </button>

          <button
            type="button"
            className={`icon-btn desktop-only ${rightOpen ? "is-active" : ""}`}
            aria-label="切换侦探笔记"
            title={rightOpen ? "收起侦探笔记" : "展开侦探笔记"}
            onClick={handleToggleRight}
          >
            <PanelRightIcon small />
          </button>
        </div>
      </header>

      {actBanner && (
        <div className="act-unlock-banner" role="status" aria-live="polite">
          <div className="act-unlock-copy">
            <span className="pill pill-brass">剧情推进</span>
            <span>{actBanner.unlockNarrative}</span>
            {actBanner.newlyAvailableAgents.length > 0 && (
              <span className="muted">
                新登场：{actBanner.newlyAvailableAgents.map((a) => a.name).join("、")}
              </span>
            )}
          </div>
          <div className="act-unlock-actions">
            {actBanner.unlockedChapterKeys[0] && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  const targetCh = actBanner.unlockedChapterKeys[0]!;
                  void handleSelectChapter(targetCh);
                  handleMobileTabChange("story");
                  setActBanner(null);
                }}
              >
                前往新章节
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭推进提示"
              onClick={() => setActBanner(null)}
            >
              <CloseIcon small />
            </button>
          </div>
        </div>
      )}

      <main
        className="workspace-shell"
        style={{ gridTemplateColumns: gridColumns }}
      >
        {leftOpen && (
          <div className={`workspace-pane-slot ${mobileTab !== "investigation" ? "mobile-hidden" : ""}`}>
            <InvestigationPane
              agents={save.availableAgents}
              turns={turns}
              streamingTurn={streamingTurn}
              highlights={highlights}
              notesById={notesById}
              composerText={composerText}
              onComposerTextChange={setComposerText}
              onSubmitQuestion={handleSubmitQuestion}
              onAbortStream={handleAbortStream}
              onHighlightClick={handleHighlightClick}
            />
          </div>
        )}

        <div className={`workspace-pane-slot ${mobileTab !== "story" ? "mobile-hidden" : ""}`}>
          <StoryReaderPane
            bundle={bundle}
            currentChapterKey={save.currentChapterKey}
            chapter={currentChapter}
            loadingChapter={loadingChapter}
            unlockedChapterKeys={save.unlockedChapterKeys}
            fontSize={fontSize}
            highlights={highlights}
            notesById={notesById}
            onSelectChapter={(chKey) => void handleSelectChapter(chKey)}
            onHighlightClick={handleHighlightClick}
          />
        </div>

        {rightOpen && (
          <div className={`workspace-pane-slot ${mobileTab !== "notes" ? "mobile-hidden" : ""}`}>
            <NotebookPane
              caseId={save.caseId}
              saveId={save.saveId}
              saveStatus={save.status}
              notes={notes}
              focusedNoteId={focusedNoteId}
              onCreateNote={handleCreateNote}
              onPatchNote={handlePatchNote}
              onDeleteNote={handleDeleteNote}
            />
          </div>
        )}
      </main>

      {/* Mobile bottom 3-tab navigation (<=960px) */}
      <nav className="mobile-tabbar" aria-label="移动端视图切换">
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === "story" ? "is-active" : ""}`}
          onClick={() => handleMobileTabChange("story")}
        >
          <BookIcon small />
          <span>故事</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === "investigation" ? "is-active" : ""}`}
          onClick={() => {
            if (!leftOpen) setLeftOpen(true);
            handleMobileTabChange("investigation");
          }}
        >
          <MessageIcon small />
          <span>调查</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === "notes" ? "is-active" : ""}`}
          onClick={() => {
            if (!rightOpen) setRightOpen(true);
            handleMobileTabChange("notes");
          }}
        >
          <NotebookIcon small />
          <span>笔记</span>
        </button>
      </nav>

      <SelectionPopover
        containerRef={workspaceContainerRef}
        onSubmitAnchoredNote={handleCreateNote}
      />

      <SceneInspectionDrawer
        open={sceneDrawerOpen}
        scenes={save.availableScenes}
        resolveBlobUrl={(blobId) => client.resolveUrl(`api/v1/blobs/${encodeURIComponent(blobId)}`)}
        onInspectObject={handleInspectScene}
        onClose={() => setSceneDrawerOpen(false)}
      />

      <ConfirmDialog
        open={restartOpen}
        title="重新开始调查"
        description={`确定要为《${bundle.title}》创建新的调查存档并从头开始吗？原有存档仍会保留。`}
        confirmLabel="重新开始"
        variant="normal"
        busy={restarting}
        onCancel={() => setRestartOpen(false)}
        onConfirm={handleRestartSave}
      />
    </div>
  );
}
