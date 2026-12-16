import { useMemo, useState } from "react";
import type {
  CaseVersionBundle,
  ImmutableChapterDto,
  PlayerNoteDto,
  TextHighlightDto
} from "@new-novels/contracts";
import type { ReaderFontSize } from "../lib/prefs";
import { HighlightedText } from "./HighlightedText";
import { LockIcon } from "./Icons";

interface StoryReaderPaneProps {
  bundle: CaseVersionBundle;
  currentChapterKey: string;
  chapter: ImmutableChapterDto | null;
  loadingChapter: boolean;
  unlockedChapterKeys: string[];
  fontSize: ReaderFontSize;
  highlights: readonly TextHighlightDto[];
  notesById: ReadonlyMap<string, PlayerNoteDto>;
  onSelectChapter: (chapterKey: string) => void;
  onHighlightClick?: (highlight: TextHighlightDto, note: PlayerNoteDto | null) => void;
}

export function StoryReaderPane({
  bundle,
  currentChapterKey,
  chapter,
  loadingChapter,
  unlockedChapterKeys,
  fontSize,
  highlights,
  notesById,
  onSelectChapter,
  onHighlightClick
}: StoryReaderPaneProps) {
  const [showFloatingNav, setShowFloatingNav] = useState(true);

  const unlockedSet = useMemo(() => new Set(unlockedChapterKeys), [unlockedChapterKeys]);
  const sortedOutline = useMemo(
    () => [...bundle.chapterOutline].sort((a, b) => a.sortOrder - b.sortOrder),
    [bundle.chapterOutline]
  );

  const currentIdx = sortedOutline.findIndex((ch) => ch.key === currentChapterKey);
  const prevChapter = currentIdx > 0 ? sortedOutline[currentIdx - 1] ?? null : null;
  const nextChapter = currentIdx >= 0 && currentIdx < sortedOutline.length - 1 ? sortedOutline[currentIdx + 1] ?? null : null;

  const canGoPrev = prevChapter !== null && unlockedSet.has(prevChapter.key);
  const canGoNext = nextChapter !== null && unlockedSet.has(nextChapter.key);

  const sortedParagraphs = useMemo(
    () => (chapter ? [...chapter.paragraphs].sort((a, b) => a.index - b.index) : []),
    [chapter]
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

  return (
    <section
      className="workspace-pane reader-pane"
      aria-label="故事阅读区"
      onClick={() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) {
          setShowFloatingNav(true);
        }
      }}
    >
      <div className="reader-inner">
        {showFloatingNav && sortedOutline.length > 1 && (
          <nav className="reader-floating-strip" aria-label="章节切换栏">
            <div className="chapter-pill-list">
              {sortedOutline.map((item) => {
                const isUnlocked = unlockedSet.has(item.key);
                const isCurrent = item.key === currentChapterKey;
                const pillLabel =
                  (duplicateTitleSet.has(item.title) || item.title === bundle.title) &&
                  item.subtitle.trim().length > 0
                    ? item.subtitle
                    : item.title;
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={`chapter-pill-btn ${isCurrent ? "is-current" : ""} ${
                      !isUnlocked ? "is-locked" : ""
                    }`}
                    disabled={!isUnlocked}
                    title={isUnlocked ? pillLabel : "随调查推进解锁"}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (isUnlocked && !isCurrent) {
                        onSelectChapter(item.key);
                      }
                    }}
                  >
                    {!isUnlocked && <LockIcon small />}
                    <span>{pillLabel}</span>
                  </button>
                );
              })}
            </div>
          </nav>
        )}

        <p className="reader-kicker">
          {bundle.sourceTitle} · {bundle.sourceAuthor}
        </p>

        {loadingChapter && !chapter ? (
          <div style={{ padding: "40px 0" }} className="muted">
            正在载入章节正文…
          </div>
        ) : chapter ? (
          <>
            <h1 className="reader-title">{chapter.title}</h1>
            {chapter.subtitle && <p className="reader-subtitle">{chapter.subtitle}</p>}

            <article className={`reader-chapter-body font-${fontSize}`}>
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
                  onHighlightClick={onHighlightClick}
                />
              ))}
            </article>

            <nav className="reader-chapter-nav" aria-label="前后章节导航">
              <button
                type="button"
                className="btn"
                disabled={!canGoPrev}
                onClick={() => prevChapter && canGoPrev && onSelectChapter(prevChapter.key)}
              >
                前一章
              </button>
              <span className="muted" style={{ fontSize: 12 }}>
                {currentIdx >= 0 ? `第 ${currentIdx + 1} / ${sortedOutline.length} 章` : ""}
              </span>
              <button
                type="button"
                className="btn"
                disabled={!canGoNext}
                title={nextChapter && !canGoNext ? "推进调查后解锁下一章" : undefined}
                onClick={() => nextChapter && canGoNext && onSelectChapter(nextChapter.key)}
              >
                {nextChapter && !canGoNext ? "下一章（待解锁）" : "后一章"}
              </button>
            </nav>
          </>
        ) : (
          <p className="muted">暂无可阅读章节。</p>
        )}
      </div>
    </section>
  );
}
