# 案件包规范（Case Package v2）

案件包是推理故事与 New Novels v2 运行时之间的标准化数据契约。每个 `case-package/v2` 文档完整定义一部可玩推理案件的小说章节、多幕推进结构、角色与隔离边界、事实账本、线索、矛盾、可勘查现场、最终指认题以及隐藏真相。

权威 TypeScript / Zod 契约位于：

- [`packages/contracts/src/case-v2.ts`](../packages/contracts/src/case-v2.ts)（`casePackageV2Schema`）
- [`packages/contracts/src/validation.ts`](../packages/contracts/src/validation.ts)（`validationReportSchema`、`jsonPatchOpSchema`）
- [`packages/domain/src/fairness-linter.ts`](../packages/domain/src/fairness-linter.ts)（`lintCasePackageV2`）

本地改写 Skill 详细字段参考位于 [`skills/new-novels-case-adapter/references/case-package-v2.md`](../skills/new-novels-case-adapter/references/case-package-v2.md)（历史 v1 拆分格式归档参考保留在 [`case-package-v1.md`](../skills/new-novels-case-adapter/references/case-package-v1.md)）。

---

## 1. 规范形态与 5 部内置种子案件

v2 以单一规范化 JSON（`*.v2.json`）作为种子灌库与内部持久化契约（同时在 Studio ZIP 导入器中兼容解析 v2 ZIP 与历史 v1 拆分包并归一化升级）。

仓库内置 5 部规范化种子案件位于 `seed/cases/*.v2.json`（由 `pnpm migrate:cases` 从 `cases/` 迁移清洗而来，并在初始化时通过 `seedCasesFromDir` 幂等写入 PostgreSQL 16 的不可变 `case_versions` 及 9 张规范化子表）：

| 种子文件 | 案件标题 | 原著 / 作者 | 幕 / 章 | 角色 / 事实 / 线索 / 矛盾 / 现场 / 指认题 | 关键特性 |
|---|---|---|---:|---|---|
| `seed/cases/hunters-lodge.v2.json` | 猎人小屋疑案 | Agatha Christie《The Mystery of Hunter's Lodge》 | 3 / 3 | 6 / 22 / 17 / 3 / 5 / 4 | `rightsStatus: "needs_review"`；`chapter-3.unlockActKey = "act-confrontation"` |
| `seed/cases/speckled-band.v2.json` | 斑点带子疑案 | Arthur Conan Doyle《The Adventure of the Speckled Band》 | 3 / 3 | 7 / 31 / 22 / 6 / 6 / 5 | `rightsStatus: "public_domain"`；庄园与档案处双现场物件勘查 |
| `seed/cases/anne-rodway.v2.json` | 断领巾的证词 | Wilkie Collins《Brother Owen's Story of Anne Rodway》 | 4 / 3 | 10 / 25 / 14 / 4 / 8 / 5 | `rightsStatus: "public_domain"`；4 幕 3 章显式 `unlockActKey = "act-cravat-trail"` |
| `seed/cases/rue-morgue.v2.json` | 莫格街双尸案 | Edgar Allan Poe《The Murders in the Rue Morgue》 | 4 / 3 | 14 / 28 / 17 / 6 / 8 / 5 | `rightsStatus: "public_domain"`；`culpritKind: "non_npc_entity"`（`culpritAgentKey: null`，无猩猩 NPC） |
| `seed/cases/purloined-letter.v2.json` | 明处的信 | Edgar Allan Poe《The Purloined Letter》 | 3 / 3 | 5 / 28 / 16 / 5 / 5 / 6 | `rightsStatus: "public_domain"`；高密度逻辑矛盾与杜宾书房现场推演 |

所有 5 部种子案件均通过 `casePackageV2Schema`、`lintCasePackageV2`（`ok: true`, `fatalCount: 0`, `warningCount: 0`）及 5 案自动化 Golden Playthrough 通关测试。

---

## 2. `case-package/v2` 顶层结构

一个合法的 `CasePackageV2` 对象包含 14 个顶层键（所有实体键名统一使用小写连字符 `key` 而非旧版 `id`，并符合 `/^[a-z0-9][a-z0-9-_]*$/`）：

```json
{
  "manifest": {
    "schemaVersion": "case-package/v2",
    "slug": "hunters-lodge",
    "title": "猎人小屋疑案",
    "subtitle": "...",
    "synopsis": "...",
    "language": "zh-CN",
    "entryActKey": "act-opening",
    "entryChapterKey": "chapter-1",
    "tags": ["经典本格"],
    "source": {
      "title": "The Mystery of Hunter's Lodge",
      "author": "Agatha Christie",
      "origin": "bundled",
      "rightsStatus": "needs_review",
      "rightsNote": "..."
    }
  },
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

### 相比 v1 的核心升级与僵尸字段清理

1. **构造期隔离字段拆分**：`agents[]` 废除直接喂给 Prompt 的 `privateFacts` / `boundaries.hides` / `confessionBoundary`，拆分为：
   - `coverStory` & `deflectionDirectives`：安全注入 LLM 角色提示词的公开托词与回避指引；
   - `guardrailSecrets`：**永不发送给 LLM**，仅进入服务端确定性护栏检测语料库。
2. **真凶与 NPC 解耦**：`truth` 新增 `culpritKind`（`"npc" | "non_npc_entity" | "conspiracy" | "accident"`）、`culpritAgentKey: string | null` 与 `culpritEntityName`。当 `culpritKind === "non_npc_entity"` 时 `culpritAgentKey` 必须为 `null`（彻底根治《莫格街双尸案》开局出现猩猩 NPC 的剧透缺陷）。
3. **显式幕章解锁**：`chapters[]` 使用 `availableFromStart` + `unlockActKey`（以及 `actGates[].unlockChapterKey`）显式声明解锁时机，取代脆弱的数组下标映射；每章包含预拆分的 Unicode NFC `paragraphs: [{ index, text, charCount }]`，保障 Web / iOS / Android 划词锚点字节级一致。
4. **结构化现场勘查**：`scenes[].interactableObjects` 升级为带 `id`、`name`、`inspectPrompt`、`inspectResult`、`unlocksFactKeys`、`unlocksClueKeys` 的一等对象，直接驱动 `POST /api/v1/saves/:saveId/scenes/:sceneKey/inspect`。
5. **结构化指认评分规格**：`accusationQuestions[].answerSpec` 包含 `acceptedAnswers`（Linter 禁止单字/超短词误判）、`requiredConcepts`（AND-of-OR 概念组）、`rubric`、`supportingClueKeys` 与 `supportingFactKeys`。
6. **彻底剪枝的 v1 僵尸字段**：移除运行时零消费或语义重复的 `propagationRules`、`storyEvents`、`acts[].entryConditions / exitConditions / visibleClueIds`，叙事节拍收敛至 `acts[].entryBeats`。

---

## 3. 核心区块速览

- **`manifest` & `globalContext`**：声明 `schemaVersion: "case-package/v2"`、`slug`、`entryActKey`、`entryChapterKey`、版权状态 `rightsStatus`（`public_domain | licensed | original | needs_review | restricted`）以及时代、舞台、案情前提与语气规范。
- **`acts` & `actGates`**：`acts` 定义每幕 `availableAgentKeys`、`lockedFactKeys`、`entryBeats`；`actGates` 定义 `fromActKey → toActKey` 的 5 类客观解锁条件（`requiredClueKeys`、`requiredFactKeys`、`requiredContradictionKeys`、`requiredNpcInteractions`、`requiredSceneInteractions`）与非剧透 `unlockNarrative`、可选 `unlockChapterKey`。
- **`chapters`**：包含 `bodyMarkdown` 与严格顺序且符合 UTF-16 NFC 长度的 `paragraphs[]`；开篇章节必须满足 `availableFromStart: true`，其余章节通过 `unlockActKey` 或 `actGate.unlockChapterKey` 解锁。
- **`agents`**：必须包含恰好一个 `key: "general"`、`type: "general"` 的通用调查助手及若干 `type: "npc"` 角色；每个角色包含 `personality`、`emotionalArc`（`calm`/`guarded`/`cornered`）、`styleAnchors`、`publicBackground`、`coverStory`、`deflectionDirectives`、`guardrailSecrets`、`pressureProfile`（0–10 刻度）与 `revealRules`（禁止指向 `truth`/`private` 事实）。
- **`facts`、`clues`、`contradictions`、`scenes`、`relationships`**：
  - `facts[].visibility` 为 `public | unlocked | private | truth`；
  - `clues[].unlockRule.trigger` 为 `story | agent-response | scene-inspect | system`；
  - `contradictions[].factKeys` 至少包含 2 条非 `truth`/`private` 事实，集齐后自动浮现；
  - `relationships` 仅描述单向态度及经允许事实过滤后可提及的 `knownFactKeysAboutOther`。
- **`accusationQuestions` & `truth`**：`truth.decisiveEvidenceKeys` 必须引用真实且在调查期可达的线索、矛盾或事实键；每道指认题的 `supportingClueKeys` / `supportingFactKeys` 均须可达。

---

## 4. 静态公平性与可达性校验（Fairness Linter）

所有种子案件、Studio 导入包、Copilot 提案与发布操作均经过同一套 `lintCasePackageV2()` 静态图检，任何 `fatal` 错误都会直接阻断发布（HTTP `422`）：

| 规则码 | 级别 | 检查内容 |
|---|---|---|
| `F-SCHEMA` | `fatal` | `casePackageV2Schema` Zod 契约校验 |
| `F-DUPLICATE-KEY` | `fatal` | 全部实体集合内 `key` 唯一性 |
| `F-BROKEN-REF` | `fatal` | 跨实体引用完整性、段落 `index` 与 UTF-16 NFC `charCount` 一致性、`general` 助手存在性 |
| `F-NO-DEADLOCK-CYCLE` | `fatal` | 基于 Tarjan SCC 的依赖环死锁检测 |
| `F-REACH-ACT` | `fatal` | 从 `entryActKey` 前向不动点仿真，确保所有幕均可达 |
| `F-REACH-CHAPTER` | `fatal` | 所有章节均可从开篇或可达幕/门禁解锁 |
| `F-REACH-EVIDENCE` | `fatal` | `truth.decisiveEvidenceKeys` 全部在指认前可达，且矛盾不依赖 `truth`/`private` 事实 |
| `F-ACCUSE-COVERAGE` | `fatal` | 指认题引用的 `supportingClueKeys` / `supportingFactKeys` 均存在且可达 |
| `F-CULPRIT-SPOILER` | `fatal` | `revealRules` 不得指向 `truth`/`private`、`non_npc_entity` 必须设 `culpritAgentKey: null`、公开事实与真凶 `coverStory` 不得泄露真相句段 |
| `F-CHAPTER-SPOILER` | `fatal` | `availableFromStart` 章节正文不得包含 `truth.method` / `truth.motive` 或 `truth` 事实原文 |
| `F-SHORT-ANSWER` | `fatal` | 禁止长度 `<= 1` 的 `acceptedAnswers`（防止单字误判） |
| `W-COVER-OVERLAP` | `warning` | 提示 NPC 的 `coverStory` 与 `guardrailSecrets` 出现短语重叠 |

### 命令行校验

独立检查所有内置 v2 种子案件：

```bash
node skills/new-novels-case-adapter/scripts/check_case_package_refs.mjs seed/cases/*.v2.json
```

支持单文件、多文件、目录或 ZIP，以及 `--json` 机器可读输出：

```bash
node skills/new-novels-case-adapter/scripts/check_case_package_refs.mjs --json seed/cases/hunters-lodge.v2.json
```

运行仓库全量迁移与 5 案 Golden Playthrough 校验：

```bash
pnpm migrate:cases
pnpm exec vitest run packages/domain
```
