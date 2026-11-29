import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark,
  CheckCircle2,
  CloudDownload,
  Compass,
  Download,
  Info,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { LexiLumeCatalog } from "../data/catalog";
import type {
  CardProgress,
  LearningStats,
  PersonalCard,
  SessionState,
  UserPrefs,
} from "../data/types";
import type { LexiLumeDB } from "../engine/db";
import {
  applyLexiLumeBackup,
  exportLexiLumeBackup,
  previewLexiLumeBackup,
  type BackupMergePreview,
} from "../engine/backup";
import { SCENARIO_PACKS } from "../engine/fsrs";
import type { OfflinePackProgress } from "../engine/offlinePack";
import { pairWithWorker } from "../ai/client";

export type LibraryTabId = "route" | "search" | "stats" | "offline" | "settings" | "about";

interface Props {
  open: boolean;
  initialTab?: LibraryTabId;
  onClose: () => void;
  catalog: LexiLumeCatalog;
  database: LexiLumeDB;
  session: SessionState | null;
  cards: Map<string, CardProgress>;
  personalCards: PersonalCard[];
  stats: LearningStats;
  prefs: UserPrefs;
  offlineProgress: OfflinePackProgress;
  storageInfo: { persisted: boolean; usageMB?: number; quotaMB?: number };
  onJumpToSense: (senseId: string) => void;
  onToggleReviewBox: (senseId: string, inReviewBox: boolean) => void;
  onStartPack: (packId: string) => void;
  onApplyRoute: (patch: Partial<UserPrefs>) => void;
  onOpenAddExpression: () => void;
  onDeletePersonalCard: (senseId: string) => void;
  onUpdatePrefs: (patch: Partial<UserPrefs>) => void;
  onDownloadTodayPack: () => void;
  onBackupRestored: () => void;
  onStartNewSession: (reviewOnly?: boolean) => void;
}

export function LibrarySheet({
  open,
  initialTab = "search",
  onClose,
  catalog,
  database,
  session,
  cards,
  personalCards,
  stats,
  prefs,
  offlineProgress,
  storageInfo,
  onJumpToSense,
  onToggleReviewBox,
  onStartPack,
  onApplyRoute,
  onOpenAddExpression,
  onDeletePersonalCard,
  onUpdatePrefs,
  onDownloadTodayPack,
  onBackupRestored,
  onStartNewSession,
}: Props) {
  const [tab, setTab] = useState<LibraryTabId>(initialTab);
  const [query, setQuery] = useState("");
  const [excludeTexts, setExcludeTexts] = useState(false);
  const [importPreview, setImportPreview] = useState<BackupMergePreview | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [pairing, setPairing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  const searchResults = useMemo(() => {
    return catalog.search(query, 50);
  }, [catalog, query]);

  if (!open) return null;

  const handleExport = async () => {
    const { json } = await exportLexiLumeBackup(database, { excludeAttemptTexts: excludeTexts });
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `lexilume-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onUpdatePrefs({ lastBackupAt: Date.now(), personalCardsSinceBackup: 0 });
    setStatusMsg("已导出带校验和的 JSON 备份文件。");
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const preview = await previewLexiLumeBackup(database, text);
    setImportPreview(preview);
    setStatusMsg(preview.valid ? null : preview.error || "备份校验失败");
    e.target.value = "";
  };

  const handleConfirmRestore = async () => {
    if (!importPreview?.valid || !importPreview.parsed) return;
    await applyLexiLumeBackup(database, importPreview.parsed);
    setImportPreview(null);
    setStatusMsg("备份已按稳定 ID 合并完成。");
    onBackupRestored();
  };

  const handlePair = async () => {
    if (!passphrase.trim() || pairing) return;
    setPairing(true);
    setStatusMsg(null);
    try {
      const res = await pairWithWorker(passphrase.trim());
      if (res.ok) {
        onUpdatePrefs({ aiPaired: true });
        setPassphrase("");
        setStatusMsg("已配对私有 AI Worker（HttpOnly 安全会话）。");
      } else {
        setStatusMsg(res.error || "配对失败");
      }
    } finally {
      setPairing(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="library-sheet">
      <div className="sheet-panel full-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <h2 className="sheet-title">词库与学习路线</h2>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="icon-pill-btn"
              data-testid="open-add-expr-btn"
              onClick={() => {
                onClose();
                onOpenAddExpression();
              }}
            >
              <Plus size={16} />
              <span>表达</span>
            </button>
            <button type="button" className="icon-pill-btn subtle" aria-label="关闭词库" onClick={onClose}>
              <X size={20} />
            </button>
          </div>
        </div>

        <div className="sheet-tabs" role="tablist">
          {[
            ["route", "学习路线"],
            ["search", `搜词 (${catalog.words.length})`],
            ["stats", "学习成效"],
            ["offline", "离线与备份"],
            ["settings", "偏好与 AI"],
            ["about", "关于与署名"],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`sheet-tab-btn ${tab === id ? "active" : ""}`}
              onClick={() => setTab(id as LibraryTabId)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="sheet-body">
          {statusMsg && (
            <div className="feedback-card" style={{ fontSize: 13 }}>
              {statusMsg}
            </div>
          )}

          {tab === "route" && (
            <>
              <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 700 }}>
                  <Compass size={15} color="var(--accent)" />
                  <span>核心情景专题（成组对照，即点即学）</span>
                </div>
                {SCENARIO_PACKS.map((pack) => {
                  const seenCount = pack.senseIds.filter((id) => {
                    const p = cards.get(id);
                    return p && p.lifecycle !== "unseen";
                  }).length;
                  return (
                    <button
                      key={pack.id}
                      type="button"
                      className="list-item"
                      data-testid={`route-pack-${pack.id}`}
                      onClick={() => {
                        onStartPack(pack.id);
                        onClose();
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 15 }}>{pack.title}</div>
                        <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 3 }}>
                          {pack.subtitle}
                        </div>
                      </div>
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          color: seenCount >= pack.senseIds.length ? "var(--good)" : "var(--accent)",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {seenCount >= pack.senseIds.length
                          ? "重温"
                          : `${seenCount}/${pack.senseIds.length}`}
                      </span>
                    </button>
                  );
                })}
              </section>

              <section className="example-box" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ fontWeight: 700, fontSize: 14 }}>全库系统进阶（CEFR 难度 + 话题）</div>

                <div>
                  <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 6 }}>
                    起点难度（跳过过浅基础词，从该级别一路向上学）
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {catalog.cefr.map((lvl, idx) => (
                      <button
                        key={lvl}
                        type="button"
                        data-testid={`cefr-pick-${lvl}`}
                        className={`sheet-tab-btn ${prefs.startCefrIdx === idx ? "active" : ""}`}
                        onClick={() => onUpdatePrefs({ startCefrIdx: idx })}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 6 }}>
                    每组词数（刷完可无限续下一组）
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    {[5, 10, 15].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`sheet-tab-btn ${prefs.batchSize === n ? "active" : ""}`}
                        onClick={() => onUpdatePrefs({ batchSize: n })}
                      >
                        {n} 词/组
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 6 }}>
                    专注话题（可选，留空为全部话题综合进阶）
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className={`scene-mini-pill ${prefs.selectedTopic === null ? "active" : ""}`}
                      onClick={() => onUpdatePrefs({ selectedTopic: null })}
                    >
                      全部话题
                    </button>
                    {catalog.topics.map(([key, labelZh]) => (
                      <button
                        key={key}
                        type="button"
                        data-testid={`topic-pick-${key}`}
                        className={`scene-mini-pill ${prefs.selectedTopic === key ? "active" : ""}`}
                        onClick={() => onUpdatePrefs({ selectedTopic: key })}
                      >
                        {labelZh}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  className="primary-cta"
                  data-testid="apply-route-btn"
                  onClick={() => {
                    onApplyRoute({
                      startCefrIdx: prefs.startCefrIdx,
                      selectedTopic: prefs.selectedTopic,
                      batchSize: prefs.batchSize,
                    });
                    onClose();
                  }}
                >
                  按当前路线开启新一组
                </button>
              </section>
            </>
          )}

          {tab === "search" && (
            <>
              <div style={{ position: "relative" }}>
                <input
                  type="search"
                  className="text-input"
                  data-testid="library-search-input"
                  placeholder="中英文搜全库 7,304 词条（如 leak / 取快递 / borrow）"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>

              {!query.trim() && personalCards.length > 0 && (
                <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "var(--ink-secondary)" }}>
                    我的个人表达（{personalCards.length}）
                  </div>
                  {personalCards.map((pc) => (
                    <div key={pc.senseId} className="list-item">
                      <button
                        type="button"
                        style={{ textAlign: "left", flex: 1 }}
                        onClick={() => {
                          if (pc.word) {
                            onJumpToSense(pc.senseId);
                            onClose();
                          }
                        }}
                      >
                        <div style={{ fontWeight: 700 }}>
                          {pc.word || "（草稿待补全）"}
                        </div>
                        <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                          {pc.originalPromptZh}
                        </div>
                      </button>
                      <button
                        type="button"
                        className="icon-pill-btn subtle"
                        aria-label="删除个人表达"
                        onClick={() => onDeletePersonalCard(pc.senseId)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </section>
              )}

              <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 12, color: "var(--ink-tertiary)", display: "flex", alignItems: "center", gap: 5 }}>
                  <Search size={13} />
                  <span>
                    {query.trim()
                      ? `匹配 ${searchResults.length} 条（上限展示 50 条）`
                      : `全库共 ${catalog.manifest.counts.upstreamWords} 词光词条 + ${catalog.manifest.counts.curatedWords} 策展短语`}
                  </span>
                </div>
                {searchResults.map((w) => {
                  const prog = cards.get(w.senseId);
                  const saved = !!prog?.inReviewBox;
                  return (
                    <div key={w.senseId} className="list-item" style={{ padding: "8px 10px 8px 14px" }}>
                      <button
                        type="button"
                        style={{ flex: 1, minWidth: 0, textAlign: "left" }}
                        data-testid={`search-row-${w.entryId}`}
                        onClick={() => {
                          onJumpToSense(w.senseId);
                          onClose();
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: 16 }}>
                          {w.word}
                          {w.isPersonal && (
                            <span className="pos-chip" style={{ marginLeft: 6 }}>
                              个人
                            </span>
                          )}
                          <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)", marginLeft: 8 }}>
                            {catalog.cefr[w.cefrIdx] || "B1"}
                          </span>
                        </div>
                        <div style={{ fontSize: 13, color: "var(--ink-secondary)", marginTop: 2 }}>
                          {w.zh}
                        </div>
                      </button>
                      <button
                        type="button"
                        className="icon-pill-btn subtle"
                        aria-label={saved ? `移出复习本 ${w.word}` : `存入复习本 ${w.word}`}
                        style={saved ? { color: "var(--accent)", background: "var(--accent-soft)" } : undefined}
                        onClick={() => onToggleReviewBox(w.senseId, !saved)}
                      >
                        <Bookmark size={16} fill={saved ? "currentColor" : "none"} />
                      </button>
                    </div>
                  );
                })}
              </section>
            </>
          )}

          {tab === "stats" && (
            <>
              <div className="stat-grid">
                <div className="stat-tile">
                  <div className="stat-num" data-testid="stat-today-reviewed">
                    {stats.todayUniqueReviewed}
                  </div>
                  <div className="stat-label">今日复习不同义项</div>
                  <div style={{ fontSize: 11, color: "var(--ink-tertiary)", marginTop: 2 }}>
                    含重练共 {stats.todayTotalReviewActions} 次评分
                  </div>
                </div>
                <div className="stat-tile">
                  <div className="stat-num">{stats.todayNewIntroduced}</div>
                  <div className="stat-label">今日有效初见新义项</div>
                </div>
                <div className="stat-tile">
                  <div className="stat-num" data-testid="stat-cross-scene">
                    {stats.crossSceneRecall.goodCount} / {stats.crossSceneRecall.validCount}
                  </div>
                  <div className="stat-label">换场景无提示首次回想</div>
                  <div style={{ fontSize: 11, color: "var(--ink-tertiary)", marginTop: 2 }}>
                    待测 {stats.crossSceneRecall.pendingCount} 项 · 原题重做 {stats.sameSceneRedoCount} 次（单列）
                  </div>
                </div>
                <div className="stat-tile">
                  <div className="stat-num">{stats.masteredCards}</div>
                  <div className="stat-label">稳定已掌握（≥21天）</div>
                  <div style={{ fontSize: 11, color: "var(--ink-tertiary)", marginTop: 2 }}>
                    总活跃义项 {stats.totalActiveCards}
                  </div>
                </div>
              </div>

              <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>换场景回想追溯记录</div>
                {stats.crossSceneRecall.traces.length === 0 ? (
                  <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                    尚无样本：当某义项标过「再练一次」且下次在新场景/新例句中无提示首测时，会在此按句留痕。
                  </div>
                ) : (
                  stats.crossSceneRecall.traces.map((tr) => (
                    <button
                      key={tr.actionId}
                      type="button"
                      className="list-item"
                      onClick={() => {
                        onJumpToSense(tr.senseId);
                        onClose();
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700 }}>
                          {tr.word || tr.senseId} · {tr.rating === "good" ? "想起" : "再练"}
                        </div>
                        <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 2 }}>
                          {tr.sceneSentence || tr.sceneKey}
                        </div>
                      </div>
                      <span style={{ fontSize: 12, color: "var(--accent)" }}>重练</span>
                    </button>
                  ))
                )}
              </section>

              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="secondary-chip-btn"
                  onClick={() => {
                    onStartNewSession(false);
                    onClose();
                  }}
                >
                  再开一组新学习
                </button>
                <button
                  type="button"
                  className="secondary-chip-btn"
                  onClick={() => {
                    onStartNewSession(true);
                    onClose();
                  }}
                >
                  仅开到期复习组
                </button>
              </div>
            </>
          )}

          {tab === "offline" && (
            <>
              <section className="example-box" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <strong>今日离线包</strong>
                  {offlineProgress.status === "verified" ? (
                    <span
                      data-testid="offline-verified-badge"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        fontSize: 12,
                        fontWeight: 700,
                        color: "var(--good)",
                      }}
                    >
                      <CheckCircle2 size={15} />
                      可离线
                    </span>
                  ) : (
                    <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                      {offlineProgress.status === "downloading"
                        ? `校验中 ${offlineProgress.verifiedAssets}/${offlineProgress.totalAssets}`
                        : offlineProgress.status === "incomplete"
                          ? `未完整 (${offlineProgress.verifiedAssets}/${offlineProgress.totalAssets})`
                          : "尚未下载"}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.5 }}>
                  显式缓存当前组（{session?.queue.length ?? 0} 张卡）所需的词条分块、场景、插画与所选口音音频，逐项校验通过后才显示「可离线」。
                </div>
                <button
                  type="button"
                  className="primary-cta"
                  data-testid="download-today-pack-btn"
                  disabled={offlineProgress.status === "downloading" || !session}
                  onClick={onDownloadTodayPack}
                >
                  <CloudDownload size={18} />
                  <span>
                    {offlineProgress.status === "downloading"
                      ? "正在下载并校验..."
                      : offlineProgress.status === "verified"
                        ? "重新校验今日离线包"
                        : "下载并校验今日离线包"}
                  </span>
                </button>
                <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                  持久化存储：{storageInfo.persisted ? "已受系统保护" : "建议添加到主屏幕防 7 天清理"}
                  {storageInfo.usageMB !== undefined ? ` · 已用 ${storageInfo.usageMB} MB` : ""}
                </div>
              </section>

              <section className="example-box" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <strong>学习进度备份与恢复（JSON）</strong>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={excludeTexts}
                    onChange={(e) => setExcludeTexts(e.target.checked)}
                  />
                  <span>导出时不包含自由作答原文（恢复后不参与错因重练）</span>
                </label>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <button
                    type="button"
                    className="secondary-chip-btn"
                    style={{ justifyContent: "center", minHeight: 44 }}
                    data-testid="export-backup-btn"
                    onClick={handleExport}
                  >
                    <Download size={16} />
                    <span>导出备份</span>
                  </button>
                  <button
                    type="button"
                    className="secondary-chip-btn"
                    style={{ justifyContent: "center", minHeight: 44 }}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={16} />
                    <span>导入合并</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json"
                    style={{ display: "none" }}
                    onChange={handleImportFile}
                  />
                </div>

                {importPreview?.valid && importPreview.counts && (
                  <div className="feedback-card">
                    <div style={{ fontSize: 13, fontWeight: 700 }}>合并预览（按稳定 ID 去重）</div>
                    <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                      新增进度 {importPreview.counts.cardsAdded} · 更新进度 {importPreview.counts.cardsUpdated} · 个人卡 +{importPreview.counts.personalAdded} · 场景 +{importPreview.counts.scenesAdded}
                    </div>
                    <button type="button" className="primary-cta" onClick={handleConfirmRestore}>
                      确认合并恢复
                    </button>
                  </div>
                )}
              </section>
            </>
          )}

          {tab === "settings" && (
            <>
              <div className="setting-row">
                <div>
                  <div style={{ fontWeight: 600 }}>首选词音口音</div>
                  <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>缺失时自动回退另一口音并标注</div>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  {(["us", "uk"] as const).map((acc) => (
                    <button
                      key={acc}
                      type="button"
                      className={`sheet-tab-btn ${prefs.accent === acc ? "active" : ""}`}
                      onClick={() => onUpdatePrefs({ accent: acc })}
                    >
                      {acc === "us" ? "美音" : "英音"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <div style={{ fontWeight: 600 }}>每日新义项上限</div>
                  <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>可调至 0（仅复习到期卡）</div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <button
                    type="button"
                    className="icon-pill-btn"
                    onClick={() => onUpdatePrefs({ dailyNewLimit: Math.max(0, prefs.dailyNewLimit - 1) })}
                  >
                    −
                  </button>
                  <strong style={{ minWidth: 24, textAlign: "center" }}>{prefs.dailyNewLimit}</strong>
                  <button
                    type="button"
                    className="icon-pill-btn"
                    onClick={() => onUpdatePrefs({ dailyNewLimit: Math.min(20, prefs.dailyNewLimit + 1) })}
                  >
                    ＋
                  </button>
                </div>
              </div>

              <label className="setting-row">
                <div>
                  <div style={{ fontWeight: 600 }}>新词停稳后自动读音</div>
                  <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>复习未揭晓前始终静音</div>
                </div>
                <input
                  type="checkbox"
                  checked={prefs.autoPlayNew}
                  onChange={(e) => onUpdatePrefs({ autoPlayNew: e.target.checked })}
                />
              </label>

              <label className="setting-row">
                <div>
                  <div style={{ fontWeight: 600 }}>清晰实色模式</div>
                  <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>关闭浮层毛玻璃，增强对比度</div>
                </div>
                <input
                  type="checkbox"
                  data-testid="solid-surface-toggle"
                  checked={prefs.solidSurfaceMode}
                  onChange={(e) => onUpdatePrefs({ solidSurfaceMode: e.target.checked })}
                />
              </label>

              <label className="setting-row">
                <div>
                  <div style={{ fontWeight: 600 }}>启用 AI 补卡与语义反馈</div>
                  <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>关闭后仍可完整离线刷卡与本地自评</div>
                </div>
                <input
                  type="checkbox"
                  checked={prefs.aiEnabled}
                  onChange={(e) => onUpdatePrefs({ aiEnabled: e.target.checked })}
                />
              </label>

              <section className="example-box" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 14 }}>
                  <ShieldCheck size={16} />
                  <span>私有 AI Worker 配对（同域 /api/*）</span>
                </div>
                <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                  状态：{prefs.aiPaired ? "已配对" : "未配对（当前使用本地场景模板与规则反馈）"}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    type="password"
                    className="text-input"
                    placeholder="输入私有 Worker 访问口令"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                  />
                  <button
                    type="button"
                    className="icon-pill-btn"
                    style={{ whiteSpace: "nowrap", background: "var(--ink-primary)", color: "var(--bg-surface)" }}
                    disabled={pairing || !passphrase.trim()}
                    onClick={handlePair}
                  >
                    配对
                  </button>
                </div>
              </section>
            </>
          )}

          {tab === "about" && (
            <section className="example-box" style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 13, lineHeight: 1.6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 15 }}>
                <Info size={16} />
                <span>LexiLume · v2.1</span>
              </div>
              <div>
                <strong>数据基线版本：</strong>
                {catalog.manifest.version}（锁定上游提交{" "}
                <code style={{ fontFamily: "var(--font-mono)" }}>
                  {catalog.manifest.upstreamCommit.slice(0, 8)}
                </code>
                ）
              </div>
              <div>
                <strong>内容授权与署名（CC BY 4.0）：</strong>
                基础词库文本（{catalog.manifest.counts.upstreamWords} 词条、{catalog.manifest.counts.examples} 例句）、插画与词条录音衍生自{" "}
                <strong>Word Atlas contributors — CC BY 4.0</strong>（
                <a
                  href="https://creativecommons.org/licenses/by/4.0/"
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "var(--accent)" }}
                >
                  creativecommons.org/licenses/by/4.0
                </a>
                ）。本项目在此基础上补充了稳定义项 ID、离线挖空防泄题审计与独立策展短语场景。
              </div>
              <div style={{ color: "var(--ink-secondary)" }}>
                代码遵循 MIT License；间隔重复调度采用 ts-fsrs v5.4.2；录音为上游基于 ElevenLabs 合成之成品音频（英音 Alice、美音 Sarah）。
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
