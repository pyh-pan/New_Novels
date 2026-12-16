# 案件包 v2 参考（Case Package v2）

本文档定义 `New_Novels v2` 的规范案件包数据契约。如果与代码存在差异，始终以以下权威源码为准：

- [`packages/contracts/src/case-v2.ts`](../../../packages/contracts/src/case-v2.ts)（`casePackageV2Schema`）
- [`packages/contracts/src/validation.ts`](../../../packages/contracts/src/validation.ts)（`validationReportSchema`、`jsonPatchOpSchema`）
- [`packages/domain/src/fairness-linter.ts`](../../../packages/domain/src/fairness-linter.ts)（`lintCasePackageV2`）

历史 `case-package/v1` 参考见 [case-package-v1.md](./case-package-v1.md)（仅用于读取或迁移旧包；所有新改写均应产出 `case-package/v2`）。

---

## 1. 顶层结构与命名规范

规范化 `CasePackageV2` JSON（如 `seed/cases/<slug>.v2.json`）包含 14 个顶层字段。所有实体标识符字段统一名为 `key`（`manifest.slug` 亦同），必须匹配正则 `/^[a-z0-9][a-z0-9-_]*$/`（1–80 字符）：

```json
{
  "manifest": {},
  "globalContext": {},
  "victims": [],
  "acts": [],
  "chapters": [],
  "agents": [],
  "facts": [],
  "clues": [],
  "contradictions": [],
  "scenes": [],
  "relationships": [],
  "actGates": [],
  "accusationQuestions": [],
  "truth": {}
}
```

---

## 2. `manifest` 与 `globalContext`

### `manifest`

| 字段 | 类型 | 说明 |
|---|---|---|
| `schemaVersion` | `"case-package/v2"` | 固定字面量 |
| `slug` | `keySlug` | 案件唯一 slug，发布后不可通过 RFC 6902 Patch 修改 |
| `title` | `string` | 案件中文主标题 |
| `subtitle` | `string` | 副标题（默认 `""`） |
| `synopsis` | `string` | 书架简介（无剧透） |
| `language` | `string` | 默认 `"zh-CN"` |
| `entryActKey` | `keySlug` | 起始幕，必须存在于 `acts` |
| `entryChapterKey` | `keySlug` | 起始章，必须存在于 `chapters` 且 `availableFromStart === true` |
| `tags` | `string[]` | 题材/标签 |
| `source` | `object` | `{ title, author, origin, rightsStatus, rightsNote }` |

`source.rightsStatus` 枚举：`"public_domain" | "licensed" | "original" | "needs_review" | "restricted"`。

### `globalContext`

- `era`：时代背景
- `setting`：舞台地点与氛围（非空）
- `casePremise`：开篇案情前提（非空，零剧透）
- `toneRules`：回复语言、长度与文学风格约束
- `generalKeywords`：通用检索辅助词

---

## 3. `victims`、`acts` 与 `actGates`

### `victims[]`

每项包含：`key`、`name`、`role`、`causeOfDeath`。

### `acts[]`

| 字段 | 类型 | 说明 |
|---|---|---|
| `key` | `keySlug` | 唯一幕键（如 `act-opening`、`act-testimony`、`act-confrontation`） |
| `sortOrder` | `int >= 0` | 顺序索引 |
| `title` | `string` | 幕标题 |
| `summary` | `string` | 阶段调查概述 |
| `availableAgentKeys` | `keySlug[]`（≥1） | 本幕允许玩家对话的 agent 列表（必须含 `"general"`；越权请求会被 API 拦截返回 `403 AGENT_NOT_AVAILABLE_IN_ACT`） |
| `lockedFactKeys` | `keySlug[]` | 本幕强锁定的事实键（在构造 `AgentContextSlice` 时物理剔除，并进入护栏黑名单） |
| `entryBeats` | `string[]` | 进入本幕时的叙事节拍（承接原 v1 `story-beat` 语义） |

### `actGates[]`

定义从 `fromActKey` 推进到 `toActKey` 的确定性客观门禁：

- `key`、`fromActKey`、`toActKey`
- `requiredClueKeys: keySlug[]`
- `requiredFactKeys: keySlug[]`
- `requiredContradictionKeys: keySlug[]`
- `requiredNpcInteractions: keySlug[]`
- `requiredSceneInteractions: string[]`（格式为 `"<sceneKey>"` 或 `"<sceneKey>:<objectId|objectName>"`）
- `unlockNarrative: string`（非剧透阶段推进叙述）
- `unlockChapterKey: keySlug | null`（可选；同时配合 `chapters[].unlockActKey` 控制章节解锁）

---

## 4. `chapters`（显式解锁 + UTF-16 NFC 段落）

| 字段 | 类型 | 说明 |
|---|---|---|
| `key` | `keySlug` | 章节键（如 `chapter-1`） |
| `sortOrder` | `int >= 0` | 顺序索引 |
| `title` | `string` | 章节标题 |
| `subtitle` | `string` | 章节副标题 |
| `bodyMarkdown` | `string` | 发行级文学正文（不得含 UI 指令或 `solution-lock` 剧透） |
| `paragraphs` | `Array<{ index, text, charCount }>` | 按空行拆分后的 Unicode NFC 段落；`index` 必须从 `0` 连续递增，`charCount` 必须严格等于 `text.normalize("NFC").length`（UTF-16 码元长度，供 Web/iOS/Android `AnchorRef` 共用） |
| `availableFromStart` | `boolean` | 开局是否可见；`entryChapterKey` 必须为 `true` |
| `unlockActKey` | `keySlug \| null` | 显式绑定的解锁幕键（取代旧版数组下标映射，彻底兼容 4 幕 3 章等非 1:1 结构） |

> 未解锁章节的正文不会随 `GET /api/v1/case-versions/:versionId/bundle` 下发，防止浏览器 DevTools 提前剧透。

---

## 5. `agents`（构造期信息隔离核心）

案件必须包含**恰好一个** `key: "general"`、`type: "general"` 的通用调查助手，以及若干 `type: "npc"` 的可问询角色。

### 核心字段

| 字段 | 类型 | 进 Prompt？ | 说明 |
|---|---|:-:|---|
| `key` / `type` / `sortOrder` / `name` / `publicRole` / `aliases` | 基础信息 | 是 | 标识与 `@` 提及路由别名 |
| `promptVersion` | `string` | 元数据 | 默认 `"agent-runtime/v3"` |
| `personality` | `{ speechStyle, emotionalBaseline, stressResponse, evasiveHabits }` | 是 | 角色语言性格 |
| `emotionalArc` | `{ calm, guarded, cornered }` | 按当前 `mood` 注入单项 | 受 `pressureProfile` 实时驱动的语气阶段 |
| `styleAnchors` | `string[]`（≥1） | 是 | 角色典型语气参考句（`styleAnchors[0]` 亦作为安全兜底回复锚点） |
| `lieStrategy` | `string[]` | 是 | 防御与推诿策略 |
| `publicBackground` | `string[]` | 是 | 公开可知的人物履历 |
| `coverStory` | `string[]` | **是（安全注入）** | 角色对外坚持的说法/不在场托词；**严禁包含真相直述或与 `guardrailSecrets` 重复短语** |
| `deflectionDirectives` | `string[]` | **是（安全注入）** | 遭遇敏感追问时的安全转移/回避指令 |
| `guardrailSecrets` | `string[]` | **绝不注入** | 角色隐瞒的底牌与供述红线，**仅进入服务端确定性护栏检测语料库**，永不发送给 LLM |
| `pressureProfile` | `{ baseline, thresholds: { guarded, cornered }, increaseRules[] }` | 否（服务端执行） | 0–10 刻度压力模型；每条 `increaseRule` 含 `id`, `topics`, `clueKeys`, `factKeys`, `contradictionKeys`, `delta`（1–10）, `reason` |
| `revealRules` | `RevealRuleV2[]` | 否（服务端预求值） | 满足条件后由服务端将目标事实放入 `newlyUnlockedFacts` 并附 `revealMode`；**严禁指向 `truth` 或 `private` 事实** |

`revealRules[]` 单项结构：

```json
{
  "id": "reveal-example",
  "factKey": "fact-some-unlocked-detail",
  "requiresTopics": ["关键词1", "关键词2"],
  "requiresClueKeys": [],
  "requiresFactKeys": [],
  "requiresContradictionKeys": [],
  "requiresPressureAtLeast": 3,
  "requiresActKey": "act-testimony",
  "revealMode": "reluctant"
}
```

`revealMode` 枚举：`"direct" | "reluctant" | "evasive" | "partial"`。

---

## 6. `facts`、`clues`、`contradictions`、`scenes`、`relationships`

### `facts[]`（事实账本）

- `key`、`text`、`visibility`（`"public" | "unlocked" | "private" | "truth"`）
- `actKey: keySlug | null`
- `ownerAgentKeys: keySlug[]`
- `relatedClueKeys: keySlug[]`
- `keywords: string[]`

可见性硬边界：

- `public`：开局可见（除非被当前幕 `lockedFactKeys` 锁定）。
- `unlocked`：通过现场勘查或 NPC `revealRules` 解锁后进入玩家发现集。
- `private`：角色私密背景，**永不进入对话 Prompt**，仅用于服务端护栏防泄密。
- `truth`：最终谜底核心事实，**永不进入对话 Prompt**，绝不可被 `revealRules` 或 `contradictions` 引用。

### `clues[]`

- `key`、`sortOrder`、`title`、`text`、`tag`（`"clue" | "testimony" | "doubt" | "contradiction"`）、`sourceLabel`、`unlockHints`
- `unlockRule`：
  - `trigger`：`"story" | "agent-response" | "scene-inspect" | "system"`
  - 可选 `agentKey`、`chapterKey`、`sceneKey`、`objectId`
  - `topics: string[]`、`requiresFactKeys: keySlug[]`、`requiresClueKeys: keySlug[]`

### `contradictions[]`

- `key`、`title`、`description`、`factKeys`（≥2，**必须全部为 `public` 或 `unlocked` 事实**）、`clueKeys`、`agentKeys`。
- 当玩家集齐某条矛盾的全部 `factKeys` 时，服务端自动解锁该矛盾。

### `scenes[]`

- `key`、`actKey`、`title`、`location`、`ambientText`、可选 `illustrationBlobId`（UUID 或 `null`）
- `interactableObjects[]`：每项含 `id`、`name`、`inspectPrompt`、`inspectResult`、`unlocksFactKeys`、`unlocksClueKeys`。玩家经现场勘查抽屉调用 `POST /api/v1/saves/:saveId/scenes/:sceneKey/inspect` 确定性获取结果并触发 `actGates` 校验。

### `relationships[]`

- `fromAgentKey`、`toAgentKey`、`attitude`、`summary`、`knownFactKeysAboutOther`（注入 Prompt 时会自动与允许事实集求交集过滤）。

---

## 7. `accusationQuestions` 与 `truth`

### `truth`（真凶与 NPC 解耦）

```json
{
  "culpritKind": "non_npc_entity",
  "culpritAgentKey": null,
  "culpritEntityName": "逃脱的婆罗洲猩猩",
  "victimKey": "madame-lespanaye",
  "motive": "非预谋攻击...",
  "method": "沿避雷针攀爬入室...",
  "decisiveEvidenceKeys": ["clue-nonhuman-tuft", "contradiction-window-nail"]
}
```

- `culpritKind`：`"npc" | "non_npc_entity" | "conspiracy" | "accident"`。
- 当 `culpritKind === "npc"` 时，`culpritAgentKey` 必须非空且存在于 `agents`；
- 当 `culpritKind === "non_npc_entity"` 时，`culpritAgentKey` **必须为 `null`**，严禁为动物/自然现象等非人凶手创建 NPC agent。
- `decisiveEvidenceKeys`（≥1）：必须是真实存在且在调查阶段可达的 `clue`、`contradiction` 或 `fact` 键。

### `accusationQuestions[]`

每项包含：`key`、`sortOrder`、`prompt`、`explanation` 与 `answerSpec`：

- `answerSpec.acceptedAnswers`（≥1）：覆盖常见别名、原文名与简洁转述；**禁止单字符（长度 `<= 1`）答案**（会被 `F-SHORT-ANSWER` 拦截）。
- `answerSpec.requiredConcepts`：`string[][]`（AND-of-OR 概念组，例如 `[["佐伊", "哈弗林太太"], ["假扮", "伪装", "米德尔顿"]]`）。
- `answerSpec.rubric`：供 Tier 2 语义判官使用的评分细则。
- `answerSpec.supportingClueKeys` & `supportingFactKeys`：每条引用必须存在且在调查期可达（`F-ACCUSE-COVERAGE`）。

---

## 8. 已从 v2 移除的 v1 字段

以下 v1 字段不再存在于 `casePackageV2Schema`：

- `propagationRules`（`propagation/rules.json`）
- `storyEvents`（`events/story-events.json`）——即时资料核查由 `scenes[].interactableObjects` 与 `clues[].unlockRule` 承载；NPC 状态变化由 `pressureProfile` + `emotionalArc` 承载；幕推进由 `actGates` 承载；叙事节拍收敛至 `acts[].entryBeats`
- `acts[].entryConditions`、`acts[].exitConditions`、`acts[].visibleClueIds`
- `agents[].boundaries`、`agents[].knowledge.privateFacts`、`agents[].confessionBoundary`、`agents[].confrontationTriggers`（分别演进为 `coverStory` / `deflectionDirectives` / `guardrailSecrets` / `pressureProfile.increaseRules`）

---

## 9. Fairness Linter 规则码速查

`lintCasePackageV2()` 输出 `ValidationReport { ok, fatalCount, warningCount, issues, reachability }`：

- `F-SCHEMA`：Zod 结构不合规
- `F-DUPLICATE-KEY`：同集合内存在重复 `key`
- `F-BROKEN-REF`：跨实体断链、缺 `general`、段落 `index` 或 UTF-16 NFC `charCount` 不一致
- `F-NO-DEADLOCK-CYCLE`：Tarjan SCC 检出循环依赖死锁
- `F-REACH-ACT`：存在从 `entryActKey` 不可达的幕
- `F-REACH-CHAPTER`：存在不可达章节
- `F-REACH-EVIDENCE`：`decisiveEvidenceKeys` 不可达或矛盾依赖 `truth`/`private` 事实
- `F-ACCUSE-COVERAGE`：指认题依赖不存在或不可达的支撑线索/事实
- `F-CULPRIT-SPOILER`：`revealRules` 指向 `truth`/`private`、`non_npc_entity` 误配 `culpritAgentKey`、或公开事实/真凶 `coverStory` 泄露真相句段
- `F-CHAPTER-SPOILER`：开篇章节包含 `truth.method` / `truth.motive` / `truth` 事实原文
- `F-SHORT-ANSWER`：`acceptedAnswers` 含长度 `<= 1` 的单字词
- `W-COVER-OVERLAP`（warning）：`coverStory` 与 `guardrailSecrets` 出现短语重叠
