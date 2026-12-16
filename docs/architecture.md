# 架构文档（New Novels v2）

New Novels v2 是一个以 **Headless API + 纯领域引擎 + PostgreSQL 16 单一事实源 + Ports & Adapters** 为核心的 TypeScript Monorepo 应用。系统把案件真相、揭示规则、幕推进门禁、输出护栏与破案判定全部收口在服务端确定性代码中；LLM 仅作为无状态、不可信的角色表演者与受限语义辅助器。

---

## 1. Monorepo 分层 DAG 与边界约束

仓库由 pnpm workspace 组织，模块间严格遵循单向无环依赖（由 `eslint.config.mjs` 的 `eslint-plugin-boundaries` 与 `pnpm verify:arch` 的 Archify 0 环门禁共同强制执行）：

```mermaid
flowchart TD
    contracts["packages/contracts (Zod + OpenAPI 3.1)"]
    ports["packages/ports (7 Ports + AppError)"]
    domain["packages/domain (Zero-IO 推理内核)"]
    sdk["packages/sdk (REST + SSE Client)"]
    coworkAdapters["packages/adapters-cowork"]
    cloudAdapters["packages/adapters-cloud"]
    apiCore["apps/api-core (Hono 4 + PG 16 + Worker)"]
    web["apps/web (Vite 6 + React 19 SPA)"]
    targetCowork["apps/targets/cowork (Stage 1)"]
    targetCloud["apps/targets/cloud (Stage 2/3)"]

    ports --> contracts
    domain --> contracts
    sdk --> contracts
    coworkAdapters --> ports
    coworkAdapters --> contracts
    cloudAdapters --> ports
    cloudAdapters --> contracts
    apiCore --> domain
    apiCore --> ports
    apiCore --> contracts
    web --> sdk
    web --> contracts
    targetCowork --> apiCore
    targetCowork --> coworkAdapters
    targetCloud --> apiCore
    targetCloud --> cloudAdapters
```

边界铁律：

- `packages/domain` **零 I/O**（禁止引入 `fs`、`http`、`pg`、`DOM`），仅依赖 `@new-novels/contracts`，确保推理引擎、护栏与 Fairness Linter 100% 确定性且可独立单测。
- `apps/web` 仅依赖 `@new-novels/contracts` 与 `@new-novels/sdk`，物理隔离后端、数据库与领域实现。
- `apps/api-core` 仅依赖 `@new-novels/ports` 抽象接口，绝不直接 import 任何 CoWork 或 Cloud 适配器。
- `apps/targets/cowork` 与 `apps/targets/cloud` 物理隔离各自适配器，防止 JWT / S3 等公网依赖进入 Stage 1 CoWork 交付包。

---

## 2. 7 大 Ports 与 CoWork / Cloud 双目标物理隔离

`@new-novels/ports` 定义统一 `RuntimePorts` 集合，使 Stage 1（CoWork）→ Stage 2（公网 Web）→ Stage 3（iOS/Android）演进时核心业务与 `/api/v1/*` 零重写：

| Port 接口 | 职责边界 | Stage 1 CoWork 适配器（`@new-novels/adapters-cowork`） | Stage 2/3 Cloud 适配器（`@new-novels/adapters-cloud`） |
|---|---|---|---|
| `ConfigPort` | 端口、上传限额、CSP、DB 与 AI 密钥 | `CoworkConfigAdapter`：仅读 `db.properties` 精确 6 键与 `ai.properties` 的 `ai.api_key` / 独立 `ai.image_api_key`（不读已废弃的 `ai.base_url`） | `EnvConfigAdapter`：读取 `APP_*` 环境变量（`APP_DATABASE_URL` / `APP_LLM_*` / `APP_IMAGE_*` / `APP_JWT_SECRET` / `APP_OBJECT_STORE_*`）与严格 `frame-ancestors 'none'` CSP |
| `AuthPort` | 将请求头解析为内部 `AuthenticatedPrincipal`（DB UUID） | `CoworkSsoAuthAdapter`：读取 `Decrypted-Userinfo` → `Buffer.from(raw, 'latin1').toString('utf8')` → PG 幂等 upsert，缺头必返 `401`（零 JWT/匿名旁路） | `WebCryptoJwtAuthAdapter`：基于内置 `node:crypto` HS256 JWT + `refresh_sessions` 家族重放吊销（`web_cookie` / `bearer_jwt`） |
| `LLMProviderPort` | 双层级文本补全与流式输出（`primary` / `fast`） | `CoworkMaasLLMAdapter`：OpenAI Chat Completions 协议，`primary = gpt-6.1-sol`（`maas.devops.rednote.life`）、`fast = glm-5.3-flash`（`maas.devops.xiaohongshu.com`），校验 HTTP 错误与伪 200 `{ Code, Error }` | `MultiProviderOpenAIAdapter`：支持自定义多供应商 OpenAI 兼容端点与模型映射 |
| `ImageGenerationPort` | 案件封面与场景插图生成 | `CoworkGeminiImageAdapter`：`gemini-3.1-flash-image`（`x-goog-api-key: ai.image_api_key`），绝不回退文本 Key | `PublicImageAdapter`：公网图像生成 API 适配器 |
| `BlobStoragePort` | 原著上传、案件包 ZIP、封面与插图存储 | `PgLoBlobStorage`：纯原生 PG Large Object SQL（64KB 分块 `lo_open`/`lowrite`/`loread`）+ `lo_manage` 清理触发器 | `S3HttpBlobAdapter`：内置 SigV4 over `fetch` 兼容 S3 / Cloudflare R2 |
| `JobQueuePort` | Studio 异步改编与长任务调度 | `PgSkipLockedJobQueue`：`FOR UPDATE SKIP LOCKED` + `pg_notify('studio_job_events')` + 租约续期 | `CloudPgJobQueue`（同构 PG 队列，按需可替换为外部 MQ） |
| `ObservabilityPort` | 结构化脱敏日志与事件上报 | `ConsoleObservabilityAdapter` | `CloudConsoleObservability` |

### CoWork v2.3.10 打包与合规要点

`apps/targets/cowork/` 通过 `pnpm build:cowork`（`prepack.sh`）产出独立可交付目录，并由 `pnpm verify:cowork` 运行官方 `cowork.py precheck` 与全部 13 项 verifier：

- **前端同源构建**：`apps/web/vite.config.ts` 不配置 `base` 或 `publicPath`，`BrowserRouter` 在运行时从 `<base href>` 计算 basename；CSS 严禁 `url(/...)` 绝对路径；`localStorage` 仅用 `ui.prefs.*` 存储界面偏好。
- **后端单文件打包**：`esbuild` 将后端入口（`server.ts`、`init_db.ts`、`seed_db.ts`）打包为 CJS（`backend/dist/*.cjs`），`backend/package.json` 仅保留纯运行时依赖并与 `package-lock.json` 严格同步，零 `@aws-sdk/*` / `jsonwebtoken` / `ioredis` / 迁移 CLI 依赖。
- **生命周期脚本**：`install.sh` 执行 `npm ci --omit=dev` + `node dist/init_db.cjs` + `node dist/seed_db.cjs`；`start.sh` 读取 `APP_PORT` 启动 `node dist/server.cjs`；`health.sh` 探活 `GET http://127.0.0.1:${APP_PORT:-3000}/health`。

---

## 3. PostgreSQL 16 单一事实源（27 张表）

`apps/api-core/src/db/init-db.ts` 实现滚动升级安全的数据库初始化：使用独立 `pg.Client`（受限超时）获取会话级咨询锁 `pg_try_advisory_lock(724101, 1)`，每步 DDL 前先查 `pg_catalog` 元数据，全部索引使用独立 autocommit 的 `CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS`（零 `DO $$`、零长事务锁表），同时启用 `lo` 扩展并挂载 `trg_blobs_lo_cleanup` 触发器防止孤儿 Large Object。

全部 **27 张表**按 5 大业务领域划分：

| 领域 | 表数 | 表清单 | 核心设计 |
|---|---:|---|---|
| **1. Identity & Access** | 3 | `users`、`user_identities`、`refresh_sessions` | `cowork_sso` 幂等 auto-provision 到内部 UUID；`refresh_sessions` 在 Stage 1 零行休眠，Stage 2/3 零改表启用 JWT 刷新轮换 |
| **2. Immutable Versioned Content** | 11 | `cases`、`case_versions`、`case_acts`、`case_chapters`、`case_agents`、`case_facts`、`case_clues`、`case_contradictions`、`case_act_gates`、`case_accusation_questions`、`case_truths` | 发布后的 `case_versions` 及子表只读不可变（按 `content_hash` 去重 + 64 项进程内 LRU 缓存）；公开读路径 SQL 物理不触碰 `case_truths`、`answer_spec_jsonb` 与 `private`/`truth` 事实 |
| **3. Server-Authoritative Gameplay** | 7 | `game_saves`、`agent_sessions`、`investigation_turns`、`save_discoveries`、`player_notes`、`text_highlights`、`accusation_attempts` | 存档强绑定 `case_version_id`；`state_version` / `version` 乐观锁；`investigation_turns` 具有单调递增 `seq_no` 与单存档唯一 `in_progress` 约束（含 90s 僵尸回收）；`player_notes` / `text_highlights` 软删除墓碑支持跨端增量同步 |
| **4. Studio Authoring & Async DAG** | 4 | `studio_drafts`、`studio_draft_revisions`、`studio_jobs`、`studio_job_steps` | `studio_drafts` 内置生成列 `fatal_issue_count` 与 `is_publishable` 从 DB 层硬拦截带病发布；修订表保存正/逆向 RFC 6902 Patch；`studio_jobs` 配合 `FOR UPDATE SKIP LOCKED` 实现断点续跑 |
| **5. Blob Storage & Audit** | 2 | `blobs`、`audit_events` | `blobs` 同时兼容 `pg_lo`（`lo_oid`）与 `s3`（`storage_key`），`lo_manage` 触发器保障删除零泄漏；`audit_events` 记录关键操作审计 |

种子灌库（`apps/api-core/src/db/seed-db.ts`）扫描 `seed/cases/*.v2.json`，按规范化 SHA-256 `content_hash` 幂等写入 `cases` 与 `case_versions`，重复执行零副作用。

---

## 4. 无头 `/api/v1/*` 与 SSE 契约

所有业务响应均遵循统一信封（单资源 `{ data, meta: { requestId, serverTime } }`；错误 `{ error: { code, message, retryable, details?, requestId } }`），响应体绝不返回 `/` 开头的站内 URL（统一传 ID 或无前导斜杠路径键），且严禁透传底层 PG/AI 异常细节。OpenAPI 3.1 规范由 `pnpm contracts:generate` 生成至 `packages/contracts/openapi/v1.json`，并由 `pnpm verify:contracts` 守卫零漂移。

### 核心端点清单

| 分组 | 端点 | 关键契约说明 |
|---|---|---|
| **探活与会话** | `GET /health`、`GET /api/v1/healthz`、`GET /api/v1/session/me` | `/health` 免鉴权顶层探活；`/session/me` 返回用户身份、`authMode` 与 `capabilities`（`textAiEnabled` / `imageAiEnabled` / 上传限额） |
| **二进制资源** | `POST /api/v1/blobs`、`GET /api/v1/blobs/:blobId` | 统一经 `BlobStoragePort` 读写封面、插图、原稿与案件包 ZIP |
| **案件与章节** | `GET /api/v1/cases`、`GET /api/v1/cases/:caseId`、`GET /api/v1/case-versions/:versionId/bundle`、`GET /api/v1/case-versions/:versionId/chapters/:chapterKey` | `bundle` 带强 `ETag`（支持 `304` 与 `immutable` 缓存）且物理剔除真相与未解锁章；`chapters/:key` 强制校验解锁状态（否则 `403 CHAPTER_LOCKED`） |
| **存档与勘查** | `GET/POST /api/v1/saves`、`GET/PATCH/DELETE /api/v1/saves/:saveId`、`POST /api/v1/saves/:saveId/scenes/:sceneKey/inspect` | `POST /saves` 支持 `resume_or_create` / `new_replay`；`PATCH` 受 `If-Match: "v<stateVersion>"` 乐观锁保护（冲突 `412 VERSION_CONFLICT`）；`inspect` 确定性返回物件结果、新增线索/事实/矛盾及幕解锁 |
| **流式调查** | `GET /api/v1/saves/:saveId/turns`、`POST /api/v1/saves/:saveId/turns` | `GET` 支持 `?afterSeq=&agentKey=` 断线恢复；`POST` 必带 `Idempotency-Key`，支持 `Accept: text/event-stream` 与 `Accept: application/json` |
| **笔记与高亮** | `GET/POST /api/v1/saves/:saveId/notes`、`PATCH/DELETE /api/v1/saves/:saveId/notes/:noteId`、`GET /api/v1/saves/:saveId/highlights` | `POST /notes` 原子写入笔记及跨端 `AnchorRef`（0-based 半开 `[charStart, charEnd)` UTF-16 NFC 偏移 + `quoteSha256`，越界返 `422 ANCHOR_OUT_OF_BOUNDS`） |
| **指认与复盘** | `GET /api/v1/saves/:saveId/accusation`、`POST /api/v1/saves/:saveId/accusations`、`GET /api/v1/saves/:saveId/recap` | 指认返回 `wrong \| partial \| next \| solved`；`/recap` 未破案时返 `403 CASE_NOT_SOLVED_YET` |
| **Studio v2** | `GET/POST /api/v1/studio/drafts`、`GET/PATCH /api/v1/studio/drafts/:draftId`、`GET /revisions`、`POST /revisions/:id/restore`、`POST /packages/validate`、`POST /drafts/import`、`POST /adaptations`、`GET /jobs/:id`、`GET /jobs/:id/events`、`POST /jobs/:id/retry`、`POST /drafts/:id/copilot/proposals`、`POST .../apply`、`POST /drafts/:id/cover/generate`、`POST /drafts/:id/publish` | 写操作均带 `Idempotency-Key` 与 `If-Match: "rev-<N>"`；`/publish` 强制校验 `confirmRightsCleared` 与 `is_publishable`（有致命问题返 `422 PUBLISH_BLOCKED_BY_VALIDATION`） |

### SSE 事件协议

1. **调查回合流（`POST /api/v1/saves/:saveId/turns`）**：
   - `turn.started` → `message.delta`（句界护栏通过后推送）→（可选）`guard.repaired`（原子替换客户端草稿气泡）→ `state.patched`（新情绪、线索、事实、矛盾、场景交互与 `stateVersion`）→（可选）`act.unlocked`（新幕、新解锁章节、新登场人物与场景）→ `turn.completed`（或异常 `turn.error`）。
2. **Studio 任务流（`GET /api/v1/studio/jobs/:jobId/events`）**：
   - `job.snapshot` → `step.started` → `step.completed` → `job.completed` / `job.failed`（前端断连自动降级轮询 `GET /studio/jobs/:jobId`）。

---

## 5. AI Runtime v3：构造期隔离 + 两阶段短事务 + 护栏修复闭环

### 5.1 构造期信息隔离（Information Isolation by Construction）

`packages/domain/src/context-slicer.ts` 的 `buildAgentContextSlice()` 从数据结构层面确保**未进入上下文窗口的秘密在物理上不可能被模型泄露**：

- **物理黑名单（绝不注入 Prompt）**：全部 `visibility === "truth"` 与 `visibility === "private"` 事实、当前幕 `lockedFactKeys`、尚未解锁的 `unlocked` 事实、未触发的 `revealRules` 规则文本，以及 `agent.guardrailSecrets`。
- **秘密与表演解耦**：NPC 在 CaseV2 中拆分为安全可注入的 `coverStory` + `deflectionDirectives`（对外口径与安全回避指引），以及仅供服务端负面护栏使用的 `guardrailSecrets`（永不发给 LLM）。
- **白名单注入**：仅提供当前幕可见的 `public` 事实、玩家已发现事实、本回合经服务端预求值新解锁的 `newlyUnlockedFacts`（附带 `revealMode: direct | reluctant | evasive | partial`）、由真实 `pressureLevel` 驱动的 `emotionalArc[mood]`、经允许事实过滤的 `relationships`，以及最近有效历史对话（剔除失败记录）。
- **非剧透防卡关提示**：`computeNonSpoilerHints()` 对比当前幕出口 `actGate` 缺口，仅在需要时向 `general` 助手注入纯方向性、零剧透提示。

### 5.2 两阶段短事务与句界护栏修复闭环

单次调查回合严格禁止跨 AI 网络请求持有 PostgreSQL 事务或连接：

```mermaid
sequenceDiagram
    participant C as Client
    participant API as Hono API
    participant ENG as Domain Engine v3
    participant PG as PostgreSQL 16
    participant AI as LLMProviderPort

    C->>API: POST /saves/:id/turns (Idempotency-Key)
    API->>PG: 短 TX #1 (<10ms): 验幂等 / 占位 in_progress / 读权威状态
    PG-->>API: SaveAuthoritativeState (释放连接)
    API->>ENG: preEvaluateTurn (0ms 词法 + 按需 fast 意图分类)
    ENG-->>API: proposedDelta + AgentContextSlice + ForbiddenCorpus
    API-->>C: SSE turn.started
    API->>AI: primary stream (gpt-6.1-sol)
    loop 句界微缓冲 (<1ms checkSentenceChunk)
        AI-->>API: token chunk
        API->>ENG: 校验句界合规
        API-->>C: SSE message.delta (仅干净句)
    end
    API->>ENG: validateDialogueOutput (4 层全量校验)
    alt 护栏拦截
        API->>AI: 1-Shot 修复 (fast 模型, 仅传抽象违规码)
        alt 修复通过
            API-->>C: SSE guard.repaired
        else 修复仍失败
            API->>ENG: 丢弃 proposedDelta + getSafeFallbackReply
            API-->>C: SSE guard.repaired (fallback)
        end
    end
    API->>PG: 短 TX #2 (<15ms): 原子提交 turn/seq_no/discoveries/session/save
    API-->>C: SSE state.patched -> [act.unlocked] -> turn.completed
```

**4 层确定性护栏（`packages/domain/src/guardrail.ts`）**：

1. **全分层剧透检测**：基于 `buildForbiddenCorpus()` 覆盖 `truth`（含 `truth.method` / `truth.motive`）、`private`、未解锁 `unlocked`、`lockedFactKeys` 及真凶直白自认 / 通用助手定罪句式。
2. **秘密与元信息泄漏检测**：拦截 `guardrailSecrets` 与 Prompt 注入元词（`system prompt`、`revealRules`、`guardrailSecrets`、`系统提示`、`作为 AI` 等）。
3. **长度与格式边界**：强制长度在 `[8, 1800]` 字符内，拦截裸 JSON 与 Markdown 代码块输出。
4. **1-Shot 抽象违规码修复与零污染兜底**：`buildRepairPrompt()` 仅传递抽象违规码（如 `SPOILER_TRUTH_LEAK`、`META_LEAK`）和角色 `coverStory`，**绝不回灌泄露文本或秘密原文**；若复检仍未通过，回退至基于 `styleAnchors[0]` 的角色兜底回复，同时**彻底丢弃 `proposedDelta`**，确保不污染玩家状态。

### 5.3 两级混合最终指认与结案复盘

- **Tier 1（0ms 确定性快路径，`evaluateAccusationDeterministic`）**：NFC 归一化 + 同分句否定词窗口检查（拦截“不是佐伊”“排除了……”等否定表达，同时豁免“不是别人，而是……”转折句）+ `requiredConcepts`（AND-of-OR 概念组）+ 长度守卫的 `acceptedAnswers`。
- **Tier 2（按需语义判官）**：Tier 1 未确定命中且输入足够完整时，调用 `fast` 模型按 `rubric` + `explanation` 做受限语义判定（`correct | partial | wrong`）；AI 不可用时优雅退回 Tier 1。
- **结案复盘（`buildCaseRecap`）**：破案后基于 `truth.decisiveEvidenceKeys`、关键矛盾与 `save_discoveries` 确定性生成推理证据链与遗漏线索对比。

---

## 6. Studio v2：5 阶段可恢复改编 DAG、Fairness Gate 与 Copilot Patch

1. **5 阶段 PG 驱动异步 DAG**：上传原稿存入 `blobs` 后入队 `studio_jobs` 与 5 条 `studio_job_steps`，后台 Worker 通过 `FOR UPDATE SKIP LOCKED` 短事务认领并逐阶段落盘检查点，失败可从断点重试：
   - `ingest_and_spine`：原著画像、5 标签分段、公平主干与冻结规范 Key 注册表；
   - `world_and_evidence_graph`：幕、场景、事实、线索、矛盾、真相与指认题；
   - `agents_and_runtime_rules`：通用助手与 NPC 人设、`coverStory`/`guardrailSecrets`、压力模型与揭示规则；
   - `chapters_and_editorial_pass`：发行级中文章节改写与反剧透检查；
   - `assemble_and_fairness_gate`：确定性组装 `CasePackageV2`、运行 `lintCasePackageV2`、创建 `studio_drafts` 与 Rev #1（若独立 `ai.image_api_key` 可用则异步生图封面）。
2. **公平性与可达性静态门禁（`packages/domain/src/fairness-linter.ts`）**：执行 Schema、唯一键、全外键、**前向不动点可达性仿真**（`F-REACH-ACT`、`F-REACH-CHAPTER`、`F-REACH-EVIDENCE`、`F-ACCUSE-COVERAGE`）、**Tarjan SCC 死锁环检测**（`F-NO-DEADLOCK-CYCLE`）、开局剧透检测（`F-CULPRIT-SPOILER`、`F-CHAPTER-SPOILER`）、过短指认答案检测（`F-SHORT-ANSWER`）及托词重叠告警（`W-COVER-OVERLAP`）。任何 `fatal` 都在 API 层（HTTP `422`）与 DB 生成列（`is_publishable = false`）双重物理阻断发布。
3. **Real Copilot Patch 闭环**：`POST /copilot/proposals` 生成受限 RFC 6902 操作（`add`/`replace`/`remove`，白名单路径禁止篡改 `manifest.slug` / `schemaVersion`），在内存中干跑 `applyJsonPatchWithReverse` + `lintCasePackageV2` 计算 `resolvedIssueCodes` / `introducedIssueCodes` 与 Before/After 片段；创作者确认后 `POST /apply` 以 `If-Match` 乐观锁提交新修订，并持久化逆向 Patch 支持一键回滚。

---

## 7. 验证基线

```bash
pnpm test                # 领域引擎 + 5 案 Golden Playthrough + PG 16 集成 + API E2E + 前端测试
pnpm verify:typecheck    # 0 TypeScript 错误
pnpm verify:lint         # 0 ESLint / boundaries 违规
pnpm verify:contracts    # OpenAPI 3.1 零漂移
pnpm verify:arch         # Archify 0 依赖环
pnpm verify:cowork       # CoWork v2.3.10 precheck + 全部 13 项 verifier
```
