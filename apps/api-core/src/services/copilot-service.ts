import crypto from "node:crypto";
import {
  casePackageV2Schema,
  jsonPatchOpSchema,
  type CasePackageV2,
  type CopilotProposalDto,
  type CreateCopilotProposalRequest,
  type JsonPatchOp,
  type StudioDraftDetail
} from "@new-novels/contracts";
import {
  applyJsonPatchWithReverse,
  lintCasePackageV2,
  splitIntoNormalizedParagraphs
} from "@new-novels/domain";
import { AppError, type RuntimePorts } from "@new-novels/ports";
import { z } from "zod";

const copilotLlmOutputSchema = z.object({
  rationale: z.string().min(1),
  operations: z.array(jsonPatchOpSchema).min(1)
});

function decodePointerSegment(seg: string): string {
  return seg.replace(/~1/g, "/").replace(/~0/g, "~");
}

export function getValueAtJsonPointer(doc: unknown, pointer: string): unknown {
  if (!pointer || pointer === "/") return doc;
  const parts = pointer
    .replace(/^\/+/, "")
    .split("/")
    .map(decodePointerSegment);
  let cursor: unknown = doc;
  for (const part of parts) {
    if (Array.isArray(cursor)) {
      const idx = Number.parseInt(part, 10);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) return undefined;
      cursor = cursor[idx];
    } else if (cursor !== null && typeof cursor === "object") {
      cursor = (cursor as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cursor;
}

/**
 * If any patch operation modifies `/chapters/<idx>/bodyMarkdown`, automatically recomputes
 * NFC-normalized UTF-16 `paragraphs` for that chapter so manual & Copilot prose edits
 * never desync `paragraphs` / `charCount`.
 */
export function syncChapterParagraphsAfterPatch(
  pkg: CasePackageV2,
  ops: JsonPatchOp[]
): CasePackageV2 {
  const touchedChapters = new Set<number>();
  for (const op of ops) {
    const match = /^\/chapters\/(\d+)(?:\/bodyMarkdown)?$/.exec(op.path);
    if (match) {
      const idx = Number.parseInt(match[1]!, 10);
      if (idx >= 0 && idx < pkg.chapters.length) {
        touchedChapters.add(idx);
      }
    }
  }
  if (touchedChapters.size === 0) return pkg;

  const updated = structuredClone(pkg);
  for (const idx of touchedChapters) {
    const ch = updated.chapters[idx];
    if (!ch) continue;
    const paragraphs = splitIntoNormalizedParagraphs(ch.bodyMarkdown);
    if (paragraphs.length > 0) {
      ch.paragraphs = paragraphs;
      ch.bodyMarkdown = paragraphs.map((p) => p.text).join("\n\n");
    }
  }
  return updated;
}

export async function generateCopilotProposal(params: {
  draft: StudioDraftDetail;
  request: CreateCopilotProposalRequest;
  ports: RuntimePorts;
  signal?: AbortSignal;
}): Promise<CopilotProposalDto> {
  const { draft, request, ports, signal } = params;
  if (!ports.llm.isEnabled()) {
    throw new AppError(
      "TEXT_AI_UNAVAILABLE",
      503,
      "Text AI service is unavailable for Studio Copilot"
    );
  }

  const beforeSnippet = getValueAtJsonPointer(draft.casePackage, request.targetNodePath);
  const currentIssuesSummary = draft.validationReport.issues
    .slice(0, 12)
    .map((i) => `[${i.severity}] ${i.code} (${i.path}): ${i.message}`)
    .join("\n");

  const systemPrompt = [
    "你是推理案件编辑器（Studio Workbench）的精确补丁助手（Copilot）。",
    "你必须输出严格 JSON 对象，包含 `rationale`（中文说明）和 `operations`（受限 RFC 6902 JSON Patch 数组，仅支持 add / replace / remove）。",
    "禁止修改 `/manifest/slug` 或 `/manifest/schemaVersion`，禁止替换根节点 `/`。",
    "所有补丁必须保持 CasePackageV2 结构合法且符合公平推理（不得提前剧透真凶，保持所有可达性闭合）。",
    '输出格式：{"rationale":"简短修改理由","operations":[{"op":"replace","path":"/chapters/0/title","value":"..."}]}'
  ].join("\n");

  const userPrompt = [
    `目标节点路径：${request.targetNodePath}`,
    request.quote ? `选中摘录：${request.quote}` : "",
    `用户修改指令：${request.instruction}`,
    `目标节点当前内容：\n${JSON.stringify(beforeSnippet ?? null, null, 2).slice(0, 4000)}`,
    currentIssuesSummary ? `当前校验问题：\n${currentIssuesSummary}` : "当前无校验错误。"
  ]
    .filter(Boolean)
    .join("\n\n");

  const res = await ports.llm.complete({
    tier: "primary",
    maxTokens: 1600,
    temperature: 0.3,
    signal,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt }
    ]
  });

  const jsonStart = res.text.indexOf("{");
  const jsonEnd = res.text.lastIndexOf("}");
  if (jsonStart === -1 || jsonEnd <= jsonStart) {
    throw new AppError(
      "AI_UPSTREAM_UNAVAILABLE",
      502,
      "Copilot did not return a valid structured patch proposal"
    );
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(res.text.slice(jsonStart, jsonEnd + 1));
  } catch {
    throw new AppError(
      "AI_UPSTREAM_UNAVAILABLE",
      502,
      "Copilot returned malformed JSON patch output"
    );
  }

  const parsed = copilotLlmOutputSchema.safeParse(parsedRaw);
  if (!parsed.success) {
    throw new AppError(
      "AI_UPSTREAM_UNAVAILABLE",
      502,
      "Copilot patch output failed schema validation",
      {
        details: {
          issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }))
        }
      }
    );
  }

  let patchedDoc: CasePackageV2;
  try {
    const applied = applyJsonPatchWithReverse(
      draft.casePackage as unknown as Record<string, unknown>,
      parsed.data.operations
    );
    patchedDoc = syncChapterParagraphsAfterPatch(
      applied.nextDoc as unknown as CasePackageV2,
      parsed.data.operations
    );
  } catch (err) {
    throw new AppError(
      "INVALID_REQUEST",
      422,
      err instanceof Error ? `Copilot patch failed dry-run: ${err.message}` : "Copilot patch failed dry-run"
    );
  }

  const schemaCheck = casePackageV2Schema.safeParse(patchedDoc);
  const predictedValidation = lintCasePackageV2(
    schemaCheck.success ? schemaCheck.data : patchedDoc
  );

  const beforeCodes = new Set(draft.validationReport.issues.map((i) => `${i.code}:${i.path}`));
  const afterCodes = new Set(predictedValidation.issues.map((i) => `${i.code}:${i.path}`));

  const resolvedIssueCodes = Array.from(
    new Set(
      draft.validationReport.issues
        .filter((i) => !afterCodes.has(`${i.code}:${i.path}`))
        .map((i) => i.code)
    )
  );
  const introducedIssueCodes = Array.from(
    new Set(
      predictedValidation.issues
        .filter((i) => !beforeCodes.has(`${i.code}:${i.path}`))
        .map((i) => i.code)
    )
  );

  const afterSnippet = getValueAtJsonPointer(patchedDoc, request.targetNodePath);

  return {
    proposalId: crypto.randomUUID(),
    draftId: draft.draftId,
    baseRevisionNo: draft.revisionNo,
    targetNodePath: request.targetNodePath,
    rationale: parsed.data.rationale,
    operations: parsed.data.operations,
    beforeSnippet: beforeSnippet ?? null,
    afterSnippet: afterSnippet ?? null,
    predictedValidation,
    resolvedIssueCodes,
    introducedIssueCodes,
    createdAt: new Date().toISOString()
  };
}
