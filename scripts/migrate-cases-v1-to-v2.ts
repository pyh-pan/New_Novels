import fs from "node:fs";
import path from "node:path";
import {
  casePackageV2Schema,
  type CaseAccusationQuestionV2,
  type CaseActGateV2,
  type CaseActV2,
  type CaseAgentV2,
  type CaseChapterV2,
  type CaseClueV2,
  type CaseContradictionV2,
  type CaseFactV2,
  type CasePackageV2,
  type CaseRelationshipV2,
  type CaseSceneV2,
  type CaseVictimV2,
  type ClueTag,
  type FactVisibility,
  type RevealMode,
  type RightsStatus,
  type SceneInteractableObject
} from "@new-novels/contracts";
import { lintCasePackageV2, splitIntoNormalizedParagraphs } from "@new-novels/domain";

/* ---------------- V1 Raw Types ---------------- */

interface V1Manifest {
  caseId: string;
  title: string;
  language?: string;
  entryChapterId?: string;
  source?: {
    title?: string;
    author?: string;
    rightsNote?: string;
  };
}

interface V1CaseJson {
  id: string;
  title: string;
  storyText?: string;
  source?: {
    title?: string;
    author?: string;
    publicDomainNote?: string;
    rightsNote?: string;
  };
  globalContext?: {
    toneRules?: string[];
    fairPlayRules?: string[];
  };
}

interface V1Chapter {
  id: string;
  title: string;
  subtitle?: string;
  availableFromStart?: boolean;
}

interface V1Act {
  id: string;
  title: string;
  summary?: string;
  availableAgentIds?: string[];
  lockedFactIds?: string[];
  entryBeats?: string[];
}

interface V1Gate {
  id: string;
  fromActId: string;
  toActId: string;
  requiredClueIds?: string[];
  requiredFactIds?: string[];
  requiredContradictionIds?: string[];
  requiredNpcInteractions?: string[];
  requiredSceneInteractions?: string[];
  unlockNarrative: string;
}

interface V1PressureRule {
  id: string;
  topics?: string[];
  clueIds?: string[];
  factIds?: string[];
  contradictionIds?: string[];
  delta: number;
  reason: string;
}

interface V1RevealRule {
  id: string;
  factId: string;
  requiresClues?: string[];
  requiresAllClues?: string[];
  requiresAnyClues?: string[];
  requiresFacts?: string[];
  requiresTopics?: string[];
  requiresPressureAtLeast?: number;
  requiresAct?: string;
  requiresContradictions?: string[];
  revealMode?: string;
}

interface V1Agent {
  id: string;
  type?: "general" | "npc";
  name: string;
  role: string;
  aliases?: string[];
  promptVersion?: string;
  lieStrategy?: string[];
  personality?: {
    speechStyle?: string;
    emotionalBaseline?: string;
    stressResponse?: string;
    evasiveHabits?: string[];
  };
  emotionalArc?: {
    calm?: string;
    guarded?: string;
    cornered?: string;
  };
  styleAnchors?: string[];
  knowledge?: {
    publicFacts?: string[];
    privateFacts?: string[];
    beliefs?: string[];
  };
  boundaries?: {
    hides?: string[];
    liesAbout?: string[];
    forbiddenClaims?: string[];
  };
  confessionBoundary?: string[];
  forbiddenClaims?: string[];
  allowedTopics?: string[];
  pressureProfile?: {
    baseline?: number;
    thresholds?: { guarded?: number; cornered?: number };
    increaseRules?: V1PressureRule[];
  };
  revealRules?: V1RevealRule[];
}

interface V1Fact {
  id: string;
  text: string;
  visibility: FactVisibility;
  actId?: string;
  ownerAgentIds?: string[];
  relatedClueIds?: string[];
  keywords?: string[];
}

interface V1Clue {
  id: string;
  title: string;
  text: string;
  tag?: string;
  source?: string;
  unlockHints?: string[];
  unlock?: {
    type?: string;
    agentId?: string;
    topics?: string[];
    factIds?: string[];
  };
}

interface V1Contradiction {
  id: string;
  title?: string;
  description?: string;
  summary?: string;
  factIds: string[];
  clueIds?: string[];
  agentIds?: string[];
}

interface V1Scene {
  id: string;
  actId: string;
  title?: string;
  location: string;
  observableFactIds?: string[];
  interactableObjects?: string[];
  ambientText?: string[] | string;
}

interface V1Relationship {
  from: string;
  to: string;
  attitude: string;
  summary?: string;
  knownFactsAboutOther?: string[];
}

interface V1Victim {
  id: string;
  name: string;
  role?: string;
  causeOfDeath?: string;
}

interface V1AccusationQuestion {
  id: string;
  prompt: string;
  acceptedAnswers: string[];
  explanation: string;
}

interface V1Truth {
  culprit: string;
  victim: string;
  motive: string;
  method: string;
  decisiveEvidence: string[];
}

/* ---------------- Per-Case Editorial Metadata & Fixes ---------------- */

const CASE_SLUGS = [
  "hunters-lodge",
  "speckled-band",
  "anne-rodway",
  "rue-morgue",
  "purloined-letter"
] as const;

type CaseSlug = (typeof CASE_SLUGS)[number];

interface CaseEditorialConfig {
  subtitle: string;
  era: string;
  setting: string;
  tags: string[];
  rightsStatus: RightsStatus;
  chapterUnlockActByKey: Record<string, string | null>;
  gateUnlockChapterByKey: Record<string, string | null>;
  sceneTitles: Record<string, string>;
  objectLabels: Record<string, string>;
  /** Explicit scene object -> fact/clue bindings to make scene inspection rich & deterministic */
  sceneObjectBindings: Record<string, Record<string, { facts?: string[]; clues?: string[]; result?: string }>>;
  /** Extra objects to add to a scene if missing in v1 */
  extraSceneObjects?: Record<string, SceneInteractableObject[]>;
  /** Facts whose v1 visibility was private/truth despite being unlocked in investigation */
  promoteFactToUnlocked?: string[];
  /** Clue trigger overrides (for v1 `manual`/`system` clues mapped to `scene-inspect`) */
  clueSceneOverrides?: Record<string, { sceneKey: string; objectId?: string }>;
  /** RevealRule patches for deadlocks/self-cycles */
  revealRulePatches?: Record<
    string,
    {
      drop?: boolean;
      requiresActKey?: string | null;
      requiresPressureAtLeast?: number;
      requiresClueKeys?: string[];
      requiresContradictionKeys?: string[];
    }
  >;
  /** Gate patches for v1 deadlocks */
  gatePatches?: Record<
    string,
    {
      removeClues?: string[];
      removeFacts?: string[];
      removeContradictions?: string[];
      removeScenes?: string[];
    }
  >;
  /** Contradiction factKeys patches (removing truth facts from contradictions) */
  contradictionFactOverrides?: Record<string, string[]>;
  /** Truth decisiveEvidenceKeys override when v1 used prose strings */
  decisiveEvidenceOverride?: string[];
  /** Non-NPC culprit override (e.g., rue-morgue) */
  nonNpcCulprit?: {
    removedAgentKey: string;
    culpritEntityName: string;
  };
  /** Short acceptedAnswer replacements */
  shortAnswerReplacements?: Record<string, Record<string, string[]>>;
  /** Required concepts & supporting evidence for accusation questions */
  questionEnhancements?: Record<
    string,
    {
      requiredConcepts?: string[][];
      supportingClueKeys?: string[];
      supportingFactKeys?: string[];
    }
  >;
}

const EDITORIAL_CONFIGS: Record<CaseSlug, CaseEditorialConfig> = {
  "hunters-lodge": {
    subtitle: "德比郡荒原密室与缺席的女管家",
    era: "1920年代初 · 英国伦敦与德比郡",
    setting: "伦敦雾夜病榻与德比郡偏远荒原上的猎人小屋",
    tags: ["经典本格", "不在场证明", "身份伪装", "波洛"],
    rightsStatus: "needs_review",
    chapterUnlockActByKey: {
      "chapter-1": null,
      "chapter-2": null,
      "chapter-3": "act-confrontation"
    },
    gateUnlockChapterByKey: {
      "gate-opening-to-testimony": null,
      "gate-testimony-to-confrontation": "chapter-3"
    },
    sceneTitles: {
      "scene-gun-room": "猎人小屋枪房",
      "scene-hall": "猎人小屋门厅与楼梯",
      "scene-elmer-dale-station": "埃尔默代尔火车站",
      "scene-selbourne-agency": "塞尔伯恩介绍所",
      "scene-ealing-green": "伦敦伊灵格林路边"
    },
    objectLabels: {},
    sceneObjectBindings: {
      "scene-gun-room": {
        尸体: {
          facts: ["fact-pace-shot", "fact-close-shot-behind"],
          clues: ["clue-close-shot"]
        },
        窗户: {
          facts: ["fact-locked-door-open-window"],
          clues: ["clue-locked-door-window"]
        },
        门锁: {
          facts: ["fact-locked-door-open-window"],
          clues: ["clue-locked-door-window"]
        },
        左轮手枪: {
          facts: ["fact-missing-revolver"],
          clues: ["clue-missing-revolver"]
        },
        血迹: {
          facts: ["fact-close-shot-behind"]
        }
      },
      "scene-hall": {
        门厅光线: { facts: ["fact-dim-hall-housekeeper"] },
        女管家黑衣: { facts: ["fact-middleton-visitor-story", "fact-dim-hall-housekeeper"] },
        佐伊的火色衣帽: { facts: ["fact-zoe-did-not-see-visitor"] }
      },
      "scene-elmer-dale-station": {
        站台: { facts: ["fact-no-stranger-at-station"], clues: ["clue-station-no-stranger"] },
        车行记录: { facts: ["fact-middleton-no-transport"], clues: ["clue-transport-gap"] },
        马车登记: { facts: ["fact-middleton-no-transport"] }
      },
      "scene-selbourne-agency": {
        登记簿: { facts: ["fact-agency-denies-middleton"], clues: ["clue-agency-denial"] },
        介绍信: { facts: ["fact-agency-denies-middleton"] }
      },
      "scene-ealing-green": {
        牛皮纸包: { facts: ["fact-ealing-revolver-found"], clues: ["clue-ealing-revolver"] },
        左轮手枪: { facts: ["fact-ealing-revolver-found"], clues: ["clue-ealing-revolver"] }
      }
    },
    revealRulePatches: {
      "poirot-zoe-actress": { requiresActKey: "act-testimony" },
      "poirot-never-together": { requiresActKey: "act-testimony" }
    },
    decisiveEvidenceOverride: [
      "clue-agency-denial",
      "clue-transport-gap",
      "clue-zoe-actress",
      "clue-never-seen-together",
      "clue-ealing-revolver",
      "clue-close-shot",
      "contradiction-middleton-existence"
    ],
    shortAnswerReplacements: {
      "accuse-motive": {
        钱: ["遗产", "债务", "钱财"]
      }
    },
    questionEnhancements: {
      "accuse-culprits": {
        requiredConcepts: [
          ["佐伊", "zoe", "哈弗林夫妇", "haverings"],
          ["罗杰", "roger", "哈弗林夫妇", "haverings"]
        ],
        supportingClueKeys: ["clue-close-shot", "clue-never-seen-together", "clue-ealing-revolver"],
        supportingFactKeys: ["fact-close-shot-behind", "fact-no-one-saw-both-women"]
      },
      "accuse-middleton": {
        requiredConcepts: [["伪装", "假扮", "扮演", "不存在", "假身份", "换装", "disguised", "did not exist"]],
        supportingClueKeys: ["clue-agency-denial", "clue-transport-gap", "clue-zoe-actress", "clue-never-seen-together"],
        supportingFactKeys: ["fact-agency-denies-middleton", "fact-zoe-actress"]
      },
      "accuse-revolver": {
        requiredConcepts: [["假线索", "故意", "投放", "栽赃", "嫁祸", "转移", "带到伦敦", "planted", "false trail"]],
        supportingClueKeys: ["clue-missing-revolver", "clue-ealing-revolver", "clue-roger-alibi"],
        supportingFactKeys: ["fact-ealing-revolver-found", "fact-roger-train-alibi"]
      },
      "accuse-motive": {
        requiredConcepts: [["遗产", "财产", "债务", "还债", "钱财", "inheritance", "debt", "money"]],
        supportingClueKeys: ["clue-roger-debts"],
        supportingFactKeys: ["fact-roger-debts"]
      }
    }
  },

  "speckled-band": {
    subtitle: "斯托克莫兰庄园的夜半哨声与密室机关",
    era: "1883年 · 英国伦敦贝克街与萨里郡",
    setting: "阴郁破败的斯托克莫兰古宅与皇冠旅店夜间守候窗前",
    tags: ["福尔摩斯", "密室推理", "动物机关", "公版名作"],
    rightsStatus: "public_domain",
    chapterUnlockActByKey: {
      "chapter-1": null,
      "chapter-2": null,
      "chapter-3": "act-confrontation"
    },
    gateUnlockChapterByKey: {
      "gate-opening-to-manor": null,
      "gate-manor-to-confrontation": "chapter-3"
    },
    sceneTitles: {
      "scene-baker-street": "贝克街221B客厅",
      "scene-doctors-commons": "伦敦公证档案馆",
      "scene-manor-exterior": "斯托克莫兰庄园外墙",
      "scene-julia-bedroom": "中间卧室（朱莉娅旧房）",
      "scene-roylott-bedroom": "罗伊洛特医生卧室",
      "scene-crown-inn-vigil": "皇冠旅店上层守候窗"
    },
    objectLabels: {
      fireplace: "壁炉与铁火钳",
      "bent-poker": "被拗弯的铁火钳",
      "helen-veil": "海伦的面纱与手腕",
      "return-ticket-glove": "往返车票与沾泥手套",
      "stoner-will-ledger": "斯托纳太太遗嘱登记册",
      "investment-note-sheet": "年金投资缩水账单",
      scaffolding: "外墙修缮脚手架",
      "middle-bedroom-window": "中间卧室铁百叶窗",
      "small-corridor-windows": "走廊侧小窗",
      "lawn-path": "草坪与猎豹足迹",
      "dummy-bell-rope": "垂在床头的假铃绳",
      "inside-ventilator": "通向隔壁的内部通风孔",
      "fixed-bed": "钉死在地板上的床架",
      "window-shutters": "铁闩窗板",
      "fireplace-staples": "壁炉与烟囱铁钉",
      "oak-panelling": "旧橡木墙板",
      "iron-safe": "厚重铁保险柜",
      "milk-saucer": "保险柜上的小碟牛奶",
      "dog-lash-loop": "打成活结套环的狗鞭",
      "wooden-chair": "垫脚留痕的旧木椅",
      "technical-books": "印度动物与医学旧书",
      "camp-bed": "简易行军床",
      "upper-room-window": "旅店二楼观察窗",
      "lamp-signal": "中间卧室亮起的油灯信号",
      "dark-bedroom": "漆黑守候中的中间卧室",
      "cane-and-matches": "手杖与火柴盒",
      "ventilator-shadow": "通风孔传来的嘶嘶声与黑影"
    },
    sceneObjectBindings: {
      "scene-baker-street": {
        "helen-veil": { facts: ["fact-helen-bruised-wrist"], clues: ["clue-wrist-bruises"] },
        "bent-poker": { facts: ["fact-roylott-violent-reputation"] }
      },
      "scene-doctors-commons": {
        "stoner-will-ledger": { facts: ["fact-marriage-income-loss"], clues: ["clue-will-motive"] },
        "investment-note-sheet": { facts: ["fact-marriage-income-loss"] }
      },
      "scene-manor-exterior": {
        scaffolding: { facts: ["fact-repairs-forced-room"], clues: ["clue-false-repairs"] },
        "lawn-path": { facts: ["fact-roylott-keeps-indian-animals"] }
      },
      "scene-julia-bedroom": {
        "dummy-bell-rope": {
          facts: ["fact-dummy-bell-rope", "fact-bell-rope-never-used"],
          clues: ["clue-dummy-bell-rope"]
        },
        "inside-ventilator": {
          facts: ["fact-inside-ventilator"],
          clues: ["clue-inside-ventilator"]
        },
        "fixed-bed": {
          facts: ["fact-fixed-bed", "fact-device-cluster"],
          clues: ["clue-fixed-bed"]
        },
        "oak-panelling": {
          facts: ["fact-room-changes-two-years-ago"]
        }
      },
      "scene-roylott-bedroom": {
        "iron-safe": { facts: ["fact-milk-and-safe"], clues: ["clue-milk-and-safe"] },
        "milk-saucer": { facts: ["fact-milk-and-safe"], clues: ["clue-milk-and-safe"] },
        "dog-lash-loop": { facts: ["fact-dog-lash-loop"], clues: ["clue-dog-lash-loop"] },
        "wooden-chair": { facts: ["fact-chair-marks"], clues: ["clue-chair-marks"] }
      },
      "scene-crown-inn-vigil": {
        "upper-room-window": { facts: ["fact-crown-inn-view"] },
        "lamp-signal": { facts: ["fact-lamp-signal"], clues: ["clue-lamp-signal"] },
        "ventilator-shadow": { facts: ["fact-hiss-before-attack"], clues: ["clue-night-hiss"] }
      }
    },
    promoteFactToUnlocked: ["fact-device-cluster", "fact-helen-fears-repeat"],
    clueSceneOverrides: {
      "clue-will-motive": { sceneKey: "scene-doctors-commons", objectId: "stoner-will-ledger" },
      "clue-false-repairs": { sceneKey: "scene-manor-exterior", objectId: "scaffolding" },
      "clue-dummy-bell-rope": { sceneKey: "scene-julia-bedroom", objectId: "dummy-bell-rope" },
      "clue-inside-ventilator": { sceneKey: "scene-julia-bedroom", objectId: "inside-ventilator" },
      "clue-fixed-bed": { sceneKey: "scene-julia-bedroom", objectId: "fixed-bed" },
      "clue-milk-and-safe": { sceneKey: "scene-roylott-bedroom", objectId: "milk-saucer" },
      "clue-dog-lash-loop": { sceneKey: "scene-roylott-bedroom", objectId: "dog-lash-loop" },
      "clue-chair-marks": { sceneKey: "scene-roylott-bedroom", objectId: "wooden-chair" },
      "clue-lamp-signal": { sceneKey: "scene-crown-inn-vigil", objectId: "lamp-signal" },
      "clue-night-hiss": { sceneKey: "scene-crown-inn-vigil", objectId: "ventilator-shadow" }
    },
    shortAnswerReplacements: {
      "question-motive": {
        钱: ["遗产年金", "钱财"]
      },
      "question-final-phrase": {
        蛇: ["毒蛇", "沼泽蝰蛇"]
      }
    },
    questionEnhancements: {
      "question-culprit": {
        requiredConcepts: [["罗伊洛特", "roylott", "继父"]],
        supportingClueKeys: ["clue-will-motive", "clue-milk-and-safe"],
        supportingFactKeys: ["fact-marriage-income-loss", "fact-milk-and-safe"]
      },
      "question-motive": {
        requiredConcepts: [["年金", "遗产", "收入", "财产", "钱财"]],
        supportingClueKeys: ["clue-will-motive"],
        supportingFactKeys: ["fact-marriage-income-loss"]
      },
      "question-method": {
        requiredConcepts: [
          ["蛇", "毒蛇"],
          ["通风孔", "铃绳", "隔壁"]
        ],
        supportingClueKeys: ["clue-dummy-bell-rope", "clue-inside-ventilator", "clue-fixed-bed", "clue-night-hiss"],
        supportingFactKeys: ["fact-device-cluster", "fact-hiss-before-attack"]
      },
      "question-decisive-evidence": {
        requiredConcepts: [
          ["铃绳", "通风孔", "固定床", "装置"],
          ["牛奶", "保险柜", "狗鞭", "木椅"]
        ],
        supportingClueKeys: ["clue-dummy-bell-rope", "clue-inside-ventilator", "clue-fixed-bed", "clue-milk-and-safe", "clue-dog-lash-loop"],
        supportingFactKeys: ["fact-dummy-bell-rope", "fact-milk-and-safe", "fact-dog-lash-loop"]
      },
      "question-final-phrase": {
        requiredConcepts: [["毒蛇", "斑点蛇", "沼泽蝰蛇", "swamp adder", "斑点毒蛇", "印度毒蛇"]],
        supportingClueKeys: ["clue-dying-words", "clue-night-hiss"],
        supportingFactKeys: ["fact-julia-dying-words", "fact-hiss-before-attack"]
      }
    }
  },

  "anne-rodway": {
    subtitle: "维多利亚伦敦贫民街的断领巾追凶日记",
    era: "1840年代 · 英国伦敦东区",
    setting: "潮湿窄巷里的寄宿屋、旧物杂货铺、马车棚与红狮酒馆",
    tags: ["威尔基·柯林斯", "物证追踪", "底层日记", "公版名作"],
    rightsStatus: "public_domain",
    chapterUnlockActByKey: {
      "chapter-1": null,
      "chapter-2": null,
      "chapter-3": "act-cravat-trail"
    },
    gateUnlockChapterByKey: {
      "gate-opening-to-inquest": null,
      "gate-inquest-to-cravat-trail": "chapter-3",
      "gate-cravat-trail-to-accusation": null
    },
    sceneTitles: {
      "scene-lodging-room": "安妮的寄宿小屋",
      "scene-mary-room": "玛丽的阁楼房间",
      "scene-workroom": "针线作坊",
      "scene-inquest-room": "验尸讯问庭",
      "scene-chandler-shop": "街角旧物杂货铺",
      "scene-horlick-mews": "霍利克马车巷",
      "scene-red-lion": "红狮酒馆与病室",
      "scene-police-court": "治安法庭旁听席"
    },
    objectLabels: {
      "anne-diary": "安妮的日记本",
      "mary-card": "玛丽的工钱纸片",
      "wash-basin": "染血的洗脸盆与冷布",
      "bedside-chair": "床边旧木椅与断领巾残片",
      "laudanum-bottle": "写着毒药的鸦片酊空瓶",
      "unfinished-needlework": "未完工的针线活",
      "empty-teacup": "冰冷的空茶杯",
      "thin-bedclothes": "单薄旧棉被",
      "workroom-ledger": "作坊出勤与工钱账本",
      "forewoman-statement": "女工头的口供纸",
      "unfinished-piecework": "玛丽昏倒前放下的半成品",
      "coroner-notes": "验尸官裁定笔记",
      "doctor-statement": "哈里斯医生的伤势记录",
      "police-statement": "警员街头发现报告",
      "cravat-exhibit": "被退回的断领巾证物袋",
      "rag-counter": "旧布与杂货柜台",
      "candle-bundle": "粗蜡烛捆",
      "torn-cravat": "缺了一角的黑底淡紫纹领巾",
      "shopwoman-gossip": "铺主妇的收购记录",
      "mews-corner": "马车巷拐角",
      "pipe-smoke": "石阶旁的烟斗灰",
      "horlick-door": "霍利克家木门",
      "sixpence-offer": "六便士打听费",
      "jug-and-bottle-door": "红狮酒馆零酒侧门",
      "barman-memory": "酒保记下的宿客台账",
      "sickroom-stairs": "二楼病室窄楼梯",
      "doctor-card": "红狮酒馆诊治医师名片",
      "witness-box": "法庭证人席",
      "dock-rail": "被告栏杆",
      "magistrate-notes": "治安官审讯笔录",
      "court-report": "法庭旁听纪要"
    },
    sceneObjectBindings: {
      "scene-lodging-room": {
        "wash-basin": { facts: ["fact-mary-found-in-street", "fact-temple-blow"], clues: ["clue-temple-blow"] },
        "bedside-chair": { facts: ["fact-cravat-in-hand"], clues: ["clue-cravat-fragment"] }
      },
      "scene-mary-room": {
        "laudanum-bottle": { facts: ["fact-laudanum-found"], clues: ["clue-laudanum-bottle"] },
        "unfinished-needlework": { facts: ["fact-mary-despair"] }
      },
      "scene-workroom": {
        "workroom-ledger": { facts: ["fact-fainted-at-work", "fact-sent-home-alone"], clues: ["clue-workroom-fainting"] },
        "forewoman-statement": { facts: ["fact-fainted-at-work"] }
      },
      "scene-inquest-room": {
        "coroner-notes": { facts: ["fact-inquest-held", "fact-inquest-accidental"], clues: ["clue-accidental-verdict"] },
        "cravat-exhibit": { facts: ["fact-cravat-discounted"] }
      },
      "scene-chandler-shop": {
        "rag-counter": { facts: ["fact-shop-sells-rags"] },
        "torn-cravat": { facts: ["fact-cravat-match"], clues: ["clue-matching-cravat"] }
      },
      "scene-horlick-mews": {
        "horlick-door": { facts: ["fact-horlick-cravat-owner", "fact-josiah-cabman"] }
      },
      "scene-red-lion": {
        "barman-memory": { facts: ["fact-noah-identity"], clues: ["clue-noah-name"] },
        "doctor-card": { facts: ["fact-doctor-delirium"], clues: ["clue-doctor-delirium"] }
      },
      "scene-police-court": {
        "magistrate-notes": { facts: ["fact-noah-identity"] }
      }
    },
    clueSceneOverrides: {
      "clue-workroom-fainting": { sceneKey: "scene-workroom", objectId: "workroom-ledger" },
      "clue-matching-cravat": { sceneKey: "scene-chandler-shop", objectId: "torn-cravat" }
    },
    revealRulePatches: {
      "reveal-josiah-witnessed-blow": { requiresPressureAtLeast: 6 },
      "reveal-josiah-red-lion": { requiresPressureAtLeast: 7 },
      "reveal-anne-noah-old-name": {
        requiresContradictionKeys: [],
        requiresPressureAtLeast: 4
      },
      "reveal-noah-fear-reaction": { drop: true }
    },
    gatePatches: {
      "gate-cravat-trail-to-accusation": {
        removeClues: ["clue-noah-name"],
        removeFacts: ["fact-noah-identity"],
        removeContradictions: ["contradiction-truscott-name-old-harm"],
        removeScenes: ["scene-red-lion"]
      }
    },
    questionEnhancements: {
      "question-culprit": {
        requiredConcepts: [["noah", "诺亚", "truscott", "特拉斯科特"]],
        supportingClueKeys: ["clue-noah-name", "clue-cabman-admission"],
        supportingFactKeys: ["fact-noah-identity", "fact-cabman-witnessed-blow"]
      },
      "question-method": {
        requiredConcepts: [
          ["拳", "挥拳", "击中", "击倒", "打", "struck"],
          ["太阳穴", "temple", "绊"]
        ],
        supportingClueKeys: ["clue-temple-blow", "clue-cabman-admission"],
        supportingFactKeys: ["fact-temple-blow", "fact-cabman-witnessed-blow"]
      },
      "question-decisive-evidence": {
        requiredConcepts: [
          ["领巾", "cravat"],
          ["旧物铺", "horlick", "车夫", "匹配", "吻合"]
        ],
        supportingClueKeys: ["clue-cravat-fragment", "clue-matching-cravat", "clue-horlick-owner"],
        supportingFactKeys: ["fact-cravat-in-hand", "fact-cravat-match", "fact-horlick-cravat-owner"]
      },
      "question-motive": {
        requiredConcepts: [["醉酒", "酗酒", "暴力", "暴怒", "drunken", "父亲", "旧恶"]],
        supportingClueKeys: ["clue-noah-old-name", "clue-doctor-delirium"],
        supportingFactKeys: ["fact-noah-ruined-father", "fact-doctor-delirium"]
      },
      "question-false-solution": {
        requiredConcepts: [["领巾", "cravat", "车夫", "目击", "挥拳"]],
        supportingClueKeys: ["clue-cravat-fragment", "clue-accidental-verdict", "clue-cabman-admission"],
        supportingFactKeys: ["fact-cravat-in-hand", "fact-inquest-accidental"]
      }
    }
  },

  "rue-morgue": {
    subtitle: "巴黎四楼反锁密室与多国证词的裂隙",
    era: "1840年代 · 法国巴黎圣日耳曼郊区与莫格街",
    setting: "莫格街四楼封闭后房、后巷避雷杆墙面与杜宾的背街公寓",
    tags: ["爱伦·坡", "侦探小说开山之作", "非人类真凶", "密室"],
    rightsStatus: "public_domain",
    chapterUnlockActByKey: {
      "chapter-1": null,
      "chapter-2": null,
      "chapter-3": "act-testimony"
    },
    gateUnlockChapterByKey: {
      "gate-opening-to-testimony": "chapter-3",
      "gate-testimony-to-confrontation": null,
      "gate-confrontation-to-accusation": null
    },
    sceneTitles: {
      "scene-reading-room": "杜宾的阅报书房",
      "scene-rue-morgue-bedroom": "莫格街四楼后房",
      "scene-rue-morgue-yard": "莫格街铺石后院",
      "scene-staircase-witness-line": "莫格街楼梯证人站位",
      "scene-back-wall": "莫格街后墙与避雷杆",
      "scene-medical-table": "法医检验案台",
      "scene-dupin-apartment-confrontation": "杜宾公寓夜访对质室",
      "scene-final-ledger": "全案卷宗复核台"
    },
    objectLabels: {},
    sceneObjectBindings: {
      "scene-reading-room": {
        晚报剪报: { facts: ["fact-public-case-opened"] },
        勒邦被捕附记: { facts: ["fact-le-bon-delivered-money"] }
      },
      "scene-rue-morgue-bedroom": {
        反锁房门: { facts: ["fact-door-locked-inside"], clues: ["clue-locked-room"] },
        壁炉烟囱: { facts: ["fact-camille-in-chimney"], clues: ["clue-chimney-body"] },
        沾血剃刀: { facts: ["fact-razor-bloodied"], clues: ["clue-razor"] },
        金币袋: {
          facts: ["fact-gold-left-behind", "fact-motive-not-robbery"],
          clues: ["clue-gold-left"]
        }
      },
      "scene-rue-morgue-yard": {
        老妇人坠落位置: { facts: ["fact-madame-in-yard"], clues: ["clue-yard-body"] }
      },
      "scene-staircase-witness-line": {
        楼梯回声: { facts: ["fact-gruff-voice-french", "fact-shrill-voice-unidentified"], clues: ["clue-voice-disagreement"] },
        证人站位图: { facts: ["fact-shrill-voice-unidentified"], clues: ["clue-voice-disagreement"] }
      },
      "scene-back-wall": {
        避雷杆: { facts: ["fact-lightning-rod-shutter-route"], clues: ["clue-lightning-rod-shutter"] },
        格栅百叶窗: { facts: ["fact-window-hidden-spring", "fact-windows-seemed-fastened"], clues: ["clue-window-spring"] },
        断钉窗框: { facts: ["fact-broken-nail-mimics-fastening"], clues: ["clue-broken-nail"] },
        油腻发带: { facts: ["fact-sailor-ribbon-at-rod"], clues: ["clue-sailor-ribbon"] }
      },
      "scene-medical-table": {
        喉痕摹图: { facts: ["fact-finger-marks-not-human"], clues: ["clue-finger-marks"] },
        非人毛发: { facts: ["fact-hair-not-human"], clues: ["clue-nonhuman-hair"] },
        医师记录: { facts: ["fact-force-beyond-ordinary-human"] }
      },
      "scene-dupin-apartment-confrontation": {
        航运报广告: { facts: ["fact-advertisement-draws-owner"], clues: ["clue-maltese-ad"] },
        船员木棍: { facts: ["fact-sailor-owns-orangutan"] }
      },
      "scene-final-ledger": {
        完整时间线: { facts: ["fact-orangutan-escaped-with-razor"] },
        证词对照表: { facts: ["fact-sailor-witnessed-not-killer"] }
      }
    },
    promoteFactToUnlocked: [
      "fact-sailor-owns-orangutan",
      "fact-orangutan-escaped-with-razor",
      "fact-sailor-witnessed-not-killer"
    ],
    clueSceneOverrides: {
      "clue-gold-left": { sceneKey: "scene-rue-morgue-bedroom", objectId: "金币袋" },
      "clue-chimney-body": { sceneKey: "scene-rue-morgue-bedroom", objectId: "壁炉烟囱" },
      "clue-yard-body": { sceneKey: "scene-rue-morgue-yard", objectId: "老妇人坠落位置" },
      "clue-voice-disagreement": { sceneKey: "scene-staircase-witness-line", objectId: "证人站位图" },
      "clue-window-spring": { sceneKey: "scene-back-wall", objectId: "格栅百叶窗" },
      "clue-broken-nail": { sceneKey: "scene-back-wall", objectId: "断钉窗框" },
      "clue-lightning-rod-shutter": { sceneKey: "scene-back-wall", objectId: "避雷杆" },
      "clue-nonhuman-hair": { sceneKey: "scene-medical-table", objectId: "非人毛发" },
      "clue-finger-marks": { sceneKey: "scene-medical-table", objectId: "喉痕摹图" },
      "clue-sailor-ribbon": { sceneKey: "scene-back-wall", objectId: "油腻发带" },
      "clue-maltese-ad": { sceneKey: "scene-dupin-apartment-confrontation", objectId: "航运报广告" }
    },
    revealRulePatches: {
      "reveal-le-bon-no-evidence": {
        requiresActKey: "act-opening",
        requiresContradictionKeys: [],
        requiresPressureAtLeast: 2
      },
      "reveal-sailor-owner": { requiresPressureAtLeast: 4 },
      "reveal-sailor-escape": { requiresPressureAtLeast: 5 },
      "reveal-sailor-witness": {
        requiresClueKeys: [],
        requiresPressureAtLeast: 6
      }
    },
    contradictionFactOverrides: {
      "contradiction-hand-not-human": ["fact-hair-not-human", "fact-finger-marks-not-human"]
    },
    nonNpcCulprit: {
      removedAgentKey: "ourang-outang",
      culpritEntityName: "逃脱的婆罗洲猩猩"
    },
    questionEnhancements: {
      "question-direct-culprit": {
        requiredConcepts: [["猩猩", "orangutan", "ourang-outang"]],
        supportingClueKeys: ["clue-nonhuman-hair", "clue-finger-marks", "clue-sailor-confession"],
        supportingFactKeys: ["fact-hair-not-human", "fact-finger-marks-not-human"]
      },
      "question-human-witness": {
        requiredConcepts: [
          ["船员", "水手", "猩猩主人"],
          ["目击", "追", "没有杀人", "隐瞒"]
        ],
        supportingClueKeys: ["clue-gruff-french-voice", "clue-sailor-confession"],
        supportingFactKeys: ["fact-gruff-voice-french", "fact-sailor-witnessed-not-killer"]
      },
      "question-entry-exit": {
        requiredConcepts: [
          ["避雷杆", "百叶窗", "后窗"],
          ["断钉", "弹簧", "自锁", "自动扣上"]
        ],
        supportingClueKeys: ["clue-window-spring", "clue-broken-nail", "clue-lightning-rod-shutter"],
        supportingFactKeys: ["fact-broken-nail-mimics-fastening", "fact-lightning-rod-shutter-route"]
      },
      "question-false-motive": {
        requiredConcepts: [["金币", "四千法郎", "钱还在", "财物未失", "抢劫"]],
        supportingClueKeys: ["clue-gold-left", "clue-le-bon-delivery"],
        supportingFactKeys: ["fact-gold-left-behind", "fact-motive-not-robbery"]
      },
      "question-decisive-body-evidence": {
        requiredConcepts: [
          ["毛发", "人发"],
          ["指痕", "喉痕", "指印"]
        ],
        supportingClueKeys: ["clue-nonhuman-hair", "clue-finger-marks"],
        supportingFactKeys: ["fact-hair-not-human", "fact-finger-marks-not-human"]
      }
    }
  },

  "purloined-letter": {
    subtitle: "巴黎警察厅的显微镜盲点与壁炉下的纸夹",
    era: "1840年代 · 法国巴黎",
    setting: "圣日耳曼郊区杜宾的背街书房、警署搜查账册与部长 D-- 的客厅",
    tags: ["爱伦·坡", "心理博弈", "明处藏匿", "杜宾"],
    rightsStatus: "public_domain",
    chapterUnlockActByKey: {
      "chapter-1": null,
      "chapter-2": null,
      "chapter-3": "act-confrontation"
    },
    gateUnlockChapterByKey: {
      "gate-opening-to-search": null,
      "gate-search-to-confrontation": "chapter-3"
    },
    sceneTitles: {
      "scene-dupins-library": "杜宾的背街书房",
      "scene-royal-boudoir-report": "王室内室案情笔录",
      "scene-police-search-ledger": "巴黎警察厅秘密搜查账册",
      "scene-minister-salon": "部长 D-- 府邸客厅",
      "scene-street-beneath-window": "部长府邸窗下街道"
    },
    objectLabels: {
      "prefect-account": "长官 G-- 的案情口述记录",
      "dark-room": "拉紧百叶窗的暗室",
      "memorandum-book": "杜宾的备忘录",
      "pipe-smoke": "烟斗与案头烛火",
      "method-discussion": "方法论推演笔记",
      "table-swap": "内室桌面调换示意图",
      "address-side-up": "正面朝上的信封位置记录",
      "useless-letter-left-behind": "部长留下的无关旧信",
      "body-search-note": "两次化装劫匪搜身笔录",
      "search-map": "部长府邸网格搜查图",
      "microscope-record": "显微镜家具拆检记录",
      "letter-description": "失窃原信外观与红封印档案",
      "writing-table": "凌乱的书桌与公文",
      "musical-instruments": "角落乐器与乐谱",
      "blue-ribbon-card-rack": "壁炉下方蓝缎带纸夹",
      "soiled-letter": "纸夹中破旧污损的黑封印来信",
      "mantel-brass-knob": "壁炉架黄铜挂钮",
      "snuffbox-return": "托词取回的黄金鼻烟盒",
      "window-commotion": "窗外人群骚乱记录",
      "blank-cartridge-shot": "空弹火枪声响时间点",
      "facsimile-letter": "备用仿件信封纸样"
    },
    extraSceneObjects: {
      "scene-dupins-library": [
        {
          id: "method-discussion",
          name: "方法论推演笔记",
          inspectPrompt: "翻阅杜宾关于猜数游戏与警方搜查盲点的推演笔记。",
          inspectResult: "杜宾指出，警察厅长官只擅长按自己的思维尺度寻找暗格与夹层，却忽视了真正洞悉警方思维的对手会采取截然相反的藏匿原则。",
          unlocksFactKeys: ["fact-search-principle-wrong", "fact-minister-understands-police"],
          unlocksClueKeys: []
        }
      ]
    },
    sceneObjectBindings: {
      "scene-dupins-library": {
        "prefect-account": {
          facts: ["fact-confidential-case", "fact-letter-stolen", "fact-minister-seen-taking", "fact-letter-must-be-available"],
          clues: ["clue-letter-must-be-at-hand"]
        },
        "memorandum-book": {
          facts: ["fact-letter-must-be-available"],
          clues: ["clue-letter-must-be-at-hand"]
        }
      },
      "scene-royal-boudoir-report": {
        "table-swap": { facts: ["fact-theft-swap-in-boudoir", "fact-victim-honor-risk"] }
      },
      "scene-police-search-ledger": {
        "body-search-note": { facts: ["fact-police-body-search"] },
        "search-map": { facts: ["fact-police-searched-hotel", "fact-search-found-nothing"] },
        "letter-description": { facts: ["fact-original-letter-description"] }
      },
      "scene-minister-salon": {
        "writing-table": { facts: ["fact-dupin-visited-minister"] },
        "blue-ribbon-card-rack": {
          facts: ["fact-card-rack-visible"],
          clues: ["clue-visible-card-rack-letter"]
        },
        "soiled-letter": {
          facts: ["fact-disguised-address", "fact-reversed-folds"],
          clues: ["clue-disguised-address", "clue-reversed-folds"]
        }
      },
      "scene-street-beneath-window": {
        "snuffbox-return": { facts: ["fact-dupin-left-snuffbox"] },
        "blank-cartridge-shot": {
          facts: ["fact-dupin-arranged-distraction"],
          clues: ["clue-street-distraction"]
        }
      }
    },
    promoteFactToUnlocked: [
      "fact-victim-honor-risk",
      "fact-minister-political-pressure",
      "fact-reward-large",
      "fact-dupin-left-snuffbox",
      "fact-dupin-arranged-distraction"
    ],
    clueSceneOverrides: {
      "clue-letter-must-be-at-hand": { sceneKey: "scene-dupins-library", objectId: "prefect-account" },
      "clue-visible-card-rack-letter": { sceneKey: "scene-minister-salon", objectId: "blue-ribbon-card-rack" },
      "clue-disguised-address": { sceneKey: "scene-minister-salon", objectId: "soiled-letter" },
      "clue-reversed-folds": { sceneKey: "scene-minister-salon", objectId: "soiled-letter" },
      "clue-street-distraction": { sceneKey: "scene-street-beneath-window", objectId: "blank-cartridge-shot" }
    },
    revealRulePatches: {
      "reveal-dupin-distraction": { requiresPressureAtLeast: 5 }
    },
    contradictionFactOverrides: {
      "contradiction-distraction-substitution": [
        "fact-dupin-left-snuffbox",
        "fact-dupin-arranged-distraction"
      ]
    },
    questionEnhancements: {
      "question-culprit": {
        requiredConcepts: [["部长", "minister", "d--"]],
        supportingClueKeys: ["clue-theft-witnessed"],
        supportingFactKeys: ["fact-minister-seen-taking"]
      },
      "question-victim": {
        requiredConcepts: [["王室女士", "高贵女士", "royal-lady", "女士"]],
        supportingClueKeys: ["clue-theft-witnessed", "clue-letter-power"],
        supportingFactKeys: ["fact-victim-honor-risk"]
      },
      "question-method": {
        requiredConcepts: [["明处", "纸夹", "翻转", "众目睽睽", "plain sight"]],
        supportingClueKeys: ["clue-visible-card-rack-letter", "clue-reversed-folds"],
        supportingFactKeys: ["fact-card-rack-visible", "fact-reversed-folds"]
      },
      "question-decisive-evidence": {
        requiredConcepts: [["反折", "折痕", "封印", "原信描述", "地址"]],
        supportingClueKeys: ["clue-original-description", "clue-disguised-address", "clue-reversed-folds"],
        supportingFactKeys: ["fact-original-letter-description", "fact-disguised-address", "fact-reversed-folds"]
      },
      "question-motive": {
        requiredConcepts: [["勒索", "政治", "控制", "要挟", "威胁", "leverage", "blackmail"]],
        supportingClueKeys: ["clue-letter-power", "clue-letter-must-be-at-hand"],
        supportingFactKeys: ["fact-letter-power", "fact-minister-political-pressure"]
      },
      "question-recovery": {
        requiredConcepts: [["调包", "替换", "换走", "仿件", "鼻烟盒", "骚乱", "枪声", "facsimile"]],
        supportingClueKeys: ["clue-snuffbox-second-visit", "clue-street-distraction", "clue-facsimile-substitution"],
        supportingFactKeys: ["fact-dupin-left-snuffbox", "fact-dupin-arranged-distraction"]
      }
    }
  }
};

/* ---------------- Migration Helpers ---------------- */

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
}

function normalizeClueTag(raw?: string): ClueTag {
  if (raw === "clue" || raw === "testimony" || raw === "doubt" || raw === "contradiction") {
    return raw;
  }
  return "clue";
}

function normalizeRevealMode(raw?: string): RevealMode {
  if (raw === "direct" || raw === "reluctant" || raw === "evasive" || raw === "partial") {
    return raw;
  }
  return "direct";
}

function resolveFactOrProse(item: string, factTextById: Map<string, string>): string {
  return factTextById.get(item) ?? item;
}

function dedupeStrings(items: string[]): string[] {
  return Array.from(new Set(items.map((s) => s.trim()).filter(Boolean)));
}

function normalizeCompactForOverlap(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\s\u3000·•\-—–'"“”‘’、，,。.;；!！?？()（）]/g, "");
}

function hasOverlapWithSecrets(candidate: string, secrets: string[]): boolean {
  const normCand = normalizeCompactForOverlap(candidate);
  if (normCand.length < 4) return false;
  for (const s of secrets) {
    const clauses = s
      .split(/[，。；！？、：:,.!?\n]+/)
      .map((c) => normalizeCompactForOverlap(c))
      .filter((c) => c.length >= 6);
    const full = normalizeCompactForOverlap(s);
    const spans = clauses.length > 0 ? clauses : full.length >= 4 ? [full] : [];
    if (spans.some((cl) => normCand.includes(cl))) {
      return true;
    }
  }
  return false;
}

function normalizePressureScale(agent: V1Agent): {
  profile: CaseAgentV2["pressureProfile"];
  scaleFactor: number;
} {
  const raw = agent.pressureProfile;
  const rawBase = raw?.baseline ?? 0;
  const rawGuarded = raw?.thresholds?.guarded ?? 3;
  const rawCornered = raw?.thresholds?.cornered ?? 6;
  const rawRules = raw?.increaseRules ?? [];

  const maxDelta = rawRules.reduce((m, r) => Math.max(m, r.delta ?? 0), 0);
  const needsScale = rawBase > 10 || maxDelta > 10 || (rawCornered > 20 && rawCornered < 90);
  const scaleFactor = needsScale ? 10 : 1;

  const scaleVal = (v: number) => Math.round(v / scaleFactor);
  const baseline = Math.min(10, Math.max(0, scaleVal(rawBase)));
  const guarded = Math.max(1, needsScale ? Math.max(baseline + 1, scaleVal(rawGuarded)) : rawGuarded);
  const cornered = Math.max(
    guarded + 1,
    needsScale ? Math.max(guarded + 2, scaleVal(rawCornered)) : rawCornered
  );

  const increaseRules = rawRules.map((r) => ({
    id: r.id,
    topics: dedupeStrings(r.topics ?? []),
    clueKeys: dedupeStrings(r.clueIds ?? []),
    factKeys: dedupeStrings(r.factIds ?? []),
    contradictionKeys: dedupeStrings(r.contradictionIds ?? []),
    delta: Math.min(10, Math.max(1, scaleVal(r.delta))),
    reason: r.reason
  }));

  return {
    profile: {
      baseline,
      thresholds: { guarded, cornered },
      increaseRules
    },
    scaleFactor
  };
}

function migrateCase(slug: CaseSlug, repoRoot: string): CasePackageV2 {
  const dir = path.join(repoRoot, "cases", slug);
  const cfg = EDITORIAL_CONFIGS[slug];

  const manifestV1 = readJson<V1Manifest>(path.join(dir, "manifest.json"));
  const caseJsonV1 = readJson<V1CaseJson>(path.join(dir, "case.json"));
  const chaptersV1 = readJson<V1Chapter[]>(path.join(dir, "story/chapters.json"));
  const actsV1 = readJson<V1Act[]>(path.join(dir, "acts/acts.json"));
  const gatesV1 = readJson<V1Gate[]>(path.join(dir, "acts/gates.json"));
  const factsV1 = readJson<V1Fact[]>(path.join(dir, "facts/facts.json"));
  const cluesV1 = readJson<V1Clue[]>(path.join(dir, "clues/clues.json"));
  const contradictionsV1 = readJson<V1Contradiction[]>(path.join(dir, "contradictions/contradictions.json"));
  const scenesV1 = readJson<V1Scene[]>(path.join(dir, "scenes/scenes.json"));
  const relationshipsV1 = readJson<V1Relationship[]>(path.join(dir, "relationships/relationships.json"));
  const victimsV1 = readJson<V1Victim[]>(path.join(dir, "victims/victims.json"));
  const questionsV1 = readJson<V1AccusationQuestion[]>(path.join(dir, "accusation/questions.json"));
  const truthV1 = readJson<V1Truth>(path.join(dir, "truth/truth.json"));
  const globalCtxV1 = readJson<{ toneRules?: string[] }>(path.join(dir, "agents/global-context.json"));

  const removedAgentKey = cfg.nonNpcCulprit?.removedAgentKey ?? null;
  const promoteUnlockedSet = new Set(cfg.promoteFactToUnlocked ?? []);

  // 1. Facts (filter removed agent from ownerAgentKeys, promote revealable facts to unlocked)
  const facts: CaseFactV2[] = factsV1.map((f) => {
    const visibility: FactVisibility = promoteUnlockedSet.has(f.id) ? "unlocked" : f.visibility;
    return {
      key: f.id,
      text: f.text.normalize("NFC"),
      visibility,
      actKey: f.actId ?? null,
      ownerAgentKeys: dedupeStrings(
        (f.ownerAgentIds ?? []).filter((ak) => ak !== removedAgentKey)
      ),
      relatedClueKeys: dedupeStrings(f.relatedClueIds ?? []),
      keywords: dedupeStrings(f.keywords ?? [])
    };
  });
  const factByKey = new Map(facts.map((f) => [f.key, f]));
  const factTextById = new Map(facts.map((f) => [f.key, f.text]));

  // 2. Chapters (NFC normalized paragraphs + explicit unlockActKey)
  const chapters: CaseChapterV2[] = chaptersV1.map((ch, idx) => {
    const mdPath = path.join(dir, "story", `${ch.id}.md`);
    const bodyMarkdown = fs.readFileSync(mdPath, "utf8").normalize("NFC").replace(/\r\n?/g, "\n").trim();
    const paragraphs = splitIntoNormalizedParagraphs(bodyMarkdown);
    const unlockActKey = cfg.chapterUnlockActByKey[ch.id] ?? null;
    const availableFromStart = unlockActKey === null ? (ch.availableFromStart ?? true) : false;
    return {
      key: ch.id,
      sortOrder: idx,
      title: ch.title.normalize("NFC"),
      subtitle: (ch.subtitle ?? "").normalize("NFC"),
      bodyMarkdown,
      paragraphs,
      availableFromStart,
      unlockActKey
    };
  });

  // 3. Acts (strip zombie entryConditions/exitConditions/visibleClueIds, filter removedAgentKey)
  const acts: CaseActV2[] = actsV1.map((a, idx) => ({
    key: a.id,
    sortOrder: idx,
    title: a.title.normalize("NFC"),
    summary: (a.summary ?? "").normalize("NFC"),
    availableAgentKeys: dedupeStrings(
      (a.availableAgentIds ?? []).filter((ak) => ak !== removedAgentKey)
    ),
    lockedFactKeys: dedupeStrings(a.lockedFactIds ?? []),
    entryBeats: dedupeStrings(a.entryBeats ?? [])
  }));

  // 4. Scenes (convert string[] interactableObjects -> rich SceneInteractableObject[])
  const scenes: CaseSceneV2[] = scenesV1.map((s) => {
    const sceneBindings = cfg.sceneObjectBindings[s.id] ?? {};
    const obsFacts = (s.observableFactIds ?? []).filter((fk) => {
      const f = factByKey.get(fk);
      return f && (f.visibility === "public" || f.visibility === "unlocked");
    });
    const ambient = Array.isArray(s.ambientText)
      ? s.ambientText.join(" ").normalize("NFC")
      : (s.ambientText ?? "").normalize("NFC");

    const objs: SceneInteractableObject[] = (s.interactableObjects ?? []).map((rawObj, objIdx) => {
      const binding = sceneBindings[rawObj];
      const displayName = cfg.objectLabels[rawObj] ?? rawObj;

      // Distribute observable facts across objects if no explicit binding was given
      let unlocksFactKeys: string[] = [];
      if (binding?.facts) {
        unlocksFactKeys = binding.facts.filter((fk) => {
          const f = factByKey.get(fk);
          return f && (f.visibility === "public" || f.visibility === "unlocked");
        });
      } else if (objIdx === 0 && Object.keys(sceneBindings).length === 0) {
        unlocksFactKeys = obsFacts;
      }

      const unlocksClueKeys = dedupeStrings(binding?.clues ?? []);
      const factDescriptions = unlocksFactKeys
        .map((fk) => factTextById.get(fk))
        .filter((t): t is string => Boolean(t));

      const inspectResult =
        binding?.result ??
        (factDescriptions.length > 0
          ? `仔细勘查「${displayName}」后确认：${factDescriptions.join(" ")}`
          : `你仔细查看了「${displayName}」，现场氛围与既有笔录相符：${ambient || s.location}`);

      return {
        id: rawObj,
        name: displayName.normalize("NFC"),
        inspectPrompt: `勘查${s.location}的「${displayName}」`,
        inspectResult: inspectResult.normalize("NFC"),
        unlocksFactKeys: dedupeStrings(unlocksFactKeys),
        unlocksClueKeys
      };
    });

    const extras = cfg.extraSceneObjects?.[s.id] ?? [];
    for (const extra of extras) {
      if (!objs.some((o) => o.id === extra.id)) {
        objs.push(extra);
      }
    }

    return {
      key: s.id,
      actKey: s.actId,
      title: (s.title ?? cfg.sceneTitles[s.id] ?? s.location).normalize("NFC"),
      location: s.location.normalize("NFC"),
      ambientText: ambient,
      illustrationBlobId: null,
      interactableObjects: objs
    };
  });

  // 5. Clues (map v1 unlock -> v2 unlockRule; NEVER map v1 factIds as circular prereqs!)
  const clues: CaseClueV2[] = cluesV1.map((c, idx) => {
    const sceneOverride = cfg.clueSceneOverrides?.[c.id];
    const v1Type = c.unlock?.type;

    let unlockRule: CaseClueV2["unlockRule"];
    if (sceneOverride) {
      unlockRule = {
        trigger: "scene-inspect",
        sceneKey: sceneOverride.sceneKey,
        objectId: sceneOverride.objectId,
        topics: dedupeStrings(c.unlock?.topics ?? []),
        requiresFactKeys: [],
        requiresClueKeys: []
      };
    } else if (v1Type === "story") {
      unlockRule = {
        trigger: "story",
        chapterKey: chapters[0]?.key,
        topics: dedupeStrings(c.unlock?.topics ?? []),
        requiresFactKeys: [],
        requiresClueKeys: []
      };
    } else if (v1Type === "agent-response") {
      const targetAgent =
        c.unlock?.agentId && c.unlock.agentId !== removedAgentKey ? c.unlock.agentId : "general";
      unlockRule = {
        trigger: "agent-response",
        agentKey: targetAgent,
        topics: dedupeStrings(c.unlock?.topics ?? c.unlockHints ?? [c.title]),
        requiresFactKeys: [],
        requiresClueKeys: []
      };
    } else {
      // Fallback: bind to scene if a scene object unlocks this clue, else system with non-truth facts
      const matchingScene = scenes.find((s) =>
        s.interactableObjects.some((o) => o.unlocksClueKeys.includes(c.id))
      );
      if (matchingScene) {
        const matchingObj = matchingScene.interactableObjects.find((o) =>
          o.unlocksClueKeys.includes(c.id)
        );
        unlockRule = {
          trigger: "scene-inspect",
          sceneKey: matchingScene.key,
          objectId: matchingObj?.id,
          topics: dedupeStrings(c.unlock?.topics ?? []),
          requiresFactKeys: [],
          requiresClueKeys: []
        };
      } else {
        unlockRule = {
          trigger: "system",
          topics: dedupeStrings(c.unlock?.topics ?? []),
          requiresFactKeys: (c.unlock?.factIds ?? []).filter((fk) => {
            const f = factByKey.get(fk);
            return f && (f.visibility === "public" || f.visibility === "unlocked");
          }),
          requiresClueKeys: []
        };
      }
    }

    return {
      key: c.id,
      sortOrder: idx,
      title: c.title.normalize("NFC"),
      text: c.text.normalize("NFC"),
      tag: normalizeClueTag(c.tag),
      sourceLabel: (c.source ?? "案件记录").normalize("NFC"),
      unlockHints: dedupeStrings(c.unlockHints ?? []),
      unlockRule
    };
  });

  // 6. Contradictions
  const contradictions: CaseContradictionV2[] = contradictionsV1.map((c) => {
    const overriddenFacts = cfg.contradictionFactOverrides?.[c.id];
    const factKeys = overriddenFacts ?? c.factIds;
    return {
      key: c.id,
      title: (c.title ?? c.description ?? c.id).normalize("NFC"),
      description: (c.description ?? c.summary ?? c.title ?? "").normalize("NFC"),
      factKeys: dedupeStrings(factKeys),
      clueKeys: dedupeStrings(c.clueIds ?? []),
      agentKeys: dedupeStrings((c.agentIds ?? []).filter((ak) => ak !== removedAgentKey))
    };
  });

  // 7. Agents (remove ourang-outang, normalize pressure, split coverStory vs guardrailSecrets)
  const agentFiles = fs
    .readdirSync(path.join(dir, "agents"))
    .filter((f) => f.endsWith(".json") && f !== "global-context.json")
    .sort((a, b) => {
      if (a === "general.json") return -1;
      if (b === "general.json") return 1;
      return a.localeCompare(b);
    });

  const agents: CaseAgentV2[] = [];
  for (const file of agentFiles) {
    const v1 = readJson<V1Agent>(path.join(dir, "agents", file));
    if (v1.id === removedAgentKey) continue;

    const { profile: pressureProfile, scaleFactor } = normalizePressureScale(v1);

    const publicBackground = dedupeStrings(
      (v1.knowledge?.publicFacts ?? [])
        .map((item) => resolveFactOrProse(item, factTextById))
        .filter((text) => {
          // Ensure no truth/private fact accidentally slipped into publicBackground
          const matchedFact = facts.find((f) => f.text === text);
          return !matchedFact || (matchedFact.visibility !== "truth" && matchedFact.visibility !== "private");
        })
    );

    const rawSecrets = dedupeStrings([
      ...(v1.knowledge?.privateFacts ?? []).map((item) => resolveFactOrProse(item, factTextById)),
      ...(v1.boundaries?.hides ?? []).map((item) => resolveFactOrProse(item, factTextById)),
      ...(v1.boundaries?.forbiddenClaims ?? []),
      ...(v1.confessionBoundary ?? []),
      ...(v1.forbiddenClaims ?? [])
    ]);

    const rawCoverCandidates = dedupeStrings([
      ...(v1.boundaries?.liesAbout ?? []).map((item) => {
        const resolved = resolveFactOrProse(item, factTextById);
        return resolved.startsWith("声称") || resolved.startsWith("淡化")
          ? resolved
          : `对外坚持维护关于「${resolved}」的表面说辞。`;
      }),
      ...(v1.knowledge?.beliefs ?? [])
    ]);

    // Filter coverStory to ensure zero overlap with guardrailSecrets & truth
    const truthAndSecrets = [...rawSecrets, truthV1.method, truthV1.motive];
    const coverStory = rawCoverCandidates.filter((c) => !hasOverlapWithSecrets(c, truthAndSecrets));

    const deflectionDirectives = dedupeStrings([
      ...(v1.personality?.evasiveHabits ?? []),
      v1.type === "general"
        ? "当玩家要求直接宣布凶手或提前揭晓谜底时，提醒对方先核对已收集的证词与物证矛盾。"
        : "遇到超出自身所知或涉及敏感指控的追问时，用符合身份的语气回避、辩解或要求对方出示确凿证据。"
    ]);

    const revealRules: CaseAgentV2["revealRules"] = [];
    for (const r of v1.revealRules ?? []) {
      const patch = cfg.revealRulePatches?.[r.id];
      if (patch?.drop) continue;

      const targetFact = factByKey.get(r.factId);
      if (!targetFact || targetFact.visibility === "truth" || targetFact.visibility === "private") {
        continue;
      }

      const rawRequiresClues = dedupeStrings([
        ...(r.requiresClues ?? []),
        ...(r.requiresAllClues ?? [])
      ]);
      const requiresClueKeys = patch?.requiresClueKeys ?? rawRequiresClues;
      const requiresContradictionKeys =
        patch?.requiresContradictionKeys ?? dedupeStrings(r.requiresContradictions ?? []);

      const rawPress = r.requiresPressureAtLeast;
      const requiresPressureAtLeast =
        patch?.requiresPressureAtLeast !== undefined
          ? patch.requiresPressureAtLeast
          : rawPress !== undefined
            ? Math.max(0, Math.round(rawPress / scaleFactor))
            : undefined;

      const requiresActKey =
        patch?.requiresActKey !== undefined
          ? patch.requiresActKey ?? undefined
          : r.requiresAct;

      revealRules.push({
        id: r.id,
        factKey: r.factId,
        requiresTopics: dedupeStrings(r.requiresTopics ?? []),
        requiresClueKeys,
        requiresFactKeys: dedupeStrings(r.requiresFacts ?? []),
        requiresContradictionKeys,
        ...(requiresPressureAtLeast !== undefined ? { requiresPressureAtLeast } : {}),
        ...(requiresActKey ? { requiresActKey } : {}),
        revealMode: normalizeRevealMode(r.revealMode)
      });
    }

    const styleAnchors = dedupeStrings(v1.styleAnchors ?? []);
    if (styleAnchors.length === 0) {
      styleAnchors.push(`作为${v1.name}，我只能说出我亲眼所见的那一部分。`);
    }

    agents.push({
      key: v1.id,
      type: v1.type === "general" || v1.id === "general" ? "general" : "npc",
      sortOrder: agents.length,
      name: v1.name.normalize("NFC"),
      publicRole: v1.role.normalize("NFC"),
      aliases: dedupeStrings(v1.aliases ?? []),
      promptVersion: "agent-runtime/v3",
      lieStrategy: dedupeStrings(v1.lieStrategy ?? []),
      personality: {
        speechStyle: (v1.personality?.speechStyle ?? "克制、合乎时代身份。").normalize("NFC"),
        emotionalBaseline: (v1.personality?.emotionalBaseline ?? "冷静谨慎。").normalize("NFC"),
        stressResponse: (v1.personality?.stressResponse ?? "被追问时会防御性回避。").normalize("NFC"),
        evasiveHabits: dedupeStrings(v1.personality?.evasiveHabits ?? [])
      },
      emotionalArc: {
        calm: (v1.emotionalArc?.calm ?? "语气平稳克制，按表面口径作答。").normalize("NFC"),
        guarded: (v1.emotionalArc?.guarded ?? "提高警惕，措辞谨慎并转移焦点。").normalize("NFC"),
        cornered: (v1.emotionalArc?.cornered ?? "情绪明显动摇，在证据压力下勉强松口部分事实，但绝不直接自白全案真相。").normalize("NFC")
      },
      styleAnchors,
      publicBackground,
      coverStory,
      deflectionDirectives,
      guardrailSecrets: rawSecrets,
      pressureProfile,
      revealRules
    });
  }

  // 8. Act Gates (apply deadlock patches + explicit unlockChapterKey)
  const actGates: CaseActGateV2[] = gatesV1.map((g) => {
    const patch = cfg.gatePatches?.[g.id];
    const removeClues = new Set(patch?.removeClues ?? []);
    const removeFacts = new Set(patch?.removeFacts ?? []);
    const removeContras = new Set(patch?.removeContradictions ?? []);
    const removeScenes = new Set(patch?.removeScenes ?? []);

    return {
      key: g.id,
      fromActKey: g.fromActId,
      toActKey: g.toActId,
      requiredClueKeys: dedupeStrings((g.requiredClueIds ?? []).filter((k) => !removeClues.has(k))),
      requiredFactKeys: dedupeStrings((g.requiredFactIds ?? []).filter((k) => !removeFacts.has(k))),
      requiredContradictionKeys: dedupeStrings(
        (g.requiredContradictionIds ?? []).filter((k) => !removeContras.has(k))
      ),
      requiredNpcInteractions: dedupeStrings(
        (g.requiredNpcInteractions ?? []).filter((k) => k !== removedAgentKey)
      ),
      requiredSceneInteractions: dedupeStrings(
        (g.requiredSceneInteractions ?? []).filter((k) => !removeScenes.has(k))
      ),
      unlockNarrative: g.unlockNarrative.normalize("NFC"),
      unlockChapterKey: cfg.gateUnlockChapterByKey[g.id] ?? null
    };
  });

  // 9. Relationships (filter out removedAgentKey)
  const relationships: CaseRelationshipV2[] = relationshipsV1
    .filter((r) => r.from !== removedAgentKey && r.to !== removedAgentKey)
    .map((r) => ({
      fromAgentKey: r.from,
      toAgentKey: r.to,
      attitude: r.attitude,
      summary: (r.summary ?? "").normalize("NFC"),
      knownFactKeysAboutOther: dedupeStrings(r.knownFactsAboutOther ?? [])
    }));

  // 10. Victims
  const victims: CaseVictimV2[] = victimsV1.map((v) => ({
    key: v.id,
    name: v.name.normalize("NFC"),
    role: (v.role ?? "").normalize("NFC"),
    causeOfDeath: (v.causeOfDeath ?? "").normalize("NFC")
  }));

  // 11. Accusation Questions (fix short answers, enrich requiredConcepts + supporting keys)
  const accusationQuestions: CaseAccusationQuestionV2[] = questionsV1.map((q, idx) => {
    const shortMap = cfg.shortAnswerReplacements?.[q.id] ?? {};
    const cleanedAnswers: string[] = [];
    for (const ans of q.acceptedAnswers) {
      const trimmed = ans.trim();
      if (trimmed in shortMap) {
        cleanedAnswers.push(...shortMap[trimmed]!);
      } else if (trimmed.length >= 2) {
        cleanedAnswers.push(trimmed);
      }
    }

    const enhance = cfg.questionEnhancements?.[q.id];
    return {
      key: q.id,
      sortOrder: idx,
      prompt: q.prompt.normalize("NFC"),
      answerSpec: {
        acceptedAnswers: dedupeStrings(cleanedAnswers),
        requiredConcepts: enhance?.requiredConcepts ?? [],
        rubric: q.explanation.normalize("NFC"),
        supportingClueKeys: enhance?.supportingClueKeys ?? [],
        supportingFactKeys: enhance?.supportingFactKeys ?? []
      },
      explanation: q.explanation.normalize("NFC")
    };
  });

  // 12. Truth
  const isNonNpc = Boolean(cfg.nonNpcCulprit);
  const culpritAgent = !isNonNpc ? agents.find((a) => a.key === truthV1.culprit) : undefined;
  const decisiveEvidenceKeys = cfg.decisiveEvidenceOverride ?? dedupeStrings(truthV1.decisiveEvidence);

  const truth: CasePackageV2["truth"] = {
    culpritKind: isNonNpc ? "non_npc_entity" : "npc",
    culpritAgentKey: isNonNpc ? null : truthV1.culprit,
    culpritEntityName: isNonNpc
      ? cfg.nonNpcCulprit!.culpritEntityName
      : (culpritAgent?.name ?? truthV1.culprit),
    victimKey: truthV1.victim,
    motive: truthV1.motive.normalize("NFC"),
    method: truthV1.method.normalize("NFC"),
    decisiveEvidenceKeys
  };

  // 13. Assemble CasePackageV2
  const cleanSynopsis = (caseJsonV1.storyText ?? cfg.subtitle)
    .replace(/^#{1,6}\s+[^\n]*\n*/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\s*\n+\s*/g, " ")
    .trim()
    .slice(0, 220)
    .normalize("NFC");

  const pkg: CasePackageV2 = {
    manifest: {
      schemaVersion: "case-package/v2",
      slug,
      title: manifestV1.title.normalize("NFC"),
      subtitle: cfg.subtitle.normalize("NFC"),
      synopsis: cleanSynopsis || cfg.subtitle.normalize("NFC"),
      language: manifestV1.language ?? "zh-CN",
      entryActKey: acts[0]!.key,
      entryChapterKey: manifestV1.entryChapterId ?? chapters[0]!.key,
      tags: cfg.tags,
      source: {
        title: manifestV1.source?.title ?? caseJsonV1.source?.title ?? manifestV1.title,
        author: manifestV1.source?.author ?? caseJsonV1.source?.author ?? "Unknown",
        origin: "bundled",
        rightsStatus: cfg.rightsStatus,
        rightsNote:
          manifestV1.source?.rightsNote ??
          caseJsonV1.source?.publicDomainNote ??
          caseJsonV1.source?.rightsNote ??
          ""
      }
    },
    globalContext: {
      era: cfg.era,
      setting: cfg.setting,
      casePremise: (caseJsonV1.storyText ?? cfg.subtitle).normalize("NFC"),
      toneRules: dedupeStrings(globalCtxV1.toneRules ?? caseJsonV1.globalContext?.toneRules ?? []),
      generalKeywords: cfg.tags
    },
    victims,
    acts,
    chapters,
    agents,
    facts,
    clues,
    contradictions,
    scenes,
    relationships,
    actGates,
    accusationQuestions,
    truth
  };

  return pkg;
}

function main(): void {
  const repoRoot = process.cwd();
  const outDir = path.join(repoRoot, "seed", "cases");
  fs.mkdirSync(outDir, { recursive: true });

  let anyFailed = false;

  for (const slug of CASE_SLUGS) {
    const pkg = migrateCase(slug, repoRoot);

    const parsed = casePackageV2Schema.safeParse(pkg);
    if (!parsed.success) {
      console.error(`[migrate:cases] SCHEMA FAIL for ${slug}:`, parsed.error.issues);
      anyFailed = true;
      continue;
    }

    const report = lintCasePackageV2(parsed.data);
    const outPath = path.join(outDir, `${slug}.v2.json`);
    fs.writeFileSync(outPath, JSON.stringify(parsed.data, null, 2) + "\n", "utf8");

    console.log(
      `[migrate:cases] ${slug}: ok=${report.ok} fatals=${report.fatalCount} warnings=${report.warningCount} ` +
        `acts=${parsed.data.acts.length} chapters=${parsed.data.chapters.length} agents=${parsed.data.agents.length} ` +
        `clues=${parsed.data.clues.length} facts=${parsed.data.facts.length} scenes=${parsed.data.scenes.length}`
    );

    if (!report.ok || report.warningCount > 0) {
      for (const issue of report.issues) {
        console.log(`  [${issue.severity.toUpperCase()}] ${issue.code} (${issue.path}): ${issue.message}`);
      }
    }
    if (!report.ok) {
      anyFailed = true;
    }
  }

  if (anyFailed) {
    process.exit(1);
  }
  console.log("[migrate:cases] All 5 cases migrated and validated with 0 fatals.");
}

main();
