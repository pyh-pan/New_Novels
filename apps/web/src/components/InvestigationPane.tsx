import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from "react";
import { createPortal } from "react-dom";
import type {
  DiscoveredClueSummary,
  DiscoveredContradictionSummary,
  GameSaveSnapshot,
  InspectSceneResponse,
  InvestigationTurnDto,
  PlayerNoteDto,
  PublicAgentCard,
  PublicSceneCard,
  SaveHintsResponse,
  TextHighlightDto
} from "@new-novels/contracts";
import { splitNfcParagraphs } from "../lib/anchors";
import { extractMonogram } from "../lib/format";
import { MOOD_LABELS } from "../lib/labels";
import { HighlightedText } from "./HighlightedText";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  LightbulbIcon,
  MessageIcon,
  NotebookIcon,
  PaperclipIcon,
  SendIcon,
  StopIcon
} from "./Icons";

export interface StreamingTurnState {
  turnId: string | null;
  agentKey: string;
  userMessage: string;
  assistantText: string;
  repaired: boolean;
  addedClues: DiscoveredClueSummary[];
  addedContradictions: DiscoveredContradictionSummary[];
}

export interface JumpTurnHighlightRequest {
  turnId: string;
  agentKey: string | null;
  highlightId: string | null;
  paragraphIndex?: number;
  nonce: number;
}

export interface InvestigationPaneProps {
  leftTab: "chat" | "scenes";
  onLeftTabChange: (tab: "chat" | "scenes") => void;
  activeAgentKey: string;
  onSelectAgent: (agentKey: string) => void;
  agents: PublicAgentCard[];
  scenes: PublicSceneCard[];
  turns: InvestigationTurnDto[];
  discoveries: GameSaveSnapshot["discoveries"];
  streamingTurn: StreamingTurnState | null;
  highlights: readonly TextHighlightDto[];
  notesById: ReadonlyMap<string, PlayerNoteDto>;
  composerText: string;
  composerFocusNonce?: number;
  jumpTurnRequest?: JumpTurnHighlightRequest | null;
  saveStateVersion: number;
  resolveBlobUrl: (blobId: string) => string;
  onComposerTextChange: (val: string) => void;
  onSubmitQuestion: (targetAgentKey: string, message: string) => Promise<void>;
  onAbortStream: () => void;
  onInspectScene: (sceneKey: string, objectId: string) => Promise<InspectSceneResponse | null>;
  onSaveSceneNote: (payload: {
    sceneTitle: string;
    objectName: string;
    body: string;
  }) => Promise<void>;
  onJumpToDossier: (entityKey: string) => void;
  onHighlightClick?: (highlight: TextHighlightDto, note: PlayerNoteDto | null) => void;
  onFetchHints: () => Promise<SaveHintsResponse | null>;
  onGoAccuse: () => void;
}

interface MentionTrigger {
  startIndex: number;
  query: string;
}

interface LocalPopoverState {
  kind: "hint" | "agent" | "evidence";
  rect: {
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
    height: number;
  };
}

interface HintJumpTarget {
  label: string;
  action: () => void;
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function shortAgentName(agent: PublicAgentCard): string {
  const trimmed = agent.name.trim();
  if (trimmed.includes("·")) {
    const first = trimmed.split("·")[0]?.trim();
    if (first) return first;
  }
  if (agent.type === "general" && trimmed.length > 5) {
    return "助手";
  }
  return trimmed;
}

function buildSuggestedPrompts(agent: PublicAgentCard): [string, string] {
  if (agent.type === "general") {
    return [
      "帮我梳理目前已知的时间线与关键疑点",
      "目前还有哪些人物证词或现场细节值得优先核查？"
    ];
  }
  const short = shortAgentName(agent);
  return [
    `${short}，案发前后你在现场看到了什么？能先说说经过吗？`,
    `关于当晚其他在场人物的动向，你还留意到哪些异常细节？`
  ];
}

function detectMentionTrigger(text: string, cursorPos: number): MentionTrigger | null {
  const before = text.slice(0, cursorPos);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? "";
  const atIndex = before.lastIndexOf("@");
  if (atIndex < 0) return null;
  return { startIndex: atIndex, query };
}

function resolveTargetAgent(
  text: string,
  agents: PublicAgentCard[],
  fallbackAgentKey: string
): { agentKey: string; cleanedMessage: string } {
  const trimmed = text.trim();
  const leading = /^@([^\s]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (leading) {
    const token = (leading[1] ?? "").toLowerCase();
    const rest = (leading[2] ?? "").trim();
    const matched = agents.find(
      (a) =>
        a.name.toLowerCase() === token ||
        a.key.toLowerCase() === token ||
        a.aliases.some((al) => al.toLowerCase() === token)
    );
    if (matched) {
      return {
        agentKey: matched.key,
        cleanedMessage: rest || trimmed
      };
    }
  }
  return { agentKey: fallbackAgentKey, cleanedMessage: trimmed };
}

function stripLeadingAgentMention(text: string, agents: PublicAgentCard[]): string {
  const leading = /^@([^\s]+)\s+([\s\S]*)$/.exec(text);
  if (!leading) return text;
  const token = (leading[1] ?? "").toLowerCase();
  const matched = agents.some(
    (a) =>
      a.name.toLowerCase() === token ||
      a.key.toLowerCase() === token ||
      a.aliases.some((al) => al.toLowerCase() === token)
  );
  return matched ? (leading[2] ?? "") : text;
}

export function InvestigationPane({
  leftTab,
  onLeftTabChange,
  activeAgentKey,
  onSelectAgent,
  agents,
  scenes,
  turns,
  discoveries,
  streamingTurn,
  highlights,
  notesById,
  composerText,
  composerFocusNonce = 0,
  jumpTurnRequest = null,
  saveStateVersion,
  resolveBlobUrl,
  onComposerTextChange,
  onSubmitQuestion,
  onAbortStream,
  onInspectScene,
  onSaveSceneNote,
  onJumpToDossier,
  onHighlightClick,
  onFetchHints,
  onGoAccuse
}: InvestigationPaneProps) {
  const orderedAgents = useMemo(() => {
    const generals = agents.filter((a) => a.type === "general");
    const npcs = agents.filter((a) => a.type !== "general");
    return [...generals, ...npcs];
  }, [agents]);

  const activeAgent = useMemo(
    () => orderedAgents.find((a) => a.key === activeAgentKey) ?? orderedAgents[0] ?? null,
    [orderedAgents, activeAgentKey]
  );

  const turnsByAgent = useMemo(() => {
    const map = new Map<string, InvestigationTurnDto[]>();
    for (const t of turns) {
      const list = map.get(t.agentKey);
      if (list) list.push(t);
      else map.set(t.agentKey, [t]);
    }
    return map;
  }, [turns]);

  const clueTitleByKey = useMemo(
    () => new Map(discoveries.clues.map((c) => [c.key, c.title])),
    [discoveries.clues]
  );
  const contradictionTitleByKey = useMemo(
    () => new Map(discoveries.contradictions.map((c) => [c.key, c.title])),
    [discoveries.contradictions]
  );

  const remainingSceneObjects = useMemo(() => {
    let count = 0;
    for (const s of scenes) {
      for (const o of s.objects) {
        if (!o.inspected) count += 1;
      }
    }
    return count;
  }, [scenes]);

  const [mentionTrigger, setMentionTrigger] = useState<MentionTrigger | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [localPopover, setLocalPopover] = useState<LocalPopoverState | null>(null);
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false);

  // Hints popover state
  const [hintsData, setHintsData] = useState<SaveHintsResponse | null>(null);
  const [hintsLoading, setHintsLoading] = useState(false);
  const [hintIndex, setHintIndex] = useState(0);

  // Scene inspection local state
  const [inspectingKey, setInspectingKey] = useState<string | null>(null);
  const [savingNoteKey, setSavingNoteKey] = useState<string | null>(null);
  const [freshResultsByKey, setFreshResultsByKey] = useState<
    Record<string, InspectSceneResponse>
  >({});

  // Flashing highlight inside chat turns
  const [flashingHighlightId, setFlashingHighlightId] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const chatStreamRef = useRef<HTMLDivElement | null>(null);
  const sceneScrollRef = useRef<HTMLDivElement | null>(null);
  const popoverCardRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const prevTurnCountRef = useRef(0);
  const handledJumpNonceRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  // Reset hint rotation index when game state advances
  useEffect(() => {
    setHintIndex(0);
  }, [saveStateVersion]);

  // Focus composer when parent increments composerFocusNonce
  useEffect(() => {
    if (composerFocusNonce === 0) return;
    const raf = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [composerFocusNonce]);

  // Auto-grow composer textarea (44px - 136px)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(136, Math.max(44, el.scrollHeight))}px`;
  }, [composerText, leftTab]);

  // Dismiss local popovers on outside click or Escape
  useEffect(() => {
    if (!localPopover) return;
    const handlePointerDown = (ev: PointerEvent) => {
      const target = ev.target;
      if (target instanceof Node && popoverCardRef.current?.contains(target)) {
        return;
      }
      if (
        target instanceof HTMLElement &&
        target.closest("[data-inv-popover-trigger]")
      ) {
        return;
      }
      setLocalPopover(null);
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        setLocalPopover(null);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [localPopover]);

  // Auto-focus streaming agent when a live stream starts
  useEffect(() => {
    if (streamingTurn && streamingTurn.agentKey !== activeAgentKey) {
      onSelectAgent(streamingTurn.agentKey);
    }
  }, [streamingTurn, activeAgentKey, onSelectAgent]);

  const activeTurns = useMemo(
    () => (activeAgent ? (turnsByAgent.get(activeAgent.key) ?? []) : []),
    [activeAgent, turnsByAgent]
  );
  const isStreamingActive = Boolean(
    streamingTurn && activeAgent && streamingTurn.agentKey === activeAgent.key
  );

  // Reset unread indicator when switching character or tab
  useEffect(() => {
    isNearBottomRef.current = true;
    setHasUnreadBelow(false);
    prevTurnCountRef.current = activeTurns.length;
    const el = chatStreamRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeAgent?.key, leftTab]);

  // Smart stick-to-bottom during streaming or new turn arrival
  useEffect(() => {
    const el = chatStreamRef.current;
    const turnAdded = activeTurns.length > prevTurnCountRef.current;
    prevTurnCountRef.current = activeTurns.length;

    if (!el) return;
    if (!isStreamingActive && !turnAdded) return;

    if (isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setHasUnreadBelow(false);
    } else {
      setHasUnreadBelow(true);
    }
  }, [streamingTurn?.assistantText, isStreamingActive, activeTurns.length]);

  // Handle jump-to-turn highlight from NotebookPane
  useEffect(() => {
    if (!jumpTurnRequest) return;
    if (handledJumpNonceRef.current === jumpTurnRequest.nonce) return;
    if (leftTab !== "chat") return;
    if (jumpTurnRequest.agentKey && activeAgent?.key !== jumpTurnRequest.agentKey) return;

    handledJumpNonceRef.current = jumpTurnRequest.nonce;

    const raf = window.requestAnimationFrame(() => {
      const container = chatStreamRef.current;
      if (!container) return;

      let targetEl: HTMLElement | null = null;
      if (jumpTurnRequest.highlightId) {
        targetEl = container.querySelector<HTMLElement>(
          `mark[data-highlight-id="${escapeAttrValue(jumpTurnRequest.highlightId)}"]`
        );
      }
      if (!targetEl) {
        const paraSel =
          jumpTurnRequest.paragraphIndex !== undefined
            ? `[data-paragraph-index="${jumpTurnRequest.paragraphIndex}"]`
            : "";
        targetEl = container.querySelector<HTMLElement>(
          `p[data-anchor-target-type="turn"][data-anchor-target-id="${escapeAttrValue(jumpTurnRequest.turnId)}"]${paraSel}`
        );
      }

      if (targetEl && typeof targetEl.scrollIntoView === "function") {
        targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }

      if (jumpTurnRequest.highlightId) {
        if (flashTimerRef.current !== null) {
          window.clearTimeout(flashTimerRef.current);
        }
        setFlashingHighlightId(jumpTurnRequest.highlightId);
        flashTimerRef.current = window.setTimeout(() => {
          flashTimerRef.current = null;
          setFlashingHighlightId(null);
        }, 1450);
      }
    });

    return () => window.cancelAnimationFrame(raf);
  }, [jumpTurnRequest, leftTab, activeAgent?.key]);

  const mentionCandidates = useMemo(() => {
    if (!mentionTrigger) return [];
    const q = mentionTrigger.query.trim().toLowerCase();
    if (!q) return orderedAgents;
    return orderedAgents.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.key.toLowerCase().includes(q) ||
        a.aliases.some((al) => al.toLowerCase().includes(q))
    );
  }, [mentionTrigger, orderedAgents]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionTrigger?.query]);

  const selectAgentCleanly = useCallback(
    (agentKey: string) => {
      onSelectAgent(agentKey);
      const stripped = stripLeadingAgentMention(composerText, orderedAgents);
      if (stripped !== composerText) {
        onComposerTextChange(stripped);
      }
      setLocalPopover(null);
    },
    [onSelectAgent, composerText, orderedAgents, onComposerTextChange]
  );

  const applyMentionSelection = (agent: PublicAgentCard) => {
    if (!mentionTrigger) return;
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? composerText.length;
    const before = composerText.slice(0, mentionTrigger.startIndex);
    const after = composerText.slice(cursor);
    const inserted = `@${agent.name} `;
    const nextText = `${before}${inserted}${after}`;
    onComposerTextChange(nextText);
    onSelectAgent(agent.key);
    setMentionTrigger(null);
    window.setTimeout(() => {
      if (el) {
        const nextPos = before.length + inserted.length;
        el.focus();
        el.setSelectionRange(nextPos, nextPos);
      }
    }, 0);
  };

  const handleSubmit = async () => {
    if (streamingTurn || !activeAgent) return;
    const trimmed = composerText.trim();
    if (!trimmed) return;
    const { agentKey, cleanedMessage } = resolveTargetAgent(
      trimmed,
      orderedAgents,
      activeAgent.key
    );
    if (!cleanedMessage) return;
    setMentionTrigger(null);
    setLocalPopover(null);
    isNearBottomRef.current = true;
    setHasUnreadBelow(false);
    if (agentKey !== activeAgent.key) {
      onSelectAgent(agentKey);
    }
    await onSubmitQuestion(agentKey, cleanedMessage);
  };

  const handleComposerChange = (value: string, cursorPos: number) => {
    onComposerTextChange(value);
    setMentionTrigger(detectMentionTrigger(value, cursorPos));
  };

  const handleComposerKeyDown = (ev: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionTrigger && mentionCandidates.length > 0) {
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        setMentionIndex((i) => (i + 1) % mentionCandidates.length);
        return;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (ev.key === "Enter" || ev.key === "Tab") {
        ev.preventDefault();
        const picked = mentionCandidates[mentionIndex];
        if (picked) applyMentionSelection(picked);
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        setMentionTrigger(null);
        return;
      }
    }

    if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
      ev.preventDefault();
      void handleSubmit();
    }
  };

  const openLocalPopover = (
    kind: LocalPopoverState["kind"],
    triggerEl: HTMLElement
  ) => {
    if (localPopover?.kind === kind) {
      setLocalPopover(null);
      return;
    }
    const r = triggerEl.getBoundingClientRect();
    setLocalPopover({
      kind,
      rect: {
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        width: r.width,
        height: r.height
      }
    });
    if (kind === "hint") {
      setHintsLoading(true);
      void onFetchHints()
        .then((res) => {
          if (res) setHintsData(res);
        })
        .finally(() => setHintsLoading(false));
    }
  };

  const fillComposerAndFocus = useCallback(
    (text: string) => {
      onLeftTabChange("chat");
      onComposerTextChange(text);
      setLocalPopover(null);
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    },
    [onLeftTabChange, onComposerTextChange]
  );

  const handleInspectObject = async (sceneKey: string, objectId: string) => {
    const composite = `${sceneKey}:${objectId}`;
    if (inspectingKey) return;
    setInspectingKey(composite);
    try {
      const res = await onInspectScene(sceneKey, objectId);
      if (res) {
        setFreshResultsByKey((prev) => ({ ...prev, [composite]: res }));
      }
    } finally {
      setInspectingKey(null);
    }
  };

  const handleSaveSceneResultNote = async (
    sceneTitle: string,
    objectName: string,
    body: string,
    composite: string
  ) => {
    if (!body.trim() || savingNoteKey) return;
    setSavingNoteKey(composite);
    try {
      await onSaveSceneNote({ sceneTitle, objectName, body });
    } finally {
      setSavingNoteKey(null);
    }
  };

  const resolveHintJump = useCallback(
    (hintText: string, readyForAccusation: boolean): HintJumpTarget | null => {
      const matchedScene = scenes.find((s) => hintText.includes(s.title));
      if (matchedScene) {
        return {
          label: `前往勘查「${matchedScene.title}」`,
          action: () => {
            setLocalPopover(null);
            onLeftTabChange("scenes");
            window.requestAnimationFrame(() => {
              const card = sceneScrollRef.current?.querySelector<HTMLElement>(
                `[data-scene-key="${escapeAttrValue(matchedScene.key)}"]`
              );
              if (card && typeof card.scrollIntoView === "function") {
                card.scrollIntoView({ behavior: "smooth", block: "start" });
              }
            });
          }
        };
      }

      const matchedAgent = orderedAgents.find(
        (a) =>
          hintText.includes(a.name) ||
          a.aliases.some((al) => al.length >= 2 && hintText.includes(al))
      );
      if (matchedAgent) {
        return {
          label: `向${shortAgentName(matchedAgent)}询问`,
          action: () => {
            setLocalPopover(null);
            onLeftTabChange("chat");
            selectAgentCleanly(matchedAgent.key);
            window.requestAnimationFrame(() => textareaRef.current?.focus());
          }
        };
      }

      if (readyForAccusation || hintText.includes("最终指认")) {
        return {
          label: "前往最终指认",
          action: () => {
            setLocalPopover(null);
            onGoAccuse();
          }
        };
      }
      return null;
    },
    [scenes, orderedAgents, onLeftTabChange, selectAgentCleanly, onGoAccuse]
  );

  const renderLocalPopover = () => {
    if (!localPopover || typeof document === "undefined") return null;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const vh = typeof window !== "undefined" ? window.innerHeight : 768;

    if (localPopover.kind === "hint") {
      const width = 300;
      const left = Math.max(10, Math.min(localPopover.rect.right - width, vw - width - 10));
      const top = Math.min(localPopover.rect.bottom + 6, vh - 200);
      const hints = hintsData?.hints ?? [];
      const currentIdx = hints.length > 0 ? hintIndex % hints.length : 0;
      const currentHint = hints[currentIdx] ?? "";
      const jump = currentHint
        ? resolveHintJump(currentHint, Boolean(hintsData?.readyForAccusation))
        : null;

      return createPortal(
        <div
          ref={popoverCardRef}
          className="popover-card"
          style={{ left: Math.round(left), top: Math.round(top), width }}
          role="dialog"
          aria-label="无剧透灵感提示"
        >
          <div
            className="menu-section-label"
            style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}
          >
            <span>无剧透灵感提示</span>
            {hints.length > 0 && (
              <span className="tnum">
                {currentIdx + 1} / {hints.length}
              </span>
            )}
          </div>
          {hintsLoading && !hintsData ? (
            <div style={{ padding: "8px 10px 10px" }}>
              <span className="skeleton-line" style={{ width: "92%" }} />
              <span className="skeleton-line skeleton-line-sm" style={{ width: "68%" }} />
            </div>
          ) : hints.length > 0 ? (
            <>
              <div
                style={{
                  padding: "6px 10px 10px",
                  fontSize: 13,
                  lineHeight: 1.6,
                  color: "var(--ink-soft)"
                }}
              >
                {currentHint}
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "0 8px 4px",
                  gap: 6
                }}
              >
                {jump ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    onClick={jump.action}
                  >
                    {jump.label}
                  </button>
                ) : (
                  <span />
                )}
                {hints.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => setHintIndex((i) => (i + 1) % hints.length)}
                  >
                    换一条提示
                  </button>
                )}
              </div>
            </>
          ) : (
            <div style={{ padding: "8px 10px 10px", fontSize: 12.5, color: "var(--ink-muted)" }}>
              当前阶段暂无额外提示，可结合线索与笔记继续推进调查。
            </div>
          )}
        </div>,
        document.body
      );
    }

    if (localPopover.kind === "agent") {
      const width = 270;
      const left = Math.max(10, Math.min(localPopover.rect.left, vw - width - 10));
      const bottom = Math.max(10, vh - localPopover.rect.top + 6);
      return createPortal(
        <div
          ref={popoverCardRef}
          className="popover-card"
          style={{
            left: Math.round(left),
            bottom: Math.round(bottom),
            width,
            maxHeight: 280,
            overflowY: "auto"
          }}
          role="menu"
          aria-label="选择询问对象"
        >
          <div className="menu-section-label">选择询问对象</div>
          {orderedAgents.map((a) => (
            <button
              key={a.key}
              type="button"
              role="menuitem"
              className={`menu-item ${activeAgent?.key === a.key ? "is-active" : ""}`}
              onClick={() => {
                selectAgentCleanly(a.key);
                window.requestAnimationFrame(() => textareaRef.current?.focus());
              }}
            >
              <span className="menu-item-left">
                <span className="roster-seal">{extractMonogram(a.name)}</span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {a.name}
                </span>
              </span>
              {a.type === "npc" ? (
                <span className={`meta-dot is-${a.mood}`}>{MOOD_LABELS[a.mood]}</span>
              ) : (
                <span className="meta-dot">随行</span>
              )}
            </button>
          ))}
        </div>,
        document.body
      );
    }

    if (localPopover.kind === "evidence") {
      const width = 296;
      const left = Math.max(10, Math.min(localPopover.rect.right - width, vw - width - 10));
      const bottom = Math.max(10, vh - localPopover.rect.top + 6);
      const hasAny =
        discoveries.contradictions.length > 0 || discoveries.clues.length > 0;

      return createPortal(
        <div
          ref={popoverCardRef}
          className="popover-card"
          style={{
            left: Math.round(left),
            bottom: Math.round(bottom),
            width,
            maxHeight: 280,
            overflowY: "auto"
          }}
          role="menu"
          aria-label="出示已发现线索或矛盾"
        >
          <div className="menu-section-label">出示已发现线索或矛盾</div>
          {!hasAny ? (
            <div style={{ padding: "8px 10px", fontSize: 12.5, color: "var(--ink-muted)" }}>
              尚未发现可出示的线索或矛盾，先勘查现场或向证人了解情况吧。
            </div>
          ) : (
            <>
              {discoveries.contradictions.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() =>
                    fillComposerAndFocus(`关于「${c.title}」这处矛盾，你如何解释？`)
                  }
                >
                  <span className="menu-item-left">
                    <span className="stamp stamp-oxide">矛盾</span>
                    <span
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap"
                      }}
                    >
                      {c.title}
                    </span>
                  </span>
                </button>
              ))}
              {discoveries.clues.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() =>
                    fillComposerAndFocus(
                      `关于「${c.title}」（${c.text.slice(0, 26)}），你能说明一下吗？`
                    )
                  }
                >
                  <span className="menu-item-left">
                    <span className="stamp stamp-moss">线索</span>
                    <span
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap"
                      }}
                    >
                      {c.title}
                    </span>
                  </span>
                </button>
              ))}
            </>
          )}
        </div>,
        document.body
      );
    }

    return null;
  };

  const streamParagraphs = useMemo(() => {
    if (!streamingTurn?.assistantText) return [];
    return splitNfcParagraphs(streamingTurn.assistantText);
  }, [streamingTurn?.assistantText]);

  return (
    <aside className="rail-pane" aria-label="调查台">
      <div className="rail-head">
        <div className="seg-tabs" role="tablist" aria-label="调查视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={leftTab === "chat"}
            className={`seg-tab ${leftTab === "chat" ? "is-active" : ""}`}
            onClick={() => onLeftTabChange("chat")}
          >
            人物询问
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={leftTab === "scenes"}
            className={`seg-tab ${leftTab === "scenes" ? "is-active" : ""}`}
            onClick={() => onLeftTabChange("scenes")}
          >
            <span>现场勘查</span>
            {remainingSceneObjects > 0 && (
              <span className="seg-count">{remainingSceneObjects}</span>
            )}
          </button>
        </div>

        <div className="rail-head-actions">
          <button
            type="button"
            data-inv-popover-trigger="hint"
            className={`icon-btn icon-btn-sm ${localPopover?.kind === "hint" ? "is-active" : ""}`}
            aria-label="无剧透灵感提示"
            aria-expanded={localPopover?.kind === "hint"}
            title="灵感提示（不剧透）"
            onClick={(ev) => openLocalPopover("hint", ev.currentTarget)}
          >
            <LightbulbIcon size={15} />
          </button>
        </div>
      </div>

      {leftTab === "chat" ? (
        <>
          <div className="roster-strip" role="tablist" aria-label="可询问人物">
            {orderedAgents.map((agent) => {
              const turnCount = (turnsByAgent.get(agent.key) ?? []).length;
              const isSelected = activeAgent?.key === agent.key;
              return (
                <button
                  key={agent.key}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`roster-chip ${isSelected ? "is-active" : ""}`}
                  title={agent.name}
                  onClick={() => selectAgentCleanly(agent.key)}
                >
                  <span className="roster-seal" aria-hidden="true">
                    {extractMonogram(agent.name)}
                  </span>
                  <span>{shortAgentName(agent)}</span>
                  {turnCount === 0 && agent.type === "npc" && (
                    <span className="roster-unread-dot" title="尚未询问" />
                  )}
                </button>
              );
            })}
          </div>

          {activeAgent && (
            <div className="active-agent-bar">
              <div style={{ minWidth: 0 }}>
                <div className="active-agent-name">{activeAgent.name}</div>
                <p className="active-agent-role">{activeAgent.publicRole}</p>
              </div>
              {activeAgent.type === "npc" ? (
                <span className={`meta-dot is-${activeAgent.mood}`}>
                  {MOOD_LABELS[activeAgent.mood]}
                </span>
              ) : (
                <span className="meta-dot">随行</span>
              )}
            </div>
          )}

          <div
            style={{
              position: "relative",
              flex: 1,
              minHeight: 0,
              display: "flex",
              flexDirection: "column"
            }}
          >
            <div
              ref={chatStreamRef}
              id="chat-stream"
              className="chat-stream"
              onScroll={(ev) => {
                const el = ev.currentTarget;
                const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
                isNearBottomRef.current = nearBottom;
                if (nearBottom && hasUnreadBelow) {
                  setHasUnreadBelow(false);
                }
              }}
            >
              {activeAgent && activeTurns.length === 0 && !isStreamingActive && (
                <div className="agent-empty-card">
                  <div className="agent-empty-head">
                    <span className="agent-seal-lg" aria-hidden="true">
                      {extractMonogram(activeAgent.name)}
                    </span>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 14 }}>{activeAgent.name}</div>
                      <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                        尚未展开询问 · 可直接输入或从下方切入
                      </div>
                    </div>
                  </div>
                  <p className="agent-empty-desc">{activeAgent.publicRole}</p>
                  <div className="spark-list">
                    {buildSuggestedPrompts(activeAgent).map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        className="spark-btn"
                        onClick={() => fillComposerAndFocus(prompt)}
                      >
                        <span>{prompt}</span>
                        <ArrowUpRightIcon size={13} />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {activeTurns.map((turn) => {
                const paragraphs =
                  turn.assistantParagraphs.length > 0
                    ? turn.assistantParagraphs
                    : splitNfcParagraphs(turn.assistantReply);
                const resolvedClues = turn.discoveredClueKeys.map((key) => ({
                  key,
                  title: clueTitleByKey.get(key) ?? key
                }));
                const resolvedContras = turn.discoveredContradictionKeys.map((key) => ({
                  key,
                  title: contradictionTitleByKey.get(key) ?? key
                }));

                return (
                  <div key={turn.turnId} className="turn-block">
                    <div className="bubble bubble-user">
                      <p>{turn.userMessage}</p>
                    </div>
                    <div
                      className={`bubble bubble-assistant ${
                        turn.guardStatus === "repaired" ? "is-repaired" : ""
                      }`}
                    >
                      {paragraphs.map((p) => (
                        <HighlightedText
                          key={p.index}
                          text={p.text}
                          targetType="turn"
                          targetId={turn.turnId}
                          paragraphIndex={p.index}
                          sourceLabel={`${activeAgent?.name ?? "对话"} · 对话`}
                          highlights={highlights}
                          notesById={notesById}
                          flashingHighlightId={flashingHighlightId}
                          onHighlightClick={onHighlightClick}
                        />
                      ))}
                    </div>
                    {(resolvedClues.length > 0 || resolvedContras.length > 0) && (
                      <div className="turn-discoveries">
                        {resolvedClues.map((c) => (
                          <button
                            key={c.key}
                            type="button"
                            className="discovery-chip is-clue"
                            onClick={() => onJumpToDossier(c.key)}
                          >
                            <span>线索：{c.title}</span>
                          </button>
                        ))}
                        {resolvedContras.map((c) => (
                          <button
                            key={c.key}
                            type="button"
                            className="discovery-chip is-contra"
                            onClick={() => onJumpToDossier(c.key)}
                          >
                            <span>矛盾：{c.title}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {isStreamingActive && streamingTurn && (
                <div className="turn-block">
                  <div className="bubble bubble-user">
                    <p>{streamingTurn.userMessage}</p>
                  </div>
                  <div
                    className={`bubble bubble-assistant ${
                      streamingTurn.repaired ? "is-repaired" : ""
                    }`}
                    aria-live="polite"
                  >
                    {streamParagraphs.length > 0 ? (
                      streamParagraphs.map((p, idx) => (
                        <p key={p.index}>
                          {p.text}
                          {idx === streamParagraphs.length - 1 && (
                            <span className="ink-caret" aria-hidden="true" />
                          )}
                        </p>
                      ))
                    ) : (
                      <p className="muted">
                        正在回应…
                        <span className="ink-caret" aria-hidden="true" />
                      </p>
                    )}
                  </div>
                  {(streamingTurn.addedClues.length > 0 ||
                    streamingTurn.addedContradictions.length > 0) && (
                    <div className="turn-discoveries">
                      {streamingTurn.addedClues.map((c) => (
                        <button
                          key={c.key}
                          type="button"
                          className="discovery-chip is-clue"
                          onClick={() => onJumpToDossier(c.key)}
                        >
                          <span>线索：{c.title}</span>
                        </button>
                      ))}
                      {streamingTurn.addedContradictions.map((c) => (
                        <button
                          key={c.key}
                          type="button"
                          className="discovery-chip is-contra"
                          onClick={() => onJumpToDossier(c.key)}
                        >
                          <span>矛盾：{c.title}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {hasUnreadBelow && (
              <button
                type="button"
                className="btn btn-xs btn-primary"
                style={{
                  position: "absolute",
                  left: "50%",
                  bottom: 10,
                  transform: "translateX(-50%)",
                  borderRadius: 999,
                  boxShadow: "var(--shadow-sm)",
                  zIndex: 4
                }}
                onClick={() => {
                  const el = chatStreamRef.current;
                  if (el) {
                    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                  }
                  isNearBottomRef.current = true;
                  setHasUnreadBelow(false);
                }}
              >
                ↓ 新回应
              </button>
            )}
          </div>

          <form
            className="composer-shell"
            onSubmit={(ev) => {
              ev.preventDefault();
              void handleSubmit();
            }}
          >
            {mentionTrigger && mentionCandidates.length > 0 && (
              <div className="mention-popover" role="listbox" aria-label="选择询问角色">
                {mentionCandidates.map((agent, idx) => (
                  <button
                    key={agent.key}
                    type="button"
                    role="option"
                    aria-selected={idx === mentionIndex}
                    className={`mention-item ${idx === mentionIndex ? "is-selected" : ""}`}
                    onMouseDown={(ev) => {
                      ev.preventDefault();
                      applyMentionSelection(agent);
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 8,
                        minWidth: 0
                      }}
                    >
                      <span className="roster-seal">{extractMonogram(agent.name)}</span>
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap"
                        }}
                      >
                        <strong>@{agent.name}</strong>
                      </span>
                    </span>
                    {agent.type === "npc" ? (
                      <span className={`meta-dot is-${agent.mood}`}>
                        {MOOD_LABELS[agent.mood]}
                      </span>
                    ) : (
                      <span className="meta-dot">随行</span>
                    )}
                  </button>
                ))}
              </div>
            )}

            <div className="composer-meta-row">
              {activeAgent && (
                <span className="target-chip">
                  <span>@{activeAgent.name}</span>
                  <button
                    type="button"
                    data-inv-popover-trigger="agent"
                    aria-label="切换询问对象"
                    aria-expanded={localPopover?.kind === "agent"}
                    title="切换对象"
                    onClick={(ev) => openLocalPopover("agent", ev.currentTarget)}
                  >
                    <ChevronDownIcon size={12} />
                  </button>
                </span>
              )}

              <div className="composer-actions-inline">
                <button
                  type="button"
                  data-inv-popover-trigger="evidence"
                  className="composer-mini-btn"
                  aria-expanded={localPopover?.kind === "evidence"}
                  title="引用已发现线索或矛盾追问"
                  onClick={(ev) => openLocalPopover("evidence", ev.currentTarget)}
                >
                  <PaperclipIcon size={13} />
                  <span>出示证据</span>
                </button>
              </div>
            </div>

            <div className="composer-input-box">
              <textarea
                ref={textareaRef}
                id="composer-input"
                rows={2}
                aria-label="提问输入框"
                placeholder={
                  activeAgent
                    ? `向 ${shortAgentName(activeAgent)} 自由提问，或输入 @ 切换人物（Cmd/Ctrl + Enter 发送）…`
                    : "自由提问，或输入 @ 切换人物（Cmd/Ctrl + Enter 发送）…"
                }
                value={composerText}
                disabled={Boolean(streamingTurn)}
                onChange={(ev) =>
                  handleComposerChange(
                    ev.target.value,
                    ev.target.selectionStart ?? ev.target.value.length
                  )
                }
                onKeyDown={handleComposerKeyDown}
              />
              {streamingTurn ? (
                <button
                  type="button"
                  className="icon-btn icon-btn-sm icon-btn-danger composer-send"
                  aria-label="停止生成"
                  title="停止生成"
                  onClick={onAbortStream}
                >
                  <StopIcon size={14} />
                </button>
              ) : (
                <button
                  type="submit"
                  className={`icon-btn icon-btn-sm composer-send ${
                    composerText.trim() ? "is-active" : ""
                  }`}
                  aria-label="发送提问"
                  title="发送提问（Cmd/Ctrl + Enter）"
                  disabled={!composerText.trim()}
                >
                  <SendIcon size={15} />
                </button>
              )}
            </div>
          </form>
        </>
      ) : (
        <div ref={sceneScrollRef} className="scene-list-scroll">
          {scenes.length === 0 ? (
            <p className="muted" style={{ fontSize: 13, padding: "8px 4px" }}>
              当前幕暂无可勘查的独立现场，可先阅读正文或与人物对话推进调查。
            </p>
          ) : (
            scenes.map((scene) => {
              const leftCount = scene.objects.filter((o) => !o.inspected).length;
              return (
                <section
                  key={scene.key}
                  className="scene-block"
                  data-scene-key={scene.key}
                >
                  <div className="scene-block-head">
                    <h3 className="scene-block-title">{scene.title}</h3>
                    <span
                      className="tnum"
                      style={{ fontSize: 11.5, color: "var(--ink-muted)", flexShrink: 0 }}
                    >
                      {leftCount > 0 ? `${leftCount} 处待查` : "已全部勘查"}
                    </span>
                  </div>
                  {scene.location && scene.location !== scene.title && (
                    <div
                      style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}
                    >
                      {scene.location}
                    </div>
                  )}
                  {scene.illustrationBlobId && (
                    <img
                      className="scene-illustration"
                      src={resolveBlobUrl(scene.illustrationBlobId)}
                      alt={scene.title}
                    />
                  )}
                  {scene.ambientText && (
                    <p className="scene-block-ambient">{scene.ambientText}</p>
                  )}

                  <div className="scene-obj-list">
                    {scene.objects.map((obj) => {
                      const composite = `${scene.key}:${obj.id}`;
                      const fresh = freshResultsByKey[composite];
                      const busy = inspectingKey === composite;
                      const resultText = fresh?.description ?? obj.inspectResult ?? "";
                      const showResult = Boolean(resultText) && (obj.inspected || Boolean(fresh));
                      const firstClueTitle = fresh?.addedClues[0]?.title;

                      return (
                        <div key={obj.id} className="scene-obj-item">
                          <button
                            type="button"
                            className="scene-obj-btn"
                            disabled={Boolean(inspectingKey)}
                            onClick={() => void handleInspectObject(scene.key, obj.id)}
                          >
                            <span>{obj.name}</span>
                            {busy ? (
                              <span className="stamp stamp-brass">勘查中…</span>
                            ) : obj.inspected ? (
                              <span className="meta-dot is-calm">已勘查</span>
                            ) : (
                              <span className="stamp stamp-brass">勘查</span>
                            )}
                          </button>

                          {showResult && (
                            <div
                              className="scene-obj-result"
                              role="region"
                              aria-label={`${obj.name} 勘查结果`}
                            >
                              <div>{resultText}</div>
                              {fresh &&
                                (fresh.addedClues.length > 0 ||
                                  fresh.addedContradictions.length > 0) && (
                                  <div
                                    className="turn-discoveries"
                                    style={{ marginTop: 8 }}
                                  >
                                    {fresh.addedClues.map((c) => (
                                      <button
                                        key={c.key}
                                        type="button"
                                        className="discovery-chip is-clue"
                                        onClick={() => onJumpToDossier(c.key)}
                                      >
                                        <span>线索：{c.title}</span>
                                      </button>
                                    ))}
                                    {fresh.addedContradictions.map((c) => (
                                      <button
                                        key={c.key}
                                        type="button"
                                        className="discovery-chip is-contra"
                                        onClick={() => onJumpToDossier(c.key)}
                                      >
                                        <span>矛盾：{c.title}</span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              <div className="scene-obj-actions">
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-xs"
                                  onClick={() =>
                                    fillComposerAndFocus(
                                      `关于现场「${obj.name}」的勘查发现（${firstClueTitle || resultText.slice(0, 32)}），你怎么解释？`
                                    )
                                  }
                                >
                                  <MessageIcon size={12} />
                                  <span>引用追问</span>
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-xs"
                                  disabled={savingNoteKey === composite}
                                  onClick={() =>
                                    void handleSaveSceneResultNote(
                                      scene.title,
                                      obj.name,
                                      resultText,
                                      composite
                                    )
                                  }
                                >
                                  <NotebookIcon size={12} />
                                  <span>
                                    {savingNoteKey === composite ? "记录中…" : "记入笔记"}
                                  </span>
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })
          )}
        </div>
      )}

      {renderLocalPopover()}
    </aside>
  );
}
