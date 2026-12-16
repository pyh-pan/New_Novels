import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from "react";
import type {
  DiscoveredClueSummary,
  DiscoveredContradictionSummary,
  InvestigationTurnDto,
  PlayerNoteDto,
  PublicAgentCard,
  TextHighlightDto
} from "@new-novels/contracts";
import { splitNfcParagraphs } from "../lib/anchors";
import { MOOD_LABELS, MOOD_PILL_CLASS } from "../lib/labels";
import { HighlightedText } from "./HighlightedText";
import { ChevronDownIcon, ChevronRightIcon, SendIcon, StopIcon } from "./Icons";

export interface StreamingTurnState {
  turnId: string | null;
  agentKey: string;
  userMessage: string;
  assistantText: string;
  addedClues: DiscoveredClueSummary[];
  addedContradictions: DiscoveredContradictionSummary[];
}

interface InvestigationPaneProps {
  agents: PublicAgentCard[];
  turns: InvestigationTurnDto[];
  streamingTurn: StreamingTurnState | null;
  highlights: readonly TextHighlightDto[];
  notesById: ReadonlyMap<string, PlayerNoteDto>;
  composerText: string;
  onComposerTextChange: (val: string) => void;
  onSubmitQuestion: (targetAgentKey: string, message: string) => Promise<void>;
  onAbortStream: () => void;
  onHighlightClick?: (highlight: TextHighlightDto, note: PlayerNoteDto | null) => void;
}

interface MentionTrigger {
  startIndex: number;
  query: string;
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
  fallbackGeneralKey: string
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
  return { agentKey: fallbackGeneralKey, cleanedMessage: trimmed };
}

export function InvestigationPane({
  agents,
  turns,
  streamingTurn,
  highlights,
  notesById,
  composerText,
  onComposerTextChange,
  onSubmitQuestion,
  onAbortStream,
  onHighlightClick
}: InvestigationPaneProps) {
  const orderedAgents = useMemo(() => {
    const generals = agents.filter((a) => a.type === "general");
    const npcs = agents.filter((a) => a.type !== "general");
    return [...generals, ...npcs];
  }, [agents]);

  const defaultGeneralKey = orderedAgents.find((a) => a.type === "general")?.key ?? orderedAgents[0]?.key ?? "general";

  const [openMap, setOpenMap] = useState<Record<string, boolean>>(() => ({
    [defaultGeneralKey]: true
  }));
  const [explicitTargetKey, setExplicitTargetKey] = useState<string | null>(null);
  const [mentionTrigger, setMentionTrigger] = useState<MentionTrigger | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const activeStreamEndRef = useRef<HTMLDivElement | null>(null);

  const turnsByAgent = useMemo(() => {
    const map = new Map<string, InvestigationTurnDto[]>();
    for (const t of turns) {
      const list = map.get(t.agentKey);
      if (list) list.push(t);
      else map.set(t.agentKey, [t]);
    }
    return map;
  }, [turns]);

  // Auto-open the agent module receiving a live stream
  useEffect(() => {
    if (streamingTurn) {
      setOpenMap((prev) => (prev[streamingTurn.agentKey] ? prev : { ...prev, [streamingTurn.agentKey]: true }));
    }
  }, [streamingTurn]);

  useEffect(() => {
    if (streamingTurn && activeStreamEndRef.current && typeof activeStreamEndRef.current.scrollIntoView === "function") {
      activeStreamEndRef.current.scrollIntoView({ block: "nearest" });
    }
  }, [streamingTurn?.assistantText, streamingTurn]);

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

  const resolvedTarget = useMemo(() => {
    const fallback =
      explicitTargetKey && orderedAgents.some((a) => a.key === explicitTargetKey)
        ? explicitTargetKey
        : defaultGeneralKey;
    return resolveTargetAgent(composerText, orderedAgents, fallback);
  }, [composerText, orderedAgents, explicitTargetKey, defaultGeneralKey]);

  const activeAgentObj = orderedAgents.find((a) => a.key === resolvedTarget.agentKey) ?? orderedAgents[0];

  const applyMentionSelection = (agent: PublicAgentCard) => {
    if (!mentionTrigger) return;
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? composerText.length;
    const before = composerText.slice(0, mentionTrigger.startIndex);
    const after = composerText.slice(cursor);
    const inserted = `@${agent.name} `;
    const nextText = `${before}${inserted}${after}`;
    onComposerTextChange(nextText);
    setExplicitTargetKey(agent.key);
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
    if (streamingTurn) return;
    const trimmed = composerText.trim();
    if (!trimmed) return;
    const { agentKey, cleanedMessage } = resolvedTarget;
    if (!cleanedMessage) return;
    setMentionTrigger(null);
    setOpenMap((prev) => ({ ...prev, [agentKey]: true }));
    await onSubmitQuestion(agentKey, cleanedMessage);
  };

  const handleComposerChange = (value: string, cursorPos: number) => {
    onComposerTextChange(value);
    const trigger = detectMentionTrigger(value, cursorPos);
    setMentionTrigger(trigger);
  };

  const handleKeyDown = (ev: ReactKeyboardEvent<HTMLTextAreaElement>) => {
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

  return (
    <section className="workspace-pane investigation-pane" aria-label="调查台">
      <header className="pane-head">
        <h2>调查台</h2>
        <span className="muted" style={{ fontSize: 12 }}>
          {orderedAgents.length} 位可询问
        </span>
      </header>

      <div className="agent-accordion-list">
        {orderedAgents.map((agent) => {
          const agentTurns = turnsByAgent.get(agent.key) ?? [];
          const isStreamingHere = streamingTurn?.agentKey === agent.key;
          const isOpen = Boolean(openMap[agent.key]);
          const hasContent = agentTurns.length > 0 || isStreamingHere;
          const messageCount = agentTurns.length * 2 + (isStreamingHere ? 1 : 0);

          return (
            <article
              key={agent.key}
              className={`agent-module ${isOpen && hasContent ? "is-open" : ""}`}
              data-agent-key={agent.key}
            >
              <button
                type="button"
                className="agent-module-head"
                aria-expanded={isOpen}
                onClick={() => {
                  setOpenMap((prev) => ({ ...prev, [agent.key]: !prev[agent.key] }));
                  setExplicitTargetKey(agent.key);
                }}
              >
                <span className="agent-title-block">
                  <strong className="agent-name">{agent.name}</strong>
                  <span className="agent-role">{agent.publicRole}</span>
                </span>
                {agent.type === "npc" ? (
                  <span className={`pill ${MOOD_PILL_CLASS[agent.mood]}`}>
                    {MOOD_LABELS[agent.mood]}
                  </span>
                ) : (
                  <span className="pill">通用</span>
                )}
                <span className="agent-count">{messageCount} 条</span>
                {isOpen ? <ChevronDownIcon small /> : <ChevronRightIcon small />}
              </button>

              {isOpen && hasContent && (
                <div className="agent-module-body">
                  <div className="turn-list">
                    {agentTurns.map((turn) => {
                      const paragraphs =
                        turn.assistantParagraphs.length > 0
                          ? turn.assistantParagraphs
                          : splitNfcParagraphs(turn.assistantReply);
                      return (
                        <div key={turn.turnId} className="turn-pair">
                          <div className="bubble bubble-user">
                            <p>{turn.userMessage}</p>
                          </div>
                          <div className="bubble bubble-assistant">
                            {paragraphs.map((p) => (
                              <HighlightedText
                                key={p.index}
                                text={p.text}
                                targetType="turn"
                                targetId={turn.turnId}
                                paragraphIndex={p.index}
                                sourceLabel={`${agent.name} · 对话`}
                                highlights={highlights}
                                notesById={notesById}
                                onHighlightClick={onHighlightClick}
                              />
                            ))}
                          </div>
                          {(turn.discoveredClueKeys.length > 0 ||
                            turn.discoveredContradictionKeys.length > 0) && (
                            <div className="turn-discovery-strip">
                              {turn.discoveredClueKeys.length > 0 && (
                                <span className="pill pill-moss">
                                  获得 {turn.discoveredClueKeys.length} 条新线索
                                </span>
                              )}
                              {turn.discoveredContradictionKeys.length > 0 && (
                                <span className="pill pill-oxide">
                                  发现 {turn.discoveredContradictionKeys.length} 处矛盾
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {isStreamingHere && streamingTurn && (
                      <div className="turn-pair">
                        <div className="bubble bubble-user">
                          <p>{streamingTurn.userMessage}</p>
                        </div>
                        <div className="bubble bubble-assistant is-streaming" aria-live="polite">
                          {streamingTurn.assistantText ? (
                            splitNfcParagraphs(streamingTurn.assistantText).map((p) => (
                              <p key={p.index}>{p.text}</p>
                            ))
                          ) : (
                            <p className="muted">正在回应…</p>
                          )}
                        </div>
                        {(streamingTurn.addedClues.length > 0 ||
                          streamingTurn.addedContradictions.length > 0) && (
                          <div className="turn-discovery-strip">
                            {streamingTurn.addedClues.map((c) => (
                              <span key={c.key} className="pill pill-moss">
                                线索：{c.title}
                              </span>
                            ))}
                            {streamingTurn.addedContradictions.map((c) => (
                              <span key={c.key} className="pill pill-oxide">
                                矛盾：{c.title}
                              </span>
                            ))}
                          </div>
                        )}
                        <div ref={activeStreamEndRef} />
                      </div>
                    )}
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>

      <form
        className="composer-wrap"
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
                <span>
                  <strong>@{agent.name}</strong>{" "}
                  <span className="muted" style={{ fontSize: 12 }}>
                    {agent.publicRole}
                  </span>
                </span>
                {agent.type === "npc" && (
                  <span className={`pill ${MOOD_PILL_CLASS[agent.mood]}`}>
                    {MOOD_LABELS[agent.mood]}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}

        <div className="composer-target-row">
          <span>
            当前对象：<strong>{activeAgentObj?.name ?? "调查助手"}</strong>
          </span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ minHeight: 24, padding: "0 6px" }}
            onClick={() => {
              const el = textareaRef.current;
              const next = `${composerText}${composerText && !composerText.endsWith(" ") ? " " : ""}@`;
              onComposerTextChange(next);
              setMentionTrigger({ startIndex: next.length - 1, query: "" });
              window.setTimeout(() => el?.focus(), 0);
            }}
          >
            @ 切换角色
          </button>
        </div>

        <div className="composer-box">
          <textarea
            ref={textareaRef}
            aria-label="提问输入框"
            placeholder="提问，或输入 @角色名 选择询问对象（Cmd/Ctrl + Enter 发送）"
            value={composerText}
            disabled={Boolean(streamingTurn)}
            onChange={(ev) =>
              handleComposerChange(ev.target.value, ev.target.selectionStart ?? ev.target.value.length)
            }
            onKeyDown={handleKeyDown}
          />
          {streamingTurn ? (
            <button
              type="button"
              className="icon-btn danger composer-send-btn"
              aria-label="停止生成"
              title="停止生成"
              onClick={onAbortStream}
            >
              <StopIcon small />
            </button>
          ) : (
            <button
              type="submit"
              className="icon-btn composer-send-btn"
              aria-label="发送提问"
              title="发送提问（Cmd/Ctrl + Enter）"
              disabled={!composerText.trim()}
            >
              <SendIcon small />
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
