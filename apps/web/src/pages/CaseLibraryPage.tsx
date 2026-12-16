import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { CaseShelfSummary } from "@new-novels/contracts";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FeatherIcon, RefreshIcon, SearchIcon } from "../components/Icons";
import { UserIdentityPill } from "../components/UserIdentityPill";
import { useAppContext } from "../context/AppContext";
import { formatApiError, VISIBILITY_LABELS } from "../lib/labels";

function CaseCover({
  item,
  coverUrl
}: {
  item: CaseShelfSummary;
  coverUrl: string | null;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div className="case-cover-frame">
      {coverUrl && !imgFailed ? (
        <img
          className="case-cover-img"
          src={coverUrl}
          alt={`${item.title} 封面`}
          onError={() => setImgFailed(true)}
        />
      ) : (
        <div className="case-cover-typographic">
          <div className="cover-kicker">
            <span>{VISIBILITY_LABELS[item.visibility]}</span>
            <span>{item.stats.acts} 幕</span>
          </div>
          <div>
            <div className="cover-rule" />
            <h3 className="cover-title">{item.title}</h3>
            <p className="cover-author">
              {item.sourceTitle} · {item.sourceAuthor}
            </p>
          </div>
        </div>
      )}
      {item.myActiveSave && (
        <span
          className={`pill case-cover-badge ${
            item.myActiveSave.status === "solved" ? "pill-moss" : "pill-brass"
          }`}
        >
          {item.myActiveSave.status === "solved"
            ? "已破案"
            : `存档 #${item.myActiveSave.slotNo}`}
        </span>
      )}
    </div>
  );
}

export function CaseLibraryPage() {
  const { client, session, pushToast } = useAppContext();
  const navigate = useNavigate();

  const [cases, setCases] = useState<CaseShelfSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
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

  const filteredCases = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cases;
    return cases.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.sourceTitle.toLowerCase().includes(q) ||
        c.sourceAuthor.toLowerCase().includes(q) ||
        c.synopsis.toLowerCase().includes(q) ||
        c.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [cases, query]);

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
      navigate(`/cases/${encodeURIComponent(targetId)}?saveId=${encodeURIComponent(res.data.saveId)}`);
    } catch (err) {
      pushToast(formatApiError(err, "新建调查存档失败"), "error");
    } finally {
      setRestarting(false);
    }
  };

  return (
    <div className="library-page">
      <header className="library-masthead">
        <div className="library-masthead-inner">
          <Link to="/" className="brand-mark">
            <span className="brand-title">New Novels</span>
            <span className="brand-subtitle">交互式推理小说书架</span>
          </Link>
          <div className="masthead-actions">
            {session?.capabilities.studioEnabled && (
              <Link to="/studio" className="btn btn-sm">
                <FeatherIcon small />
                创作者 Studio
              </Link>
            )}
            {session && <UserIdentityPill user={session.user} />}
          </div>
        </div>
      </header>

      <main className="library-main">
        <section className="library-intro">
          <div>
            <h1>故事书架</h1>
            <p>翻开一卷推理中篇，与登场人物自由对话、勘查现场、记录笔记并揭开真相。</p>
          </div>
          <div className="library-search-bar">
            <div className="library-search-input">
              <SearchIcon small />
              <input
                type="search"
                aria-label="检索书架案件"
                placeholder="搜索书名、原著作者或标签…"
                value={query}
                onChange={(ev) => setQuery(ev.target.value)}
              />
            </div>
          </div>
        </section>

        {loading && (
          <div className="shelf-empty" role="status">
            正在整理书架卷宗…
          </div>
        )}

        {!loading && error && (
          <div className="shelf-empty" role="alert">
            <p style={{ marginTop: 0 }}>{error}</p>
            <button type="button" className="btn btn-primary" onClick={() => void loadCases()}>
              重试加载
            </button>
          </div>
        )}

        {!loading && !error && filteredCases.length === 0 && (
          <div className="shelf-empty">
            <p style={{ marginTop: 0 }}>
              {query.trim() ? "没有找到匹配的案件卷宗。" : "书架暂无可阅读案件。"}
            </p>
            {session?.capabilities.studioEnabled && !query.trim() && (
              <Link to="/studio" className="btn btn-primary">
                前往 Studio 导入或改编案件
              </Link>
            )}
          </div>
        )}

        {!loading && !error && filteredCases.length > 0 && (
          <div className="shelf-grid">
            {filteredCases.map((item) => {
              const coverUrl = item.coverBlobId
                ? client.resolveUrl(`api/v1/blobs/${encodeURIComponent(item.coverBlobId)}`)
                : null;
              const activeSave = item.myActiveSave;
              const playHref = activeSave
                ? `/cases/${encodeURIComponent(item.caseId)}?saveId=${encodeURIComponent(activeSave.saveId)}`
                : `/cases/${encodeURIComponent(item.caseId)}`;

              return (
                <article key={item.caseId} className="case-card">
                  <CaseCover item={item} coverUrl={coverUrl} />
                  <div className="case-card-body">
                    <div className="case-card-head">
                      <h2>{item.title}</h2>
                      <p className="case-source-line">
                        {item.sourceTitle} · {item.sourceAuthor}
                      </p>
                    </div>
                    {item.synopsis && <p className="case-synopsis">{item.synopsis}</p>}

                    <div className="case-stats-row">
                      <span>{item.stats.chapters} 章</span>
                      <span>{item.stats.agents} 位角色</span>
                      <span>{item.stats.clues} 条线索</span>
                      <span>约 {item.stats.estimatedMinutes} 分钟</span>
                    </div>

                    {activeSave && (
                      <div className="case-save-status">
                        <span>
                          {activeSave.status === "solved"
                            ? "已完成破案"
                            : `进度：已发现 ${activeSave.discoveredCluesCount} / ${activeSave.totalCluesCount} 条线索`}
                        </span>
                        <span className="muted">v{item.versionNo}</span>
                      </div>
                    )}

                    <div className="case-card-actions">
                      <Link to={playHref} className="btn btn-primary">
                        {activeSave
                          ? activeSave.status === "solved"
                            ? "重温案件"
                            : "继续调查"
                          : "开始调查"}
                      </Link>
                      {activeSave && (
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`重新开始《${item.title}》`}
                          title="开启新存档重新调查"
                          onClick={() => setRestartTarget(item)}
                        >
                          <RefreshIcon small />
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      <ConfirmDialog
        open={restartTarget !== null}
        title="开启新的调查存档"
        description={
          restartTarget ? (
            <>
              将为《<strong>{restartTarget.title}</strong>》创建一个全新的调查存档（不影响你之前的历史记录），从第一幕重新开始调查。是否继续？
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
