# New Novels

New Novels 是一个文字优先的互动公平推理应用，将推理小说转化为可阅读、可勘查、可审问、可复盘的结构化推理体验。

玩家在静谧的编辑型阅读界面中读故事，用自然语言询问 AI 扮演的 NPC，勘查现场物件，通过划词批注维护个人侦探笔记，并在掌握足够证据后进入最终指认与结案复盘。**AI 只负责受控的角色表演与受限语义辅助，绝不是事实源**：所有案件事实、揭示条件、压力模型、剧情幕门禁与破案判定均由服务端确定性规则引擎与 PostgreSQL 16 权威状态驱动。

## v2 架构概览

`New_Novels v2` 采用严格分层的 TypeScript Monorepo 架构，围绕 **Headless API + Ports & Adapters** 实现从内测到公网与原生移动端的平滑演进：

- **前端 SPA（`apps/web`）**：Vite 6 + React 19 + `BrowserRouter`（运行时读取 `<base href>`，无路径前缀 hack），通过 `@new-novels/sdk` 消费 `/api/v1/*` 与 SSE 流，浏览器 `localStorage` 仅保存 `ui.prefs.*` 界面偏好，零业务事实源。
- **无头核心 API（`apps/api-core`）**：Hono 4 + `@hono/zod-openapi`，提供标准化的 `/api/v1/*` REST 与 SSE 契约并自动生成 OpenAPI 3.1 规范（`packages/contracts/openapi/v1.json`）；顶层 `GET /health` 供平台探活，`GET /api/v1/healthz` 提供服务健康检查。
- **纯领域推理内核（`packages/domain`）**：零 I/O 纯 TypeScript 实现 AI Runtime v3 构造期信息隔离（`AgentContextSlice`）、确定性预求值、句界增量护栏 + 1-Shot 修复 + 安全兜底、两级混合最终指认、结案推理链复盘、RFC 6902 Patch、UTF-16 NFC 文本锚点与前向不动点公平性校验器（Fairness Linter）。
- **单一事实源数据库（PostgreSQL 16）**：27 张强关系与校验 JSONB 混合表，涵盖不可变版本化案件（`case_versions`）、服务端权威存档与增量游标（`game_saves` / `investigation_turns`）、跨端划词笔记（`player_notes` / `text_highlights`）、Large Object 二进制存储（`blobs` + `lo_manage` 清理触发器），以及基于 `FOR UPDATE SKIP LOCKED` 的 Studio 异步任务队列（`studio_jobs` / `studio_job_steps`）。
- **7 大 Ports 与双目标物理隔离**：核心服务仅依赖 `@new-novels/ports`（`ConfigPort`、`AuthPort`、`LLMProviderPort`、`ImageGenerationPort`、`BlobStoragePort`、`JobQueuePort`、`ObservabilityPort`）；CoWork 与 Cloud 适配器物理隔离于 `@new-novels/adapters-cowork` 与 `@new-novels/adapters-cloud`。

## 已实现的核心产品体验

- **故事书架（`/`）**：真实 SSO 身份展示、AI/排版封面展示、服务端多槽位存档进度提示与新建存档重开。
- **三栏沉浸推理工作台（`/cases/:caseId`）**：左栏调查台（SSE 逐句流式对话、`@` 角色提及补全、NPC 情绪状态）+ 中栏故事阅读区（按幕解锁章节、故事与对话双向 UTF-16 NFC 划词高亮批注）+ 右栏侦探笔记（标签筛选、`If-Match` 乐观锁编辑、删除确认）+ 轻量现场勘查抽屉；移动端（`<=960px`）自动收敛为底部三标签切换。
- **最终指认与结案复盘（`/cases/:caseId/accuse`）**：逐题自然语言问答，采用 Tier 1 确定性（否定词窗口 + 概念组）与 Tier 2 语义 Rubric 混合判定；破案后拉取 `/api/v1/saves/:saveId/recap` 展示真相卡片、已发现 vs 遗漏推理证据链与逐题解析。
- **创作者 Studio v2（`/studio`、`/studio/cases/:draftId`）**：
  - 上传 `.txt` / `.md` / `.pdf` 原著触发 PG 驱动的 **5 阶段可断点续跑改编 DAG**，通过 SSE 实时推送进度并支持失败节点重试。
  - 支持案件包 ZIP 只读校验预览、导入草稿，以及从已有发布案件派生新草稿。
  - 三栏审阅工作台支持内联 RFC 6902 手动编辑、真实 **Copilot Patch 提案 + 前后 Diff + 预测公平性变化** 审阅采纳、修订历史与一键回滚、能力门控的 AI 封面生成，以及 Fairness Linter 致命错误发布强阻断（HTTP `422`）。

## 内置案件（5 部 `case-package/v2`）

仓库内置 5 部规范化 `case-package/v2` 种子案件（位于 `seed/cases/*.v2.json`，可通过 `pnpm migrate:cases` 从 `cases/` 历史 v1 包迁移生成，并在初始化时幂等灌入 PostgreSQL 16 不可变 `case_versions` 表），全部通过 Schema 与 Fairness Linter 零致命错误校验及 5 案 Golden Playthrough 通关测试：

| Slug | 标题 | 原著与作者 | 版权标注（`rightsStatus`） | 真凶类型（`culpritKind`） |
|---|---|---|---|---|
| `hunters-lodge` | 猎人小屋疑案 | Agatha Christie《The Mystery of Hunter's Lodge》 | `needs_review` | `npc` |
| `speckled-band` | 斑点带子疑案 | Arthur Conan Doyle《The Adventure of the Speckled Band》 | `public_domain` | `npc` |
| `anne-rodway` | 断领巾的证词 | Wilkie Collins《Brother Owen's Story of Anne Rodway》 | `public_domain` | `npc` |
| `rue-morgue` | 莫格街双尸案 | Edgar Allan Poe《The Murders in the Rue Morgue》 | `public_domain` | `non_npc_entity` |
| `purloined-letter` | 明处的信 | Edgar Allan Poe《The Purloined Letter》 | `public_domain` | `npc` |

## 本地开发与校验命令

环境要求：Node.js `>= 20`、pnpm、PostgreSQL 16（开启 `lo` 扩展）。

安装依赖：

```bash
pnpm install
```

本地启动后端与前端开发服务：

```bash
pnpm dev:api
pnpm dev:web
```

常用构建与验证命令：

```bash
pnpm test                # 运行 Vitest 全量单元测试、PG 集成测试与前端测试
pnpm verify:typecheck    # TypeScript 全仓库类型检查（tsc --noEmit）
pnpm verify:lint         # ESLint 代码规范与模块边界（eslint-plugin-boundaries）检查
pnpm verify:contracts    # 校验 OpenAPI 3.1 规范与路由契约无漂移
pnpm verify:arch         # Archify 依赖图扫描（强制 0 循环依赖）
pnpm verify:cowork       # 预打包并执行 CoWork v2.3.10 precheck 与全部 13 项 verifier
pnpm build               # 全 workspace 构建
```

案件包迁移与独立校验：

```bash
pnpm migrate:cases       # 将 cases/ 下 5 份 v1 案件包迁移并校验输出到 seed/cases/*.v2.json
node skills/new-novels-case-adapter/scripts/check_case_package_refs.mjs seed/cases/*.v2.json
```

## CoWork v2.3.10 部署与三阶段路线图

### CoWork v2.3.10 部署

`apps/targets/cowork/` 为 CoWork 交付目标目录，遵循 `cowork-publish` v2.3.10 规范：

- 运行 `pnpm build:cowork`（执行 `apps/targets/cowork/prepack.sh`）构建 `apps/web`、复制 `seed/cases/*.v2.json`，并通过 `esbuild` 打包后端为纯 CJS 产物（`dist/server.cjs`、`dist/init_db.cjs`、`dist/seed_db.cjs`），仅保留必要运行时依赖，物理排除任何 JWT / S3 / Redis 依赖。
- 平台生命周期脚本：`install.sh` 负责 `npm ci --omit=dev` 与滚动升级安全的数据库初始化/幂等灌库（`init_db.cjs` + `seed_db.cjs`）；`start.sh` 使用 `APP_PORT` 启动后端同源服务；`health.sh` 探活 `GET http://127.0.0.1:${APP_PORT:-3000}/health`。
- 平台注入配置：`db.properties` 严格读取 6 键（`db.type`、`db.host`、`db.port`、`db.username`、`db.password`、`db.database`）；`ai.properties` 仅读取 `ai.api_key` 与独立的 `ai.image_api_key`（不读取已废弃的 `ai.base_url`，图像 Key 绝不回退文本 Key）；认证通过 `Decrypted-Userinfo`（`latin1 → utf8`）映射内部用户 UUID，缺头严格返回 `401`。

### 三阶段演进路线（后端零重写）

1. **Stage 1 — CoWork 内测（当前落地）**：使用 `apps/targets/cowork` + `@new-novels/adapters-cowork`（CoWork SSO、PG LO Blob、PG `SKIP LOCKED` 队列、CoWork MaaS `gpt-6.1-sol` / `glm-5.3-flash` / `gemini-3.1-flash-image`），支持 Beta 环境真机验收与版本回退。
2. **Stage 2 — 公网 Web**：切换至 `apps/targets/cloud` + `@new-novels/adapters-cloud`（内置 `node:crypto` HS256 JWT + `refresh_sessions` 家族吊销、S3/R2 SigV4 对象存储、多厂商 OpenAI 兼容网关、严格 `frame-ancestors 'none'` CSP），复用同一套 PG 16 Schema 与无头 API。
3. **Stage 3 — iOS / Android 原生应用**：基于 `packages/contracts/openapi/v1.json` 生成 Swift / Kotlin 强类型 SDK，直接消费 `/api/v1/*`、SSE + `afterSeq` 游标恢复、不可变 `case_versions` ETag 缓存与跨端 UTF-16 NFC 文本高亮锚点。

## 项目结构

- `packages/contracts/`：CaseV2、REST API、SSE、AnchorRef、ValidationReport 与 RFC 6902 Zod 契约及 OpenAPI 3.1 输出。
- `packages/ports/`：7 大基础设施 Port 接口与统一 `AppError`。
- `packages/domain/`：零 I/O 核心领域引擎（隔离切片、状态机、句界护栏、指认与复盘、Fairness Linter、JSON Patch、UTF-16 锚点）。
- `packages/sdk/`：前端与多端共享的强类型 REST + SSE 客户端 SDK。
- `packages/adapters-cowork/`：Stage 1 CoWork v2.3.10 适配器集合。
- `packages/adapters-cloud/`：Stage 2/3 公网云原生适配器集合。
- `apps/api-core/`：Hono 4 无头 API 路由、PG 16 27 表初始化/种子/仓库层、AI 调查服务与 Studio 5 阶段异步 Worker。
- `apps/web/`：Vite 6 + React 19 响应式 Web SPA。
- `apps/targets/cowork/` & `apps/targets/cloud/`：双部署目标装配入口（物理隔离打包依赖）。
- `seed/cases/`：5 部规范化 `case-package/v2` 内置种子案件。
- `skills/new-novels-case-adapter/`：推理小说改写为 `case-package/v2` 的本地 Skill 与校验脚本。
- `docs/`：系统架构文档与案件包格式规范。

## 核心文档

- [设计文档](./design.md)
- [架构文档](./docs/architecture.md)
- [Case Package v2 规范](./docs/case-package.md)
- [路线图](./roadmap.md)
- [开发规范](./agents.md)

## 许可证

尚未选择许可证。

《猎人小屋疑案》改写基于用户提供的源文本生成，已标注 `rightsStatus: "needs_review"`；其余 4 部内置案件基于 Project Gutenberg 标注为 `Public domain in the USA` 的公开版权文本改写。公开发布或分发任何案件前，请确认目标司法辖区的版权状态。
