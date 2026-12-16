import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { CopilotProposalDto, StudioDraftDetail } from "@new-novels/contracts";
import { useAppContext } from "../context/AppContext";
import { formatApiError } from "../lib/labels";
import { useOverlayLayer } from "../lib/overlay";
import { CheckIcon, CloseIcon, MaximizeIcon, SparklesIcon } from "./Icons";

export interface StudioCopilotPanelProps {
  draft: StudioDraftDetail;
  targetNodePath: string;
  targetNodeLabel: string;
  nodeExcerpt: string;
  prefilledInstruction: string;
  onDraftUpdated: (nextDraft: StudioDraftDetail) => void;
  onRestorePrevious?: (previousRevisionNo: number) => Promise<void> | void;
}

interface DiffSegment {
  type: "same" | "ins" | "del";
  text: string;
}

const FIELD_KEY_LABELS: Record<string, string> = {
  title: "标题",
  subtitle: "副标题",
  synopsis: "简介",
  text: "正文",
  description: "描述",
  bodyMarkdown: "章节正文",
  name: "名称",
  publicRole: "公开身份",
  speechStyle: "说话风格",
  emotionalBaseline: "情绪基线",
  stressResponse: "受压反应",
  summary: "摘要",
  unlockNarrative: "推进叙述",
  unlockRule: "触发规则",
  unlockHints: "线索提示",
  prompt: "指认问题",
  explanation: "解析",
  motive: "作案动机",
  method: "作案手法",
  culpritEntityName: "真凶",
  ambientText: "环境描写",
  inspectResult: "勘查结果",
  coverStory: "掩护说辞",
  deflectionDirectives: "回避策略",
  casePremise: "案件前提",
  setting: "舞台设定",
  sourceLabel: "来源标注",
  tag: "标签",
  visibility: "可见度"
};

function tokenizeFine(text: string): string[] {
  return text.match(/[\u4e00-\u9fff]|[A-Za-z0-9_]+|\s+|[^\s\u4e00-\u9fffA-Za-z0-9_]/g) ?? [];
}

function tokenizeClauses(text: string): string[] {
  return text.split(/(?<=[。！？；，、\n])|(?=\n)/).filter((s) => s.length > 0);
}

function pushSegment(list: DiffSegment[], type: DiffSegment["type"], text: string): void {
  if (!text) return;
  const last = list[list.length - 1];
  if (last && last.type === type) {
    last.text += text;
  } else {
    list.push({ type, text });
  }
}

function runLcsDiff(a: string[], b: string[]): DiffSegment[] {
  const m = a.length;
  const n = b.length;
  if (m === 0 && n === 0) return [];
  if (m === 0) return [{ type: "ins", text: b.join("") }];
  if (n === 0) return [{ type: "del", text: a.join("") }];

  const width = n + 1;
  const dp = new Uint16Array((m + 1) * width);

  for (let i = m - 1; i >= 0; i -= 1) {
    const ai = a[i];
    const row = i * width;
    const nextRow = (i + 1) * width;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (ai === b[j]) {
        dp[row + j] = (dp[nextRow + j + 1] ?? 0) + 1;
      } else {
        const down = dp[nextRow + j] ?? 0;
        const right = dp[row + j + 1] ?? 0;
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  const out: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      pushSegment(out, "same", a[i] ?? "");
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + (j + 1)] ?? 0)) {
      pushSegment(out, "del", a[i] ?? "");
      i += 1;
    } else {
      pushSegment(out, "ins", b[j] ?? "");
      j += 1;
    }
  }
  while (i < m) {
    pushSegment(out, "del", a[i] ?? "");
    i += 1;
  }
  while (j < n) {
    pushSegment(out, "ins", b[j] ?? "");
    j += 1;
  }
  return out;
}

function computeUnifiedDiff(before: string, after: string): DiffSegment[] {
  if (before === after) {
    return before ? [{ type: "same", text: before }] : [];
  }

  // Trim shared prefix and suffix first to keep LCS tight and fast even on long chapters
  let prefixLen = 0;
  const minLen = Math.min(before.length, after.length);
  while (prefixLen < minLen && before.charCodeAt(prefixLen) === after.charCodeAt(prefixLen)) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    before.charCodeAt(before.length - 1 - suffixLen) ===
      after.charCodeAt(after.length - 1 - suffixLen)
  ) {
    suffixLen += 1;
  }

  const prefix = before.slice(0, prefixLen);
  const suffix = suffixLen > 0 ? before.slice(before.length - suffixLen) : "";
  const midBefore = before.slice(prefixLen, before.length - suffixLen);
  const midAfter = after.slice(prefixLen, after.length - suffixLen);

  const fineA = tokenizeFine(midBefore);
  const fineB = tokenizeFine(midAfter);

  let midSegments: DiffSegment[];
  if (fineA.length * fineB.length <= 220_000) {
    midSegments = runLcsDiff(fineA, fineB);
  } else {
    const clauseA = tokenizeClauses(midBefore);
    const clauseB = tokenizeClauses(midAfter);
    if (clauseA.length * clauseB.length <= 220_000) {
      midSegments = runLcsDiff(clauseA, clauseB);
    } else {
      midSegments = [];
      pushSegment(midSegments, "del", midBefore);
      pushSegment(midSegments, "ins", midAfter);
    }
  }

  const result: DiffSegment[] = [];
  pushSegment(result, "same", prefix);
  for (const seg of midSegments) {
    pushSegment(result, seg.type, seg.text);
  }
  pushSegment(result, "same", suffix);
  return result;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatReadableValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "（空）";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "（空列表）";
    if (value.every((v) => typeof v === "string" || typeof v === "number")) {
      return value.join("、");
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function UnifiedStringDiff({ before, after }: { before: string; after: string }) {
  const segments = useMemo(() => computeUnifiedDiff(before, after), [before, after]);
  return (
    <div className="unified-diff-box" aria-label="修改前后行内字词对比">
      <div aria-hidden="true" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
        {segments.map((seg, idx) => {
          if (seg.type === "ins") {
            return (
              <ins key={idx} className="diff-ins">
                {seg.text}
              </ins>
            );
          }
          if (seg.type === "del") {
            return (
              <del key={idx} className="diff-del">
                {seg.text}
              </del>
            );
          }
          return <span key={idx}>{seg.text}</span>;
        })}
      </div>
      <span className="sr-only">修改后：{after}</span>
    </div>
  );
}

function StructuredProposalDiff({
  before,
  after
}: {
  before: unknown;
  after: unknown;
}) {
  if (typeof before === "string" && typeof after === "string") {
    return <UnifiedStringDiff before={before} after={after} />;
  }

  if (isPlainRecord(before) && isPlainRecord(after)) {
    const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)]));
    const changedEntries = keys
      .map((key) => ({
        key,
        label: FIELD_KEY_LABELS[key] ?? key,
        beforeVal: before[key],
        afterVal: after[key]
      }))
      .filter((entry) => JSON.stringify(entry.beforeVal) !== JSON.stringify(entry.afterVal));

    if (changedEntries.length === 0) {
      return (
        <div className="unified-diff-box" aria-label="修改前后对比">
          <span className="muted">字段内容无差异。</span>
        </div>
      );
    }

    return (
      <div
        className="unified-diff-box"
        aria-label="修改前后字段对比"
        style={{ display: "flex", flexDirection: "column", gap: 10 }}
      >
        {changedEntries.map((entry) => {
          const bStr = formatReadableValue(entry.beforeVal);
          const aStr = formatReadableValue(entry.afterVal);
          const segments = computeUnifiedDiff(bStr, aStr);
          return (
            <div
              key={entry.key}
              style={{
                paddingBottom: 8,
                borderBottom: "1px solid var(--border-subtle)"
              }}
            >
              <div
                style={{
                  fontFamily: "var(--ui)",
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "var(--ink-muted)",
                  marginBottom: 4
                }}
              >
                {entry.label}
              </div>
              <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                {segments.map((seg, idx) => {
                  if (seg.type === "ins") {
                    return (
                      <ins key={idx} className="diff-ins">
                        {seg.text}
                      </ins>
                    );
                  }
                  if (seg.type === "del") {
                    return (
                      <del key={idx} className="diff-del">
                        {seg.text}
                      </del>
                    );
                  }
                  return <span key={idx}>{seg.text}</span>;
                })}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <UnifiedStringDiff
      before={formatReadableValue(before)}
      after={formatReadableValue(after)}
    />
  );
}

export function StudioCopilotPanel({
  draft,
  targetNodePath,
  targetNodeLabel,
  nodeExcerpt,
  prefilledInstruction,
  onDraftUpdated,
  onRestorePrevious
}: StudioCopilotPanelProps) {
  const { client, pushToast } = useAppContext();
  const wideModalTitleId = useId();

  const [instruction, setInstruction] = useState(prefilledInstruction);
  const [generating, setGenerating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [proposalsByPath, setProposalsByPath] = useState<Map<string, CopilotProposalDto>>(
    () => new Map()
  );
  const [wideDiffOpen, setWideDiffOpen] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const generationSeqRef = useRef(0);

  const proposal = proposalsByPath.get(targetNodePath) ?? null;
  const cachedCount = proposalsByPath.size;

  useEffect(() => {
    if (prefilledInstruction) {
      setInstruction(prefilledInstruction);
    }
  }, [prefilledInstruction]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const { panelRef: widePanelRef, backdropHandlers: wideBackdropHandlers } =
    useOverlayLayer<HTMLDivElement>({
      open: wideDiffOpen && proposal !== null,
      blocked: applying,
      onClose: () => setWideDiffOpen(false)
    });

  const setCachedProposal = (path: string, next: CopilotProposalDto | null) => {
    setProposalsByPath((prev) => {
      const copy = new Map(prev);
      if (next) {
        copy.set(path, next);
      } else {
        copy.delete(path);
      }
      return copy;
    });
  };

  const handleCancelGeneration = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    generationSeqRef.current += 1;
    setGenerating(false);
    pushToast("已取消本次 Copilot 提案生成", "info");
  };

  const handleGenerateProposal = async () => {
    const trimmed = instruction.trim();
    if (!trimmed || generating) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const seq = ++generationSeqRef.current;
    const requestPath = targetNodePath;

    setGenerating(true);
    try {
      const res = await client.createCopilotProposal(
        draft.draftId,
        {
          targetNodePath: requestPath,
          quote: nodeExcerpt ? nodeExcerpt.slice(0, 1800) : undefined,
          instruction: trimmed
        },
        draft.revisionNo
      );
      if (controller.signal.aborted || generationSeqRef.current !== seq) {
        return;
      }
      setCachedProposal(requestPath, res.data);
      pushToast("已生成结构化修改提案，请审阅 Diff 后决定是否采纳", "info");
    } catch (err) {
      if (controller.signal.aborted || generationSeqRef.current !== seq) {
        return;
      }
      pushToast(formatApiError(err, "生成 Copilot 修改提案失败"), "error");
    } finally {
      if (generationSeqRef.current === seq) {
        abortControllerRef.current = null;
        setGenerating(false);
      }
    }
  };

  const handleApplyProposal = async () => {
    if (!proposal || applying) return;
    const previousRevNo = draft.revisionNo;
    const appliedPath = targetNodePath;

    setApplying(true);
    try {
      const res = await client.applyCopilotProposal(
        draft.draftId,
        proposal.proposalId,
        draft.revisionNo
      );
      onDraftUpdated(res.data);
      setCachedProposal(appliedPath, null);
      setWideDiffOpen(false);
      setInstruction("");
      pushToast(
        `已采纳修改并提交至 Rev #${res.data.revisionNo}`,
        "success",
        onRestorePrevious
          ? {
              action: {
                label: `撤销 (Rev #${previousRevNo})`,
                onClick: () => {
                  void onRestorePrevious(previousRevNo);
                }
              }
            }
          : undefined
      );
    } catch (err) {
      pushToast(formatApiError(err, "采纳修改提案失败"), "error");
    } finally {
      setApplying(false);
    }
  };

  return (
    <aside className="rail-pane" aria-label="Copilot 改写助手">
      <header className="rail-head">
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontWeight: 600,
            fontSize: 13.5
          }}
        >
          <SparklesIcon size={15} />
          <span>Copilot 改写助手</span>
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          disabled={!proposal}
          title="放大查看双栏完整对比"
          onClick={() => setWideDiffOpen(true)}
        >
          <MaximizeIcon size={13} />
          <span>放大对比</span>
        </button>
      </header>

      <div className="right-scroll" style={{ padding: 14 }}>
        <div style={{ marginBottom: 12 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
              marginBottom: 6
            }}
          >
            <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-muted)" }}>
              当前聚焦节点
            </span>
            {cachedCount > 0 && (
              <span className="stamp stamp-warm tnum" title="切到其他节点时待审阅提案会自动暂存">
                已暂存 {cachedCount} 项提案
              </span>
            )}
          </div>
          <div
            title={targetNodePath}
            style={{
              padding: "8px 10px",
              borderRadius: "var(--radius-sm)",
              background: "var(--surface-page)",
              border: "1px solid var(--border-subtle)",
              fontSize: 12.5,
              fontWeight: 500,
              marginBottom: 8
            }}
          >
            {targetNodeLabel}
          </div>
          {nodeExcerpt && (
            <div className="copilot-quote-box" title={targetNodePath}>
              {nodeExcerpt}
            </div>
          )}
        </div>

        <div style={{ marginBottom: 12 }}>
          <label className="field-label" htmlFor="copilot-instruction-input">
            修改建议
          </label>
          <textarea
            id="copilot-instruction-input"
            className="textarea"
            rows={4}
            placeholder="例如：把该角色在第二幕的供词写得更谨慎，补充与时间线矛盾的伏笔（Cmd/Ctrl + Enter 生成）…"
            value={instruction}
            disabled={generating || applying}
            onChange={(ev) => setInstruction(ev.target.value)}
            onKeyDown={(ev) => {
              if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
                ev.preventDefault();
                void handleGenerateProposal();
              }
            }}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 8 }}>
            {generating ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleCancelGeneration}
              >
                <CloseIcon size={13} />
                <span>取消生成</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!instruction.trim() || applying}
                onClick={() => void handleGenerateProposal()}
              >
                <SparklesIcon small />
                <span>生成修改提案</span>
              </button>
            )}
          </div>
        </div>

        {generating && (
          <div className="skeleton-card" role="status" aria-label="正在生成 Copilot 提案" style={{ marginTop: 12 }}>
            <div style={{ fontSize: 12, color: "var(--ink-muted)", marginBottom: 10 }}>
              正在推演结构化改写方案并预测公平性校验变化…
            </div>
            <span className="skeleton-line" style={{ width: "92%" }} />
            <span className="skeleton-line" style={{ width: "78%" }} />
            <span className="skeleton-line skeleton-line-sm" style={{ width: "54%" }} />
          </div>
        )}

        {!generating && proposal && (
          <section
            style={{
              borderTop: "1px solid var(--border-subtle)",
              paddingTop: 12,
              marginTop: 12
            }}
            aria-label="修改提案对比"
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 6,
                marginBottom: 8
              }}
            >
              <strong style={{ fontSize: 13 }}>
                待审阅改写提案（{proposal.operations.length} 项变更）
              </strong>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-label="放弃提案"
                onClick={() => setCachedProposal(targetNodePath, null)}
              >
                <CloseIcon small />
              </button>
            </div>

            <p style={{ margin: "0 0 10px", fontSize: 12.5, lineHeight: 1.6, color: "var(--ink-soft)" }}>
              {proposal.rationale}
            </p>

            <div className="diff-delta-box" aria-label="预测公平性校验变化">
              <div style={{ fontWeight: 600, marginBottom: 6 }}>预测校验变化</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
                <span
                  className={`stamp tnum ${
                    proposal.predictedValidation.fatalCount > 0 ? "stamp-oxide" : "stamp-moss"
                  }`}
                >
                  预计致命：{proposal.predictedValidation.fatalCount}
                </span>
                <span className="stamp stamp-brass tnum">
                  预计警告：{proposal.predictedValidation.warningCount}
                </span>
              </div>
              {proposal.resolvedIssueCodes.length > 0 && (
                <div style={{ color: "var(--accent)", marginBottom: 4 }}>
                  将修复：{proposal.resolvedIssueCodes.join("、")}
                </div>
              )}
              {proposal.introducedIssueCodes.length > 0 && (
                <div style={{ color: "var(--oxide)" }}>
                  可能引入：{proposal.introducedIssueCodes.join("、")}
                </div>
              )}
              {proposal.resolvedIssueCodes.length === 0 &&
                proposal.introducedIssueCodes.length === 0 && (
                  <div className="muted">不新增校验问题。</div>
                )}
            </div>

            <StructuredProposalDiff
              before={proposal.beforeSnippet}
              after={proposal.afterSnippet}
            />

            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ flex: 1 }}
                disabled={applying}
                onClick={() => void handleApplyProposal()}
              >
                <CheckIcon small />
                <span>{applying ? "应用中…" : "采纳应用"}</span>
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={applying}
                onClick={() => setWideDiffOpen(true)}
              >
                双栏看全
              </button>
            </div>
          </section>
        )}
      </div>

      {wideDiffOpen && proposal && (
        <div
          className="overlay-backdrop modal-backdrop"
          role="presentation"
          {...wideBackdropHandlers}
        >
          <div
            ref={widePanelRef}
            tabIndex={-1}
            className="modal-card modal-card-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby={wideModalTitleId}
          >
            <div className="modal-head">
              <h2 id={wideModalTitleId}>双栏完整对比 · {targetNodeLabel}</h2>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-label="关闭双栏对比"
                disabled={applying}
                onClick={() => setWideDiffOpen(false)}
              >
                <CloseIcon size={16} />
              </button>
            </div>

            <p style={{ margin: "0 0 14px", fontSize: 13, color: "var(--ink-soft)", lineHeight: 1.6 }}>
              {proposal.rationale}
            </p>

            <div className="diff-grid" style={{ gap: 14 }}>
              <div
                style={{
                  padding: 14,
                  borderRadius: "var(--radius-md)",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--surface-rail)",
                  maxHeight: "52vh",
                  overflowY: "auto"
                }}
              >
                <div
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: "var(--oxide)",
                    marginBottom: 8
                  }}
                >
                  修改前（原文）
                </div>
                <div
                  style={{
                    fontFamily: "var(--reader)",
                    fontSize: 14.5,
                    lineHeight: 1.8,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word"
                  }}
                >
                  {formatReadableValue(proposal.beforeSnippet)}
                </div>
              </div>

              <div
                style={{
                  padding: 14,
                  borderRadius: "var(--radius-md)",
                  border: "1px solid var(--accent)",
                  background: "var(--surface-page)",
                  maxHeight: "52vh",
                  overflowY: "auto"
                }}
              >
                <div
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: "var(--accent)",
                    marginBottom: 8
                  }}
                >
                  修改后（提案）
                </div>
                <div
                  style={{
                    fontFamily: "var(--reader)",
                    fontSize: 14.5,
                    lineHeight: 1.8,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word"
                  }}
                >
                  {formatReadableValue(proposal.afterSnippet)}
                </div>
              </div>
            </div>

            <div className="modal-actions">
              <button
                type="button"
                className="btn"
                disabled={applying}
                onClick={() => setWideDiffOpen(false)}
              >
                关闭
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={applying}
                onClick={() => void handleApplyProposal()}
              >
                <CheckIcon small />
                <span>{applying ? "应用中…" : "采纳应用"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
