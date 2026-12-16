import { useEffect, useState } from "react";
import type { CopilotProposalDto, StudioDraftDetail } from "@new-novels/contracts";
import { useAppContext } from "../context/AppContext";
import { formatApiError } from "../lib/labels";
import { CheckIcon, CloseIcon, SparklesIcon } from "./Icons";

interface StudioCopilotPanelProps {
  draft: StudioDraftDetail;
  targetNodePath: string;
  targetNodeLabel: string;
  nodeExcerpt: string;
  prefilledInstruction: string;
  onDraftUpdated: (nextDraft: StudioDraftDetail) => void;
}

function formatSnippet(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "(空)";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function StudioCopilotPanel({
  draft,
  targetNodePath,
  targetNodeLabel,
  nodeExcerpt,
  prefilledInstruction,
  onDraftUpdated
}: StudioCopilotPanelProps) {
  const { client, pushToast } = useAppContext();

  const [instruction, setInstruction] = useState(prefilledInstruction);
  const [generating, setGenerating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [proposal, setProposal] = useState<CopilotProposalDto | null>(null);

  useEffect(() => {
    if (prefilledInstruction) {
      setInstruction(prefilledInstruction);
    }
  }, [prefilledInstruction]);

  useEffect(() => {
    setProposal(null);
  }, [targetNodePath]);

  const handleGenerateProposal = async () => {
    const trimmed = instruction.trim();
    if (!trimmed || generating) return;
    setGenerating(true);
    try {
      const res = await client.createCopilotProposal(
        draft.draftId,
        {
          targetNodePath,
          quote: nodeExcerpt ? nodeExcerpt.slice(0, 1800) : undefined,
          instruction: trimmed
        },
        draft.revisionNo
      );
      setProposal(res.data);
      pushToast("已生成结构化修改提案，请审阅 Diff 后决定是否采纳", "info");
    } catch (err) {
      pushToast(formatApiError(err, "生成 Copilot 修改提案失败"), "error");
    } finally {
      setGenerating(false);
    }
  };

  const handleApplyProposal = async () => {
    if (!proposal || applying) return;
    setApplying(true);
    try {
      const res = await client.applyCopilotProposal(
        draft.draftId,
        proposal.proposalId,
        draft.revisionNo
      );
      onDraftUpdated(res.data);
      setProposal(null);
      setInstruction("");
      pushToast(`已采纳修改并提交至 Rev #${res.data.revisionNo}`, "success");
    } catch (err) {
      pushToast(formatApiError(err, "采纳修改提案失败"), "error");
    } finally {
      setApplying(false);
    }
  };

  return (
    <aside className="wb-copilot" aria-label="Copilot 改写助手">
      <header className="pane-head">
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <SparklesIcon small />
          <h2>Copilot 改写助手</h2>
        </div>
        <span className="pill pill-slate" title={targetNodePath}>
          {targetNodePath}
        </span>
      </header>

      <div className="wb-copilot-body">
        <div style={{ marginBottom: 10 }}>
          <span className="field-label">当前引用节点 · {targetNodeLabel}</span>
          <div className="copilot-quote-box">{nodeExcerpt || "当前节点暂无文本摘录"}</div>
        </div>

        <div style={{ marginBottom: 12 }}>
          <label className="field-label" htmlFor="copilot-instruction-input">
            修改建议
          </label>
          <textarea
            id="copilot-instruction-input"
            className="textarea"
            rows={4}
            placeholder="例如：把该角色在第二幕的供词写得更谨慎，补充与时间线矛盾的伏笔…"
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
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!instruction.trim() || generating || applying}
              onClick={() => void handleGenerateProposal()}
            >
              <SparklesIcon small />
              {generating ? "生成提案中…" : "生成修改提案"}
            </button>
          </div>
        </div>

        {proposal && (
          <section
            style={{
              borderTop: "1px solid var(--line)",
              paddingTop: 12,
              marginTop: 12
            }}
            aria-label="修改提案对比"
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <strong style={{ fontSize: 13.5 }}>提案审阅（{proposal.operations.length} 项 Patch）</strong>
              <button
                type="button"
                className="icon-btn"
                aria-label="放弃提案"
                onClick={() => setProposal(null)}
              >
                <CloseIcon small />
              </button>
            </div>

            <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--ink-soft)" }}>
              {proposal.rationale}
            </p>

            <div className="diff-delta-box" aria-label="预测公平性校验变化">
              <div style={{ fontWeight: 600, marginBottom: 6 }}>预测校验变化</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
                <span className="pill">
                  预计致命：{proposal.predictedValidation.fatalCount}
                </span>
                <span className="pill">
                  预计警告：{proposal.predictedValidation.warningCount}
                </span>
              </div>
              {proposal.resolvedIssueCodes.length > 0 && (
                <div style={{ color: "var(--moss)", marginBottom: 4 }}>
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

            <div className="diff-grid" aria-label="修改前后对比">
              <div className="diff-col diff-before">
                <strong style={{ display: "block", marginBottom: 4 }}>修改前 (Before)</strong>
                {formatSnippet(proposal.beforeSnippet)}
              </div>
              <div className="diff-col diff-after">
                <strong style={{ display: "block", marginBottom: 4 }}>修改后 (After)</strong>
                {formatSnippet(proposal.afterSnippet)}
              </div>
            </div>

            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ flex: 1 }}
                disabled={applying}
                onClick={() => void handleApplyProposal()}
              >
                <CheckIcon small />
                {applying ? "应用中…" : "采纳应用"}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={applying}
                onClick={() => setProposal(null)}
              >
                放弃
              </button>
            </div>
          </section>
        )}
      </div>
    </aside>
  );
}
