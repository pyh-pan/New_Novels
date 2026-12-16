import type {
  CaseVisibility,
  HighlightColor,
  Mood,
  NoteTag,
  RightsStatus
} from "@new-novels/contracts";
import { ApiClientError } from "@new-novels/sdk";

export const MOOD_LABELS: Record<Mood, string> = {
  calm: "镇定",
  guarded: "警惕",
  cornered: "动摇"
};

export const MOOD_PILL_CLASS: Record<Mood, string> = {
  calm: "pill-moss",
  guarded: "pill-brass",
  cornered: "pill-oxide"
};

export const NOTE_TAG_LABELS: Record<NoteTag, string> = {
  comment: "批注",
  clue: "线索",
  testimony: "证词",
  doubt: "疑点",
  contradiction: "矛盾"
};

export const NOTE_TAG_LIST: NoteTag[] = ["comment", "clue", "testimony", "doubt", "contradiction"];

export const HIGHLIGHT_COLORS: Array<{ value: HighlightColor; label: string }> = [
  { value: "amber", label: "琥珀" },
  { value: "sage", label: "苔绿" },
  { value: "crimson", label: "朱砂" },
  { value: "slate", label: "石青" }
];

export const VISIBILITY_LABELS: Record<CaseVisibility, string> = {
  bundled: "内置典藏",
  private: "仅自己可见",
  unlisted: "凭链接可见",
  public: "公开书架"
};

export const RIGHTS_LABELS: Record<RightsStatus, string> = {
  public_domain: "公版作品",
  licensed: "已获授权",
  original: "原创作品",
  needs_review: "待核查版权",
  restricted: "受限"
};

export const DRAFT_STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  validating: "校验中",
  ready: "可发布",
  published: "已发布",
  archived: "已归档"
};

export const DRAFT_ORIGIN_LABELS: Record<string, string> = {
  generated_from_source: "原文改编",
  uploaded_package: "导入案件包",
  forked_version: "派生副本",
  manual: "手动创建"
};

export const REVISION_SOURCE_LABELS: Record<string, string> = {
  initial_import: "初始导入",
  ai_adaptation: "AI 改编",
  manual_edit: "手动编辑",
  copilot_patch: "Copilot 补丁",
  undo_restore: "版本恢复"
};

export const ENTITY_TYPE_LABELS: Record<"clue" | "fact" | "contradiction", string> = {
  clue: "线索",
  fact: "事实",
  contradiction: "矛盾"
};

export function formatApiError(err: unknown, fallback = "操作失败，请稍后重试"): string {
  if (err instanceof ApiClientError) {
    switch (err.code) {
      case "UNAUTHENTICATED":
      case "TOKEN_EXPIRED":
        return "会话已过期，请刷新页面重新登录";
      case "VERSION_CONFLICT":
        return "内容已在其他窗口更新，请刷新后重试";
      case "TURN_IN_PROGRESS":
        return "上一条对话尚未结束，请稍候";
      case "CHAPTER_LOCKED":
        return "该章节尚未解锁，请先推进调查";
      case "AGENT_NOT_AVAILABLE_IN_ACT":
        return "该角色尚未在当前幕登场";
      case "PUBLISH_BLOCKED_BY_VALIDATION":
        return "存在致命校验问题，修复后方可发布";
      case "TEXT_AI_UNAVAILABLE":
        return "当前未启用文本生成服务，请稍后再试";
      case "IMAGE_AI_UNAVAILABLE":
        return "当前未启用封面图像生成服务";
      default:
        return err.message || fallback;
    }
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
}
