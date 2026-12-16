# 小说转案件工作流（v2）

使用本工作流将源推理小说转化为符合 `case-package/v2` 的可玩案件，兼顾**发行级文学阅读质量**、**构造期零剧透安全**与**100% 确定性可达推理链**。本工作流与 Studio v2 的 5 阶段异步改编 DAG 一一对应。

## 禁止 Demo 摘要（Demo Summary Prohibition）

除非用户明确要求，不要生成 demo summary。默认交付标准为发行级（`publication-grade`）：故事层必须像成熟中文侦探中篇一样可读，调查层必须保留玩家主动探索与对质的完整空间。仅满足 schema 语法的案件包不算完成。

---

## Stage 1：`ingest_and_spine`（源文本初读、5 标签分段与冻结 Key）

### 1.1 原著初读与版权评估

建立私有工作简报：

- 原著标题、作者、语言、版权状态 `rightsStatus`（`public_domain | licensed | original | needs_review | restricted`）与 `rightsNote`。
- 时代 `era`、舞台 `setting`、核心地点、叙述声音与语气规则 `toneRules`。
- 受害者与嫌疑人名单；判定真凶类型 `culpritKind`（`npc | non_npc_entity | conspiracy | accident`）。
- 最终真相：真凶、动机、手法、决定性证据，以及诱人的假解答及其成因。

如果源文本受版权保护且用户未确认授权，不要生成可分发的大段改写文本，改为输出结构抽取与 `rightsStatus: "restricted"` / `"needs_review"` 提示。

### 1.2 源文本 5 标签分段轮（Source Segmentation Pass）

写章节或结构数据前，必须先把源文本切分为 5 类：

- `story-keep`：保留在阅读区。包括背景、氛围、人物质感、普通剧情推进与非线索对话。
- `investigation-hide`：从阅读区移除并转为玩法。包括现场勘查、物件观察、证人询问、外部核查与线索发现。
- `deduction-hide`：从阅读区移除并转为后期推理。包括比较证词、识别矛盾、推翻假解答、推演手法与动机。
- `solution-lock`：严禁进入普通阅读与对话 Prompt。仅放入 `truth`、`visibility: "truth"` 事实及最终指认 `explanation`。
- `bridge-rewrite`：仅在移除隐藏调查/推理段落会破坏叙事连贯性时新增的连接文本，绝不泄露被隐藏的线索。

产出私有分段映射表：

```text
source span | label | why | target v2 location | player discovery route
```

每个 `investigation-hide` 和 `deduction-hide` 条目都必须绑定明确的 `player discovery route`（`scenes[].interactableObjects`、`clues[].unlockRule`、`agents[].revealRules`、`contradictions` 或 `actGates`）。若某条信息找不到玩家发现路径，必须先补路径再继续。

### 1.3 冻结规范 Key 注册表（Frozen Canonical Key Registry）

在进入 Stage 2 前，先锁定全部实体的小写连字符 `key`（`/^[a-z0-9][a-z0-9-_]*$/`）：

- `manifest.slug`、`entryActKey`、`entryChapterKey`
- `acts[].key`、`chapters[].key`、`victims[].key`
- `agents[].key`（必须含 `"general"`；若 `culpritKind === "non_npc_entity"`，绝不为非人真凶建 agent）
- `scenes[].key` 与物件 `id`、`facts[].key`、`clues[].key`、`contradictions[].key`、`actGates[].key`、`accusationQuestions[].key`

后续阶段只引用冻结表中的 `key`，从源头杜绝断链（`F-BROKEN-REF`）。

---

## Stage 2：`world_and_evidence_graph`（幕、现场、事实、线索、矛盾、真相与指认）

### 2.1 设计剧本杀式多幕结构（`acts` & `actGates`）

多幕是玩家的**信息状态与调查阶段**，而不是普通章节分页：

- 常见结构：`act-opening`（现场与表层物证）→ `act-testimony`（证词与外部核查）→ `act-confrontation`（矛盾对质与逼问）→（可选）`act-final`。
- 每幕定义 `availableAgentKeys`（必须含 `"general"`）、`lockedFactKeys`（严格锁住后期事实）和 `entryBeats`（进入本幕时的世界状态节拍，取代旧版 `storyEvents`）。
- 每个非最终幕须配置至少一条 `actGate`：
  - 使用客观可验证条件：`requiredClueKeys`、`requiredFactKeys`、`requiredContradictionKeys`、`requiredNpcInteractions`、`requiredSceneInteractions`（`"sceneKey:objectId"` 或 `"sceneKey:objectName"`）。
  - 严禁在 `fromActKey → toActKey` 的门禁中要求只属于 `toActKey` 或后续幕才能解锁的证据，否则会造成死锁（`F-REACH-ACT` / `F-NO-DEADLOCK-CYCLE`）。
  - `unlockNarrative` 必须说明阶段变化而不剧透真相；需要同步解锁章节时设置 `unlockChapterKey` 与章节自身的 `unlockActKey`。

### 2.2 先建立事实账本（`facts`），再连结现场、线索与矛盾

先完整写清 `facts` 再写 `scenes` / `clues` / `contradictions` / `agents`，防止模型凭空编造细节：

- `public`：开局即可安全知晓的公开案情与现场表象（严禁含 `truth` 原文）。
- `unlocked`：玩家通过现场勘查或 NPC 问询逐步揭开的公平事实。
- `private`：角色私密背景或隐秘动机，**永不进入对话 Prompt**。
- `truth`：最终谜底事实，**永不进入对话 Prompt**，绝不可被 `revealRules` 或 `contradictions` 引用。

连接规则：

- **可勘查现场（`scenes[].interactableObjects`）**：将原文中的现场搜查、查阅登记簿、检查门窗/遗物等动作转化为结构化物件（`id`、`name`、`inspectPrompt`、`inspectResult`、`unlocksFactKeys`、`unlocksClueKeys`）。不模拟无意义的现实等待时间，玩家想到去查即可通过现场抽屉或对话获得客观结果。
- **线索（`clues`）**：每条线索设置清晰 `unlockRule`（`trigger: "story" | "agent-response" | "scene-inspect" | "system"`），只保留真正能改变怀疑方向、触发矛盾或支撑最终指认的强线索。
- **矛盾（`contradictions`）**：每条矛盾关联 `>= 2` 条 `public` / `unlocked` 事实；玩家集齐这些事实后，引擎自动解锁矛盾并允许用于对质增压。

### 2.3 真相与最终指认（`truth` & `accusationQuestions`）

- `truth`：正确设置 `culpritKind`（`npc | non_npc_entity | conspiracy | accident`）、`culpritAgentKey`（`non_npc_entity` 必须为 `null`）、`culpritEntityName`、`victimKey`、`motive`、`method` 与 100% 可达的 `decisiveEvidenceKeys`。
- `accusationQuestions`（建议 4–6 题，覆盖真凶、关键手法、决定性矛盾/证据、动机）：
  - `answerSpec.acceptedAnswers`：覆盖中文名、别名、原文名与简洁自然表达；**每项长度必须 `>= 2` 字符**（禁止单字词触发 `F-SHORT-ANSWER`）。
  - `answerSpec.requiredConcepts`：使用 AND-of-OR 概念组精确检验复合推理回答（如 `[["通风口", "气孔"], ["铃绳", "假拉铃"]]`）。
  - `answerSpec.rubric`：写清 Tier 2 语义判官的通过与部分正确标准。
  - `answerSpec.supportingClueKeys` / `supportingFactKeys`：全部引用真实且可达的证据键（`F-ACCUSE-COVERAGE`）。

---

## Stage 3：`agents_and_runtime_rules`（构造期隔离人设与动态审问规则）

### 3.1 通用调查助手（`key: "general"`）

`general` 是案卷整理与非剧透引导助手，不是全知侦探：

- 仅陈述已公开与玩家已发现的事实/线索；
- 帮助梳理矛盾并指引玩家去勘查未检现场或询问相关 NPC；
- 绝不在最终指认前宣布真凶或揭示 `truth` 事实。

### 3.2 差异化 NPC 设计（秘密与表演解耦）

为每个 NPC 分别编写安全表达层与服务端护栏层：

- **安全注入 Prompt 层**：
  - `personality`：`speechStyle`、`emotionalBaseline`、`stressResponse`、`evasiveHabits`。
  - `emotionalArc`：`calm`、`guarded`、`cornered` 三态语气指引。
  - `styleAnchors`：至少 1 条贴合角色口吻的短台词（第 1 条兼作兜底回复锚点）。
  - `publicBackground`：公开履历。
  - `coverStory`：角色坚持的对外版本/托词（绝不泄露真相，也不与 `guardrailSecrets` 短语重叠，避免 `W-COVER-OVERLAP`）。
  - `deflectionDirectives`：遇到敏感问题时的安全回避与话术转向指引。
  - `lieStrategy`：撒谎与粉饰策略。
- **服务端专属黑名单层（永不进 Prompt）**：
  - `guardrailSecrets`：角色绝对不能说出口的秘密、真实行踪与供述边界，仅送入服务端 `buildForbiddenCorpus()` 做 4 层护栏校验。
- **动态审问规则（服务端确定性执行）**：
  - `pressureProfile`：统一采用 **0–10 刻度**（`baseline`、`thresholds.guarded`、`thresholds.cornered`、`increaseRules[]`）。确保 `increaseRules` 累加后的最大可达压力足以满足所有必需 `revealRules` 的 `requiresPressureAtLeast` 阈值！
  - `revealRules`：只允许揭示 `visibility === "unlocked"`（或 `public`）的事实，合理搭配 `direct`、`reluctant`、`evasive`、`partial` 四种 `revealMode`，并验证其前置条件不会形成自我依赖或环路。
- **`relationships`**：记录 NPC 对他人的态度、`summary` 及允许被过滤引用的 `knownFactKeysAboutOther`。

---

## Stage 4：`chapters_and_editorial_pass`（发行级正文改写与反剧透润色）

### 4.1 章节正文编写

- 以 `story-keep` 为主体（在版权允许范围内尽量保留 60%–80% 的非调查文学细节、氛围与人物质感），仅在移除 `investigation-hide`/`deduction-hide` 后出现断裂处补入 `bridge-rewrite`。
- 故事栏保持纯粹小说化：无 UI 提示、无攻略清单、无侦探替玩家完成推理的桥段。
- 为每章显式声明 `availableFromStart` 与 `unlockActKey`；`entryChapterKey` 必须为 `availableFromStart: true`。
- 将 `bodyMarkdown` 按空行拆分为 Unicode NFC 规范化 `paragraphs: [{ index, text, charCount }]`，保证 `charCount === text.normalize("NFC").length`。

### 4.2 发行级文学编辑轮（Editorial Pass）

在数据组装前，把章节当作独立推理中篇审读一遍：

- 文本须像自然流畅的中文侦探小说，而非翻译提纲或梗概。
- 删除突兀跳转、“随后的调查发现……”等占位过渡句。
- 保留恰当的悬念与可疑缝隙，让读者自然产生去调查台发问、去现场勘查的冲动。
- 核对开篇章节正文绝不出现 `truth.method`、`truth.motive` 或 `truth` 事实原文（`F-CHAPTER-SPOILER`）。

---

## Stage 5：`assemble_and_fairness_gate`（组装、静态图检与双验收）

### 5.1 自动化校验

组装完整 `CasePackageV2` JSON 后执行校验：

```bash
node skills/new-novels-case-adapter/scripts/check_case_package_refs.mjs <case>.v2.json
```

若案件位于仓库内，同时运行领域测试（`pnpm exec vitest run packages/domain`）验证 `lintCasePackageV2` 与 Golden Playthrough 100% 通过。

### 5.2 读者-玩家双重验收清单

- **Reader acceptance**：即使不打开调查台，章节正文也连贯、克制、有氛围与中文文学节奏。
- **Player acceptance**：每条隐藏调查信息都有明确可玩入口（现场物件 / NPC 对话 / 线索 / 矛盾），不靠猜内部 key 就能逐幕推进并完成最终指认。
- **Isolation acceptance**：所有 `truth`/`private` 事实和 `guardrailSecrets` 与 `coverStory`/`revealRules`/开篇章节物理隔离，0 剧透、0 死锁环、0 单字答案。
