import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type {
  CaseVersionBundle,
  ImmutableChapterDto,
  PlayerNoteDto,
  TextHighlightDto
} from "@new-novels/contracts";
import type { ReaderFontSize } from "../lib/prefs";
import { HighlightedText } from "./HighlightedText";
import { ArrowLeftIcon, ArrowRightIcon, LockIcon } from "./Icons";

export interface JumpStoryHighlightRequest {
  chapterKey: string;
  highlightId: string | null;
  paragraphIndex?: number;
  nonce: number;
}

export interface StoryReaderPaneProps {
  bundle: CaseVersionBundle;
  saveId: string;
  saveStatus: "active" | "solved" | "abandoned";
  currentChapterKey: string;
  chapter: ImmutableChapterDto | null;
  loadingChapter: boolean;
  unlockedChapterKeys: string[];
  fontSize: ReaderFontSize;
  highlights: readonly TextHighlightDto[];
  notesById: ReadonlyMap<string, PlayerNoteDto>;
  jumpHighlightRequest?: JumpStoryHighlightRequest | null;
  onSelectChapter: (chapterKey: string) => void;
  onHighlightClick?: (highlight: TextHighlightDto, note: PlayerNoteDto | null) => void;
  onScrollProgress?: (pct: number) => void;
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function formatUnlockActLabel(
  bundle: CaseVersionBundle,
  unlockActKey: string | null
): string {
  if (!unlockActKey) return "随调查推进解锁";
  const act = bundle.acts.find((a) => a.key === unlockActKey);
  if (!act) return "随调查推进解锁";
  const prefix = act.title.split("·")[0]?.trim() || act.title.trim();
  return `${prefix}解锁`;
}

export function StoryReaderPane({
  bundle,
  saveId,
  saveStatus,
  currentChapterKey,
  chapter,
  loadingChapter,
  unlockedChapterKeys,
  fontSize,
  highlights,
  notesById,
  jumpHighlightRequest = null,
  onSelectChapter,
  onHighlightClick,
  onScrollProgress
}: StoryReaderPaneProps) {
  const paneRef = useRef<HTMLElement | null>(null);
  const prevChapterKeyRef = useRef<string>(currentChapterKey);
  const handledJumpNonceRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const [flashingHighlightId, setFlashingHighlightId] = useState<string | null>(null);

  const unlockedSet = useMemo(() => new Set(unlockedChapterKeys), [unlockedChapterKeys]);
  const sortedOutline = useMemo(
    () => [...bundle.chapterOutline].sort((a, b) => a.sortOrder - b.sortOrder),
    [bundle.chapterOutline]
  );

  const duplicateTitleSet = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of sortedOutline) {
      counts.set(item.title, (counts.get(item.title) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [title, count] of counts.entries()) {
      if (count > 1) dups.add(title);
    }
    return dups;
  }, [sortedOutline]);

  const getOutlineLabel = useCallback(
    (item: CaseVersionBundle["chapterOutline"][number]): string => {
      if (
        (duplicateTitleSet.has(item.title) || item.title === bundle.title) &&
        item.subtitle.trim().length > 0
      ) {
        return item.subtitle.trim();
      }
      return item.title;
    },
    [duplicateTitleSet, bundle.title]
  );

  const currentIdx = sortedOutline.findIndex((ch) => ch.key === currentChapterKey);
  const prevChapter = currentIdx > 0 ? (sortedOutline[currentIdx - 1] ?? null) : null;
  const nextChapter =
    currentIdx >= 0 && currentIdx < sortedOutline.length - 1
      ? (sortedOutline[currentIdx + 1] ?? null)
      : null;

  const canGoPrev = prevChapter !== null && unlockedSet.has(prevChapter.key);
  const canGoNext = nextChapter !== null && unlockedSet.has(nextChapter.key);

  const sortedParagraphs = useMemo(
    () => (chapter ? [...chapter.paragraphs].sort((a, b) => a.index - b.index) : []),
    [chapter]
  );

  const reportScrollProgress = useCallback(() => {
    const el = paneRef.current;
    if (!el || !onScrollProgress) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 4) {
      onScrollProgress(100);
      return;
    }
    const pct = Math.min(100, Math.max(4, Math.round((el.scrollTop / maxScroll) * 100)));
    onScrollProgress(pct);
  }, [onScrollProgress]);

  // Clear flash timer on unmount
  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  // Reset scroll to top on chapter switch UNLESS a highlight jump targets this chapter
  useEffect(() => {
    const chapterChanged = prevChapterKeyRef.current !== currentChapterKey;
    prevChapterKeyRef.current = currentChapterKey;
    if (!chapterChanged) return;

    const hasPendingJumpForChapter =
      jumpHighlightRequest !== null &&
      jumpHighlightRequest.chapterKey === currentChapterKey &&
      handledJumpNonceRef.current !== jumpHighlightRequest.nonce;

    if (!hasPendingJumpForChapter && paneRef.current) {
      paneRef.current.scrollTop = 0;
      onScrollProgress?.(6);
    }
  }, [currentChapterKey, jumpHighlightRequest, onScrollProgress]);

  // Recompute scroll progress after chapter content loads
  useEffect(() => {
    if (!chapter) return;
    const raf = window.requestAnimationFrame(() => {
      reportScrollProgress();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [chapter?.key, sortedParagraphs.length, fontSize, reportScrollProgress]);

  // Handle jump-to-highlight request once the target chapter is rendered
  useEffect(() => {
    if (!jumpHighlightRequest) return;
    if (handledJumpNonceRef.current === jumpHighlightRequest.nonce) return;
    if (!chapter || chapter.key !== jumpHighlightRequest.chapterKey) return;

    handledJumpNonceRef.current = jumpHighlightRequest.nonce;

    const raf = window.requestAnimationFrame(() => {
      const container = paneRef.current;
      if (!container) return;

      let targetEl: HTMLElement | null = null;
      if (jumpHighlightRequest.highlightId) {
        targetEl = container.querySelector<HTMLElement>(
          `mark[data-highlight-id="${escapeAttrValue(jumpHighlightRequest.highlightId)}"]`
        );
      }
      if (!targetEl && jumpHighlightRequest.paragraphIndex !== undefined) {
        targetEl = container.querySelector<HTMLElement>(
          `p[data-anchor-target-type="chapter"][data-paragraph-index="${jumpHighlightRequest.paragraphIndex}"]`
        );
      }

      if (targetEl && typeof targetEl.scrollIntoView === "function") {
        targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }

      if (jumpHighlightRequest.highlightId) {
        if (flashTimerRef.current !== null) {
          window.clearTimeout(flashTimerRef.current);
        }
        setFlashingHighlightId(jumpHighlightRequest.highlightId);
        flashTimerRef.current = window.setTimeout(() => {
          flashTimerRef.current = null;
          setFlashingHighlightId(null);
        }, 1450);
      }
    });

    return () => window.cancelAnimationFrame(raf);
  }, [jumpHighlightRequest, chapter]);

  const readMinutes = chapter ? Math.max(1, Math.round(chapter.charCount / 400)) : 1;
  const distinctSubtitle = useMemo(() => {
    if (!chapter) return "";
    const chSub = chapter.subtitle.trim();
    if (chSub && chSub !== chapter.title.trim()) return chSub;
    const bundleSub = bundle.subtitle.trim();
    if (bundleSub && bundleSub !== chapter.title.trim()) return bundleSub;
    return "";
  }, [chapter, bundle.subtitle]);

  const accuseHref = `/cases/${encodeURIComponent(bundle.caseId)}/accuse?saveId=${encodeURIComponent(saveId)}`;

  return (
    <section
      ref={paneRef}
      id="reader-pane"
      className="reader-pane"
      aria-label="故事正文阅读区"
      onScroll={reportScrollProgress}
    >
      <div className="reader-inner">
        <p className="reader-kicker">
          {bundle.sourceTitle} · {bundle.sourceAuthor}
        </p>

        {loadingChapter && !chapter ? (
          <div style={{ paddingTop: 12 }} aria-busy="true" aria-label="正在载入章节正文">
            <span className="skeleton-line skeleton-line-lg" style={{ width: "56%" }} />
            <span
              className="skeleton-line skeleton-line-sm"
              style={{ width: "36%", marginTop: 12 }}
            />
            <div className="chapter-fleuron" aria-hidden="true">
              <span>✦</span>
            </div>
            <span className="skeleton-line" style={{ width: "96%" }} />
            <span className="skeleton-line" style={{ width: "92%" }} />
            <span className="skeleton-line" style={{ width: "84%" }} />
            <span className="skeleton-line" style={{ width: "95%", marginTop: 22 }} />
            <span className="skeleton-line" style={{ width: "88%" }} />
            <span className="skeleton-line" style={{ width: "70%" }} />
          </div>
        ) : chapter ? (
          <>
            <h1 className="reader-title">{chapter.title}</h1>
            <p className="reader-subtitle">
              {distinctSubtitle
                ? `${distinctSubtitle} · 预计阅读 ${readMinutes} 分钟`
                : `预计阅读 ${readMinutes} 分钟`}
            </p>
            <div className="chapter-fleuron" aria-hidden="true">
              <span>✦</span>
            </div>

            <article id="reader-prose" className={`reader-prose font-${fontSize}`}>
              {sortedParagraphs.map((para) => (
                <HighlightedText
                  key={`${chapter.key}-${para.index}`}
                  text={para.text}
                  targetType="chapter"
                  targetId={chapter.key}
                  paragraphIndex={para.index}
                  sourceLabel={`${bundle.title} · ${chapter.title}`}
                  highlights={highlights}
                  notesById={notesById}
                  flashingHighlightId={flashingHighlightId}
                  onHighlightClick={onHighlightClick}
                />
              ))}
            </article>

            <nav className="reader-chapter-footer" aria-label="章节翻页">
              {prevChapter && canGoPrev ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => onSelectChapter(prevChapter.key)}
                >
                  <ArrowLeftIcon size={14} />
                  <span>上一章：{getOutlineLabel(prevChapter)}</span>
                </button>
              ) : (
                <span />
              )}

              <span className="tnum" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                {currentIdx >= 0 ? `第 ${currentIdx + 1} / ${sortedOutline.length} 章` : ""}
              </span>

              {nextChapter ? (
                canGoNext ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onSelectChapter(nextChapter.key)}
                  >
                    <span>下一章：{getOutlineLabel(nextChapter)}</span>
                    <ArrowRightIcon size={14} />
                  </button>
                ) : (
                  <span
                    className="meta-dot"
                    title="推进调查解锁下一幕后自动开放"
                  >
                    <LockIcon size={12} />
                    <span>{formatUnlockActLabel(bundle, nextChapter.unlockActKey)}</span>
                  </span>
                )
              ) : (
                <Link to={accuseHref} className="btn btn-primary">
                  <span>{saveStatus === "solved" ? "查看结案复盘" : "前往最终指认"}</span>
                  <ArrowRightIcon size={14} />
                </Link>
              )}
            </nav>
          </>
        ) : (
          <p className="muted">暂无可阅读章节。</p>
        )}
      </div>
    </section>
  );
}
