# Studio v2 Runner Contract

Studio v2 Runner 是 `new-novels-case-adapter` 的产品化异步执行契约。创作者在 `/studio` 上传原著、导入案件包或派生已有案件后，后端通过 PostgreSQL 16 驱动的 5 阶段可恢复 DAG 与 Copilot RFC 6902 Patch 引擎完成改编、审阅与合规发布。

## 1. Skill 注入清单

Studio 后台 Worker 在执行原著改编任务时加载以下版本化文档，并将版本与路径写入任务审计元数据：

- `skills/new-novels-case-adapter/SKILL.md`
- `skills/new-novels-case-adapter/references/case-package-v2.md`
- `skills/new-novels-case-adapter/references/novel-to-case-workflow.md`
- `skills/new-novels-case-adapter/references/studio-runner-contract.md`

## 2. 原著改编入口与 5 阶段异步 DAG

### 2.1 任务创建与进度流

- **创建任务**：`POST /api/v1/studio/adaptations`（`multipart/form-data`，支持 `.txt` / `.md` / `.pdf` 与可选 `title`，必带 `Idempotency-Key`）。
  - 原始文件先通过 `BlobStoragePort` 存入 `blobs`（Stage 1 走 PG LO，Stage 2/3 走 S3/R2），再在短事务中写入 `studio_jobs` 与 5 条 `studio_job_steps`，立即返回 **HTTP `202 Accepted`**（`{ jobId, status, eventsPath, pollPath }`）。
- **实时订阅与降级**：
  - `GET /api/v1/studio/jobs/:jobId/events`（SSE）：推送 `job.snapshot`、`step.started`、`step.completed`、`job.completed`、`job.failed`。
  - `GET /api/v1/studio/jobs/:jobId`（REST 轮询兜底）。
- **断点续跑**：`POST /api/v1/studio/jobs/:jobId/retry` 从失败节点原地恢复调度，已成功步骤的检查点（`output_jsonb`）直接复用。

### 2.2 后台 Worker 调度约束

- Worker 通过短事务 `SELECT ... FROM studio_jobs WHERE ... FOR UPDATE SKIP LOCKED LIMIT 1` 认领任务并更新租约 `locked_until`，**立即提交释放数据库连接，严禁跨 LLM/图像生成网络请求持有 PG 事务**。
- 每阶段完成后持久化检查点并发送 `pg_notify('studio_job_events', jobId)`。

### 2.3 5 阶段 DAG 步骤定义

| `stepOrder` | `stepKey` | 模型层级 | 核心产出与检查点 |
|---:|---|---|---|
| 0 | `ingest_and_spine` | `primary`（`gpt-6.1-sol` / 云端主力） | 文本提取、原著画像（含 `rightsStatus`）、5 标签分段表、公平推理主干与 **Frozen Canonical Key Registry** |
| 1 | `world_and_evidence_graph` | `primary` | 基于冻结 Key 生成 `victims`、`acts`、`actGates`、`scenes`（含 `interactableObjects`）、`facts`、`clues`、`contradictions`、`truth`（含 `culpritKind`）与 `accusationQuestions`（含 `answerSpec`） |
| 2 | `agents_and_runtime_rules` | `primary` | 分批生成 `general` 与各 NPC 的 `personality`、`emotionalArc`、`styleAnchors`、`publicBackground`、`coverStory`、`deflectionDirectives`、`guardrailSecrets`、`pressureProfile`（0–10）、`revealRules` 与 `relationships` |
| 3 | `chapters_and_editorial_pass` | `primary` | 基于 `story-keep` + `bridge-rewrite` 逐章改写发行级中文正文、反剧透扫描、生成 UTF-16 NFC `paragraphs[]` 并绑定显式 `unlockActKey` |
| 4 | `assemble_and_fairness_gate` | 确定性代码（+ 可选 `ImageGenerationPort`） | 确定性组装 `CasePackageV2`、执行 `lintCasePackageV2`、写入 `studio_drafts` + `studio_draft_revisions (Rev #1)` 与 `adaptationNotes`；若配置了独立 `ai.image_api_key`（绝不回退文本 Key），可选生成案件封面并存入 `blobs` 关联至草稿（失败或无 Key 静默跳过，不阻断主流程） |

## 3. Studio 草稿、修订栈与 ZIP/派生统一收敛

以下 3 条来源全部收敛到同一套 PostgreSQL 持久化模型（`studio_drafts` + `studio_draft_revisions`）：

1. 原著 5 阶段改编（`origin: "generated_from_source"`）
2. ZIP 导入（`POST /api/v1/studio/drafts/import`，支持 v2 与历史 v1 包归一化，`origin: "uploaded_package"`；只读预检走 `POST /api/v1/studio/packages/validate`）
3. 从已有发布案件派生（`POST /api/v1/studio/drafts`，`origin: "forked_version"`）

### 草稿状态与数据库硬不变量

- `status`：`"draft" | "validating" | "ready" | "published" | "archived"`。
- `studio_drafts` 内置生成列 `fatal_issue_count` 与 `is_publishable`（仅当 `fatal_issue_count === 0` 时为 `true`）。
- 每次手动编辑（`PATCH /api/v1/studio/drafts/:draftId`）或采纳 Copilot 提案均需携带 `If-Match: "rev-<N>"` 与 `Idempotency-Key`：
  - 使用受限 RFC 6902（仅 `add` / `replace` / `remove`，禁止篡改根对象、`manifest.schemaVersion`、`manifest.slug`）；
  - 实时重跑 `lintCasePackageV2` 刷新 `validationReport`；
  - 原子递增 `revision_no` 并在 `studio_draft_revisions` 记录正向 `patchOps` 与逆向 `reverseOps`，支持通过 `POST /api/v1/studio/drafts/:draftId/revisions/:revisionId/restore` 一键回滚。

## 4. Copilot Patch 提案与并排 Diff 闭环

1. **生成提案**：`POST /api/v1/studio/drafts/:draftId/copilot/proposals`
   - 请求：`{ targetNodePath, quote?, instruction }` + `If-Match: "rev-<N>"`。
   - 服务端仅切片目标节点及必要只读 Key 表请求模型生成受限 RFC 6902 `operations` 与 `rationale`，随后在内存中干跑 `applyJsonPatchWithReverse` 与 `lintCasePackageV2`，返回 `CopilotProposalDto`：
     - `proposalId`、`baseRevisionNo`、`targetNodePath`、`rationale`、`operations`
     - `beforeSnippet` / `afterSnippet`（供前端渲染并排 Before/After Diff）
     - `predictedValidation`、`resolvedIssueCodes`、`introducedIssueCodes`（公平性校验变化预览）
2. **审阅采纳**：`POST /api/v1/studio/drafts/:draftId/copilot/proposals/:proposalId/apply`
   - 校验 `If-Match: "rev-<N>"` 防止覆盖并发修改；原子应用 Patch、写入 `studio_draft_revisions (source: "copilot_patch")` 并返回最新 `StudioDraftDetail`。

## 5. ValidationReport 契约

与 [`packages/contracts/src/validation.ts`](../../../packages/contracts/src/validation.ts) 1:1 对齐：

```ts
type ValidationReport = {
  ok: boolean; // === (fatalCount === 0)
  fatalCount: number;
  warningCount: number;
  issues: Array<{
    code: string; // e.g. F-REACH-ACT, F-NO-DEADLOCK-CYCLE, F-CULPRIT-SPOILER, W-COVER-OVERLAP
    severity: "fatal" | "warning" | "info";
    path: string; // JSON Pointer, e.g. "/chapters/2/unlockActKey"
    message: string;
    entityKey?: string;
    suggestion?: string;
  }>;
  reachability?: {
    reachableActKeys: string[];
    unreachableActKeys: string[];
    reachableChapterKeys: string[];
    unreachableChapterKeys: string[];
    reachableClueKeys: string[];
    reachableFactKeys: string[];
    reachableContradictionKeys: string[];
    missingDecisiveEvidenceKeys: string[];
    deadlockCycles: string[][];
  };
};
```

## 6. 发布门禁与失败策略

- **发布接口**：`POST /api/v1/studio/drafts/:draftId/publish`（`{ visibility, releaseNotes, confirmRightsCleared }` + `If-Match` + `Idempotency-Key`）。
- 强制条件：
  1. `confirmRightsCleared === true`；
  2. 在发布事务内重跑 `lintCasePackageV2` 且满足 DB `is_publishable === true`（存在任意 `fatal` 立即返回 **HTTP `422 PUBLISH_BLOCKED_BY_VALIDATION`** 及完整 `issues`）。
- 发布成功后在单次 PG 事务内创建不可变 `case_versions`（`version_no + 1`）与全部规范子表，并原子切换 `cases.published_version_id`，不破坏老版本玩家存档。
- **失败处理**：
  - 原稿损坏或格式不支持：受理前以 `415`/`422` 拒绝；
  - 文本 AI 缺 Key 或上游故障：标记步骤失败（`503 TEXT_AI_UNAVAILABLE` / `job.failed`），保留已有检查点供 `retry` 续跑；
  - 图像 AI 缺 `ai.image_api_key`：自动跳过封面生成，`POST /cover/generate` 明确返回 `503 IMAGE_AI_UNAVAILABLE`；
  - 仅含 `warning`（如 `W-COVER-OVERLAP` 或 `rightsStatus: "needs_review"`）：允许创建草稿并在工作台醒目展示警告。
