import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { CaseShelfSummary } from "@new-novels/contracts";
import { BookJacket } from "../components/BookJacket";
import { ConfirmDialog } from "../components/ConfirmDialog";
import {
  ArrowRightIcon,
  CheckIcon,
  CloseIcon,
  FeatherIcon,
  RotateCcwIcon,
  SearchIcon
} from "../components/Icons";
import { UserIdentityPill } from "../components/UserIdentityPill";
import { useAppContext } from "../context/AppContext";
import { formatShortDate } from "../lib/format";
import { formatApiError, VISIBILITY_LABELS } from "../lib/labels";

type ShelfStatusFilter = "all" | "active" | "unread" | "solved";

const STATUS_TABS: ReadonlyArray<{ key: ShelfStatusFilter; label: string }> = [
  { key: "all", label: "全部案卷" },
  { key: "active", label: "进行中" },
  { key: "unread", label: "未开卷" },
  { key: "solved", label: "已破案" }
];

function formatLastPlayedLabel(iso: string | null | undefined): string {
  if (!iso) return "最近阅读";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "最近阅读";
  const diffMs = Date.now() - ts;
  if (diffMs < 60_000) return "刚刚阅读";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "昨天";
  if (days < 7) return `${days} 天前`;
  return formatShortDate(iso);
}

function computeProgressPct(discovered: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((discovered / total) * 100)));
}

function buildCasePlayHref(item: CaseShelfSummary): string {
  const activeSave = item.myActiveSave;
  return activeSave
    ? `/cases/${encodeURIComponent(item.caseId)}?saveId=${encodeURIComponent(activeSave.saveId)}`
    : `/cases/${encodeURIComponent(item.caseId)}`;
}

function ShelfLoadingSkeleton() {
  return (
    <div role="status" aria-label="正在整理书架卷宗">
      <div
        className="skeleton-card"
        style={{
          display: "grid",
          gridTemplateColumns: "146px minmax(0, 1fr)",
          gap: 24,
          alignItems: "center",
          marginBottom: 28
        }}
      >
        <div
          className="skeleton-line"
          style={{ width: "100%", height: "auto", aspectRatio: "3 / 4", borderRadius: 10 }}
        />
        <div>
          <span className="skeleton-line skeleton-line-sm" style={{ width: "26%" }} />
          <span className="skeleton-line skeleton-line-lg" style={{ width: "52%" }} />
          <span className="skeleton-line" style={{ width: "74%" }} />
          <span className="skeleton-line skeleton-line-sm" style={{ width: "44%" }} />
        </div>
      </div>

      <div className="shelf-grid">
        {[0, 1, 2].map((idx) => (
          <div
            key={idx}
            className="skeleton-card"
            style={{
              display: "grid",
              gridTemplateColumns: "128px minmax(0, 1fr)",
              gap: 16
            }}
          >
            <div
              className="skeleton-line"
              style={{ width: "100%", height: "auto", aspectRatio: "3 / 4", borderRadius: 10 }}
            />
            <div>
              <span className="skeleton-line skeleton-line-lg" style={{ width: "78%" }} />
              <span className="skeleton-line skeleton-line-sm" style={{ width: "48%" }} />
              <span className="skeleton-line" style={{ width: "95%" }} />
              <span className="skeleton-line" style={{ width: "82%" }} />
              <span className="skeleton-line skeleton-line-sm" style={{ width: "60%" }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function CaseLibraryPage() {
  const { client, session, pushToast } = useAppContext();
  const navigate = useNavigate();

  const [cases, setCases] = useState<CaseShelfSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ShelfStatusFilter>("all");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [restartTarget, setRestartTarget] = useState<CaseShelfSummary | null>(null);
  const [restarting, setRestarting] = useState(false);

  const loadCases = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await client.listCases();
      setCases(res.data);
    } catch (err) {
      setError(formatApiError(err, "加载故事书架失败"));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void loadCases();
  }, [loadCases]);

  const activeHero = useMemo(() => {
    const activeCases = cases.filter((c) => c.myActiveSave?.status === "active");
    if (activeCases.length === 0) return null;
    return [...activeCases].sort((a, b) => {
      const ta = Date.parse(a.myActiveSave?.lastPlayedAt ?? "") || 0;
      const tb = Date.parse(b.myActiveSave?.lastPlayedAt ?? "") || 0;
      return tb - ta;
    })[0] ?? null;
  }, [cases]);

  const allTags = useMemo(() => {
    const unique = new Set<string>();
    for (const item of cases) {
      for (const tag of item.tags) {
        const cleaned = tag.trim();
        if (cleaned) unique.add(cleaned);
      }
    }
    return Array.from(unique);
  }, [cases]);

  const filteredCases = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cases.filter((item) => {
      const save = item.myActiveSave;
      if (statusFilter === "active" && save?.status !== "active") return false;
      if (statusFilter === "solved" && save?.status !== "solved") return false;
      if (statusFilter === "unread" && save && save.status !== "abandoned") return false;
      if (activeTag && !item.tags.includes(activeTag)) return false;
      if (q) {
        const hay = `${item.title} ${item.subtitle} ${item.sourceTitle} ${item.sourceAuthor} ${item.synopsis} ${item.tags.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [cases, statusFilter, activeTag, query]);

  const hasActiveFilter = statusFilter !== "all" || activeTag !== null || query.trim().length > 0;

  const resolveCoverUrl = useCallback(
    (blobId: string | null) =>
      blobId ? client.resolveUrl(`api/v1/blobs/${encodeURIComponent(blobId)}`) : null,
    [client]
  );

  const handleConfirmRestart = async () => {
    if (!restartTarget) return;
    setRestarting(true);
    try {
      const res = await client.createOrResumeSave({
        caseId: restartTarget.caseId,
        slotMode: "new_replay"
      });
      const targetId = restartTarget.caseId;
      setRestartTarget(null);
      navigate(
        `/cases/${encodeURIComponent(targetId)}?saveId=${encodeURIComponent(res.data.saveId)}`
      );
    } catch (err) {
      pushToast(formatApiError(err, "新建调查存档失败"), "error");
    } finally {
      setRestarting(false);
    }
  };

  const resetFilters = () => {
    setStatusFilter("all");
    setActiveTag(null);
    setQuery("");
  };

  const heroSave = activeHero?.myActiveSave ?? null;
  const heroPct = heroSave
    ? computeProgressPct(heroSave.discoveredCluesCount, heroSave.totalCluesCount)
    : 0;

  return (
    <div className="shelf-shell">
      <header className="masthead">
        <Link to="/" className="brand-lockup">
          <span className="brand-wordmark">New Novels</span>
          <span className="brand-sub">交互式推理小说书房</span>
        </Link>
        <div className="masthead-right">
          {session?.capabilities.studioEnabled && (
            <Link to="/studio" className="btn btn-ghost">
              <FeatherIcon size={15} />
              <span>创作者 Studio</span>
            </Link>
          )}
          {session && <UserIdentityPill user={session.user} />}
        </div>
      </header>

      <main className="shelf-main">
        {loading && <ShelfLoadingSkeleton />}

        {!loading && error && (
          <div className="shelf-empty" role="alert">
            <p style={{ marginTop: 0 }}>{error}</p>
            <button type="button" className="btn btn-primary" onClick={() => void loadCases()}>
              重试加载
            </button>
          </div>
        )}

        {!loading && !error && (
          <>
            {activeHero && heroSave && (
              <section
                className="resume-hero"
                aria-label="书桌在读案卷"
                onClick={() => navigate(buildCasePlayHref(activeHero))}
              >
                <BookJacket
                  title={activeHero.title}
                  sourceTitle={activeHero.sourceTitle}
                  sourceAuthor={activeHero.sourceAuthor}
                  slug={activeHero.slug}
                  tags={activeHero.tags}
                  actsCount={activeHero.stats.acts}
                  editionLabel={VISIBILITY_LABELS[activeHero.visibility] ?? "案卷档案"}
                  coverUrl={resolveCoverUrl(activeHero.coverBlobId)}
                />
                <div>
                  <div className="resume-hero-kicker">
                    <span>书桌在读案卷</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatLastPlayedLabel(heroSave.lastPlayedAt)}</span>
                  </div>
                  <h1 className="resume-hero-title">{activeHero.title}</h1>
                  <p className="resume-hero-sub">
                    {activeHero.subtitle || activeHero.synopsis}
                  </p>
                  <div
                    className="progress-track"
                    role="progressbar"
                    aria-valuenow={heroPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="线索查明进度"
                  >
                    <div className="progress-fill" style={{ width: `${heroPct}%` }} />
                  </div>
                  <div className="resume-meta-row tnum">
                    <span>存档 #{heroSave.slotNo}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      已发现 {heroSave.discoveredCluesCount} / {heroSave.totalCluesCount} 条线索
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>预计 {activeHero.stats.estimatedMinutes} 分钟</span>
                  </div>
                </div>
                <div className="resume-hero-cta">
                  <button
                    type="button"
                    className="btn btn-primary btn-lg"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      navigate(buildCasePlayHref(activeHero));
                    }}
                  >
                    <span>继续调查</span>
                    <ArrowRightIcon size={15} />
                  </button>
                </div>
              </section>
            )}

            <div className="shelf-toolbar">
              <div className="shelf-filters-left">
                <div className="seg-tabs" role="tablist" aria-label="案件进度筛选">
                  {STATUS_TABS.map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={statusFilter === tab.key}
                      className={`seg-tab ${statusFilter === tab.key ? "is-active" : ""}`}
                      onClick={() => setStatusFilter(tab.key)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="shelf-search-wrap">
                <SearchIcon size={15} />
                <input
                  className="shelf-search-input"
                  type="text"
                  aria-label="检索书架案件"
                  placeholder="搜索书名、原著作者或标签…"
                  value={query}
                  onChange={(ev) => setQuery(ev.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm shelf-search-clear"
                    aria-label="清空搜索"
                    onClick={() => setQuery("")}
                  >
                    <CloseIcon size={14} />
                  </button>
                )}
              </div>
            </div>

            {allTags.length > 0 && (
              <div className="tag-chip-row" aria-label="标签筛选">
                {allTags.map((tag) => {
                  const selected = activeTag === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      className={`tag-chip ${selected ? "is-active" : ""}`}
                      aria-pressed={selected}
                      onClick={() => setActiveTag((prev) => (prev === tag ? null : tag))}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
            )}

            {filteredCases.length === 0 ? (
              <div className="shelf-empty">
                <p style={{ marginTop: 0 }}>
                  {hasActiveFilter ? "没有找到符合当前筛选条件的案件卷宗。" : "书架暂无可阅读案件。"}
                </p>
                {hasActiveFilter ? (
                  <button type="button" className="btn" onClick={resetFilters}>
                    重置筛选条件
                  </button>
                ) : (
                  session?.capabilities.studioEnabled && (
                    <Link to="/studio" className="btn btn-primary">
                      前往 Studio 导入或改编案件
                    </Link>
                  )
                )}
              </div>
            ) : (
              <section className="shelf-grid" aria-label="推理案卷列表">
                {filteredCases.map((item) => {
                  const save = item.myActiveSave;
                  const pct = save
                    ? computeProgressPct(save.discoveredCluesCount, save.totalCluesCount)
                    : 0;
                  const playHref = buildCasePlayHref(item);
                  const actionLabel =
                    save?.status === "solved"
                      ? "重温案卷"
                      : save?.status === "active"
                        ? "继续阅读"
                        : "翻开案卷";

                  return (
                    <article
                      key={item.caseId}
                      className="case-dossier-card"
                      onClick={() => navigate(playHref)}
                    >
                      <BookJacket
                        title={item.title}
                        sourceTitle={item.sourceTitle}
                        sourceAuthor={item.sourceAuthor}
                        slug={item.slug}
                        tags={item.tags}
                        actsCount={item.stats.acts}
                        editionLabel={VISIBILITY_LABELS[item.visibility] ?? "案卷档案"}
                        coverUrl={resolveCoverUrl(item.coverBlobId)}
                      />

                      <div className="case-card-body">
                        <div className="case-card-toprow">
                          <div style={{ minWidth: 0 }}>
                            <h2 className="case-card-subtitle">
                              {item.subtitle || item.title}
                            </h2>
                            <p className="case-card-era">{item.sourceAuthor}</p>
                          </div>
                          {save && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              style={{ flexShrink: 0 }}
                              aria-label={`重新开始《${item.title}》`}
                              title="开启新存档重新调查"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setRestartTarget(item);
                              }}
                            >
                              <RotateCcwIcon size={12} />
                              <span>重开</span>
                            </button>
                          )}
                        </div>

                        {item.synopsis && <p className="case-card-synopsis">{item.synopsis}</p>}

                        <div className="case-card-footer">
                          {save && (
                            <div className="progress-track" style={{ width: "100%" }}>
                              <div className="progress-fill" style={{ width: `${pct}%` }} />
                            </div>
                          )}

                          <div className="case-card-stats tnum">
                            <span>
                              {item.stats.chapters} 章 · {item.stats.agents} 位人物 · 约{" "}
                              {item.stats.estimatedMinutes} 分钟
                            </span>
                          </div>

                          <div className="case-card-action-row">
                            {!save || save.status === "abandoned" ? (
                              <span className="meta-dot">未开卷</span>
                            ) : save.status === "solved" ? (
                              <span className="stamp stamp-moss">
                                <CheckIcon size={12} />
                                已破案
                              </span>
                            ) : (
                              <span className="stamp stamp-brass tnum">
                                调查中 · {save.discoveredCluesCount}/{save.totalCluesCount}
                              </span>
                            )}

                            <Link
                              to={playHref}
                              onClick={(ev) => ev.stopPropagation()}
                              style={{
                                fontSize: 12.5,
                                fontWeight: 500,
                                color: "var(--accent)",
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4
                              }}
                            >
                              <span>{actionLabel}</span>
                              <ArrowRightIcon size={13} />
                            </Link>
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </section>
            )}
          </>
        )}
      </main>

      <ConfirmDialog
        open={restartTarget !== null}
        title="开启新的调查存档"
        description={
          restartTarget ? (
            <>
              将为《<strong>{restartTarget.title}</strong>
              》创建一个全新的调查存档（不影响你之前的历史记录），从第一幕重新开始调查。是否继续？
            </>
          ) : null
        }
        confirmLabel="重新开始"
        variant="normal"
        busy={restarting}
        onCancel={() => setRestartTarget(null)}
        onConfirm={handleConfirmRestart}
      />
    </div>
  );
}
