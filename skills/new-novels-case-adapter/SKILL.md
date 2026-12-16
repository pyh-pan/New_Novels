---
name: new-novels-case-adapter
description: "当用户上传、粘贴或指向一篇推理 / 悬疑故事，并希望将其改写为可玩的 New Novels v2 案件包（case-package/v2）时使用。"
---

# New Novels 案件改写 Skill（v2）

## 目的

将推理故事源文件转化为符合 `case-package/v2` 契约的完整可玩案件包。产出的案件包必须通过 `casePackageV2Schema` 与 `lintCasePackageV2`（0 fatal）校验，并能在 New Novels v2 的 AI Runtime v3 下作为公平推理互动体验完整通关。

默认交付目标是 `publication-grade`，`not a demo`。有效改写应像可以展示给真实推理读者的成熟中文侦探中篇样章：可读小说正文在前，确定性调查与审问结构在后，底层由零剧透构造期隔离数据支撑。

当用户上传、粘贴或指向一篇推理故事，并要求解析、改写、结构化、导入或使其可在 New Novels 中运行时，使用本 skill。

## 首先阅读

生成或编辑案件前，先检查当前仓库中的权威代码与文档：

- [`readme.md`](../../readme.md) 和 [`docs/case-package.md`](../../docs/case-package.md)，了解产品与案件包总览。
- [`packages/contracts/src/case-v2.ts`](../../packages/contracts/src/case-v2.ts)，了解 `casePackageV2Schema` 实时契约。
- [`packages/contracts/src/validation.ts`](../../packages/contracts/src/validation.ts)，了解 `ValidationReport` 与受限 RFC 6902 Patch 契约。
- [`packages/domain/src/fairness-linter.ts`](../../packages/domain/src/fairness-linter.ts)，了解全部静态公平性与前向可达性门禁规则。
- [`packages/domain/src/context-slicer.ts`](../../packages/domain/src/context-slicer.ts) 与 [`packages/domain/src/guardrail.ts`](../../packages/domain/src/guardrail.ts)，了解构造期信息隔离与 4 层护栏机制。

不要把任何既有案件（`seed/cases/*.v2.json` 或 `cases/`）当作内容模板或 prompt anchor。既有案件只能在用户明确要求审阅、调试或迁移时读取；通用改写必须以 schema、reference、linter 和测试为准。

- 字段契约详解：[references/case-package-v2.md](./references/case-package-v2.md)（历史 v1 归档参考见 [references/case-package-v1.md](./references/case-package-v1.md)）
- 改写步骤与质量方法论：[references/novel-to-case-workflow.md](./references/novel-to-case-workflow.md)
- Studio v2 5 阶段异步执行与 Copilot 契约：[references/studio-runner-contract.md](./references/studio-runner-contract.md)

## 输出契约

Studio v2 的 5 阶段异步改编 DAG 会将本 skill 作为版本化契约注入后台 Worker。默认选项：

- `targetLanguage: "zh-CN"`
- `adaptationGranularity: "publication-grade"`
- `investigationScope: "full-playable-investigation"`

标准交付产物：

1. **规范 `CasePackageV2` JSON**（`schemaVersion: "case-package/v2"`，独立文件建议命名为 `<slug>.v2.json`），包含全部 14 个顶层字段：`manifest`、`globalContext`、`victims`、`acts`、`chapters`、`agents`、`facts`、`clues`、`contradictions`、`scenes`、`relationships`、`actGates`、`accusationQuestions`、`truth`。
2. **`validationReport`**：由 `lintCasePackageV2` 生成的结构化报告（`ok`、`fatalCount`、`warningCount`、`issues`、`reachability`）。
3. **`adaptationNotes`**：面向创作者的改写说明（原著画像、5 标签分段摘要、阅读改写策略、调查转化映射、隔离边界设计、人工审校清单）。

在 Studio v2 中，上述三项直接持久化于 PostgreSQL 16 的 `studio_drafts` / `studio_draft_revisions` 表，支持内联 RFC 6902 编辑、Copilot Before/After Diff 提案与 1 键回滚；发布后生成不可变 `case_versions`（v1、v2…）并立刻上架书架。

## 核心改写规则（v2）

### 1. 公平推理与文学质感并重

- 保持固定真相。不得让模型自由发挥发明真凶、手法、动机、时间线或证物。
- 保持公平推理：每道最终指认题与每项 `truth.decisiveEvidenceKeys` 均必须在指认前拥有可达的发现路径。
- 改写前先执行 **5 标签源文本分段**：`story-keep`、`investigation-hide`、`deduction-hide`、`solution-lock`、`bridge-rewrite`。
- 章节正文由 `story-keep` + 必要 `bridge-rewrite` 组成，严禁把小说压成几段梗概；严禁把 `solution-lock` 或 `truth` 原文放入开篇章节（`F-CHAPTER-SPOILER`）。
- 章节组装后必须经过 **发行级编辑轮（editorial pass）** 与 **读者-玩家双重验收（reader-player validation）**。

### 2. 构造期信息隔离（严禁粉红大象污染）

- NPC 秘密与表演必须物理拆分为两套字段：
  - `coverStory` & `deflectionDirectives`：安全注入 LLM 对话 Prompt 的对外说辞与回避指引；**不得重复 `guardrailSecrets` 短语（避免 `W-COVER-OVERLAP`），更不得包含 `truth.method`/`truth.motive` 句段（`F-CULPRIT-SPOILER`）**。
  - `guardrailSecrets`：**永不进入 LLM Prompt**，仅进入服务端确定性护栏黑名单，用于拦截提前泄密与真凶供述。
- `revealRules` **严禁指向 `visibility: "truth"` 或 `visibility: "private"` 的事实**（`F-CULPRIT-SPOILER`）；所有允许玩家在调查中揭开的事实必须标为 `visibility: "unlocked"`。
- `contradictions[].factKeys` 必须全部引用 `public` 或 `unlocked` 事实（`F-REACH-EVIDENCE`）。

### 3. 真凶类型与 NPC 解耦（`culpritKind`）

- `truth.culpritKind` 必须显式标明 `"npc" | "non_npc_entity" | "conspiracy" | "accident"`。
- 当真凶不是人类可审问角色（如动物、机关、自然意外）时，必须设置 `culpritKind: "non_npc_entity"` 且 `culpritAgentKey: null`，填写真实描述性的 `culpritEntityName`，**绝不为非人真凶创建可对话 NPC**。
- 当 `culpritKind === "npc"` 时，`culpritAgentKey` 必须存在于 `agents`。

### 4. 显式幕章解锁与 UTF-16 NFC 段落

- 章节必须通过 `availableFromStart` 与显式 `unlockActKey`（或 `actGates[].unlockChapterKey`）声明解锁条件，不再依赖 `acts`/`chapters` 数组下标对齐；4 幕 3 章等非 1:1 结构必须确保每章都可达（`F-REACH-CHAPTER`）。
- 每章必须预生成规范化 `paragraphs: [{ index, text, charCount }]`，其中 `index` 从 `0` 连续递增，`charCount === text.normalize("NFC").length`，确保跨平台划词批注（Web/iOS/Android `AnchorRef`）零偏移。

### 5. 确定性调查路径（零僵尸字段）

- 不再生成已废弃的 `propagationRules` 或 `storyEvents`：
  - 查账单、查登记、检视物证等即时资料核查，全部转化为结构化 `scenes[].interactableObjects`（含 `id`、`name`、`inspectPrompt`、`inspectResult`、`unlocksFactKeys`、`unlocksClueKeys`）与 `clues[].unlockRule`（`story | agent-response | scene-inspect | system`）。
  - 玩家出示矛盾或追问敏感点引发的心理防线变化，通过 0–10 刻度的 `pressureProfile`（`baseline`、`thresholds`、`increaseRules`）与 `emotionalArc`（`calm`/`guarded`/`cornered`）驱动。
  - 幕推进条件由 `actGates` 统一表达，阶段叙事节拍写入 `acts[].entryBeats`。
- 所有 `key` 统一使用稳定、小写连字符 slug（`/^[a-z0-9][a-z0-9-_]*$/`），必须包含恰好一个 `key: "general"`、`type: "general"` 的通用调查助手。
- `accusationQuestions[].answerSpec` 必须包含足够宽容但长度 `>= 2` 字符的 `acceptedAnswers`（禁止单字词触发 `F-SHORT-ANSWER`）、`requiredConcepts`（AND-of-OR 概念组）、`rubric` 与可达的 `supportingClueKeys`/`supportingFactKeys`。

## 5 阶段改写工作流（与 Studio v2 DAG 对齐）

1. **Stage 1 `ingest_and_spine`**：摄取原著、判断 `rightsStatus`、执行 5 标签分段、提取公平推理主干与假解答，并**冻结规范 Key 注册表**（锁定全部 `acts`/`chapters`/`agents`/`scenes`/`facts`/`clues` 的 `key`，从源头消除跨实体断链）。
2. **Stage 2 `world_and_evidence_graph`**：基于冻结 Key 构建 `victims`、`acts`、`actGates`、`scenes`（含 `interactableObjects`）、`facts`、`clues`、`contradictions`、`truth`（含 `culpritKind`）与 `accusationQuestions`（含 `answerSpec`）。
3. **Stage 3 `agents_and_runtime_rules`**：构建 `general` 与各 NPC 的 `personality`、`emotionalArc`、`styleAnchors`、`publicBackground`、`coverStory`、`deflectionDirectives`、`guardrailSecrets`、`pressureProfile`、`revealRules` 与 `relationships`。
4. **Stage 4 `chapters_and_editorial_pass`**：基于 `story-keep` + `bridge-rewrite` 逐章完成发行级中文改写，执行文学编辑轮与反剧透扫描，生成 UTF-16 NFC `paragraphs[]` 并绑定显式 `unlockActKey`。
5. **Stage 5 `assemble_and_fairness_gate`**：确定性组装 `CasePackageV2`，运行 Fairness Linter（结构、外键、Tarjan SCC 无环、前向不动点可达性、防剧透、短答案守卫）与 `check_case_package_refs.mjs`，修复全部 `fatal` 项后再交付。

## 质量门槛（交付前全部满足）

- 通过 `casePackageV2Schema` 且 `lintCasePackageV2` 返回 `ok: true`、`fatalCount: 0`。
- 运行独立校验脚本全部通过：
  ```bash
  node skills/new-novels-case-adapter/scripts/check_case_package_refs.mjs <case>.v2.json
  ```
- 所有幕、章节、`truth.decisiveEvidenceKeys` 与指认支撑证据从 `entryActKey` 出发 100% 可达，且无循环依赖死锁（`F-NO-DEADLOCK-CYCLE`）。
- 恰好一个 `key: "general"` 的通用助手；每个 NPC 均有源自原著的 `coverStory`、`deflectionDirectives`、`guardrailSecrets`、`pressureProfile`、`emotionalArc` 与 `styleAnchors`。
- 章节正文像发行级侦探小说样章，不含 UI 说明与剧透，通过编辑轮与读者-玩家双重验收。

## 常见失败模式

- 把 `truth` 或 `private` 事实直接写进 `revealRules`、`contradictions` 或 `coverStory`（直接触发 `F-CULPRIT-SPOILER` / `F-REACH-EVIDENCE`）。
- 为非人类真凶（如动物）建立可审问 NPC，导致开局剧透。
- 把 `pressureProfile` 写成 0–100 刻度或设了不可达的 `requiresPressureAtLeast` 阈值，导致关键事实无法揭示、后续幕卡死（`F-REACH-ACT`）。
- 遗漏章节 `unlockActKey` 或 `paragraphs[].charCount` 未按 Unicode NFC 计算。
- 在 `acceptedAnswers` 中放入单字（如 `"钱"`、`"蛇"`），触发 `F-SHORT-ANSWER` 误判。
- 把完整原著压缩成几段剧情梗概，丢失阅读沉浸感。
