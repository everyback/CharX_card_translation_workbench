import { ManualHistory } from '@/features/review/ui/ManualHistory';
import { Button } from '@/shared/ui/button/Button';
import { Check, CheckCheck, ChevronDown, ChevronUp, CircleAlert, Copy, FilterX, Link2, LoaderCircle, RefreshCw, Save, Search, ShieldCheck, Trash2, X } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { ReviewQueueList } from './ReviewQueueList';
import { RiskBadge } from '@/entities/segment/ui/RiskBadge';
import { CATEGORY_LABELS, KIND_LABELS } from '@/entities/segment/model/labels';
import { STATUS_LABELS } from '@/entities/project/model/status-labels';
import type { ReviewFocus, Segment } from '@/shared/types';
import { findRegexRepairExamples } from './lib/review-utils';
import { ContextPanel } from '@/features/localization/ContextPanel';

export type ReviewStatusFilter = 'all' | 'untranslated' | 'unapproved' | 'failed' | 'approved';
export type ReviewProblemFilter = 'all' | 'issues' | 'clear';

export function ReviewPage({
  segments,
  selected,
  onSelect,
  onUpdate,
  onApproveSafe,
  onApproveAll,
  onRetranslate,
  onReviewBulk,
  onClearAllResults,
  reviewStatusFilter,
  onReviewStatusFilterChange,
  reviewProblemFilter,
  onReviewProblemFilterChange,
  categoryFilter,
  onCategoryFilterChange,
  reviewKindFilter,
  onReviewKindFilterChange,
  qaFlagFilter,
  onQaFlagFilterChange,
  reviewQuery,
  onReviewQueryChange,
  selectedIds,
  onSelectedIdsChange,
  reviewFiltersCollapsed,
  onReviewFiltersCollapsedChange,
  draft,
  onDraftChange,
  reviewFocus,
  onClearReviewFocus,
  approving,
  resetting,
  updating,
  projectId,
}: {
  segments: Segment[];
  selected: Segment | null;
  onSelect: (id: string) => void;
  onUpdate: (changes: Partial<Pick<Segment, 'finalText' | 'reviewStatus'>>) => Promise<void> | undefined;
  onApproveSafe: () => void;
  onApproveAll: () => void;
  onRetranslate: (segmentIds: string[]) => void;
  onReviewBulk: (action: 'copy-machine' | 'clear-manual', segmentIds: string[]) => void;
  onClearAllResults: () => void;
  reviewStatusFilter: ReviewStatusFilter;
  onReviewStatusFilterChange: (value: ReviewStatusFilter) => void;
  reviewProblemFilter: ReviewProblemFilter;
  onReviewProblemFilterChange: (value: ReviewProblemFilter) => void;
  categoryFilter: string;
  onCategoryFilterChange: (value: string) => void;
  reviewKindFilter: string;
  onReviewKindFilterChange: (value: string) => void;
  qaFlagFilter: string;
  onQaFlagFilterChange: (value: string) => void;
  reviewQuery: string;
  onReviewQueryChange: (value: string) => void;
  selectedIds: Set<string>;
  onSelectedIdsChange: (value: Set<string>) => void;
  reviewFiltersCollapsed: boolean;
  onReviewFiltersCollapsedChange: (value: boolean) => void;
  draft: string;
  onDraftChange: (value: string) => void;
  reviewFocus: ReviewFocus | null;
  onClearReviewFocus: () => void;
  approving: boolean;
  resetting: boolean;
  updating: boolean;
  projectId?: string;
}) {
  const resultSegments = useMemo(() => segments.filter((segment) => (
    segment.reviewStatus !== 'untranslated'
    || Boolean(segment.translationError)
    || Boolean(segment.finalText?.trim() || segment.translatedText?.trim())
  )), [segments]);
  const reviewFocusIds = useMemo(() => new Set(reviewFocus?.segmentIds ?? []), [reviewFocus]);
  // The review queue stays result-oriented by default. Untranslated fields are
  // deliberately exposed only through their explicit status filter.
  const reviewable = useMemo(() => (
    reviewStatusFilter === 'untranslated'
      ? segments.filter((segment) => segment.reviewStatus === 'untranslated')
      : resultSegments
  ), [reviewStatusFilter, resultSegments, segments]);
  const qaFlagOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const segment of reviewable) {
      for (const flag of segment.qaFlags) counts.set(flag, (counts.get(flag) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([flag, count]) => ({ flag, count }))
      .sort((left, right) => left.flag.localeCompare(right.flag, 'zh-CN'));
  }, [reviewable]);
  const filteredReviewable = useMemo(() => {
    const normalizedQuery = reviewQuery.trim().toLowerCase();
    return reviewable.filter((segment) => {
      const matchesFocus = !reviewFocus || reviewFocusIds.has(segment.id);
      const matchesStatus = reviewStatusFilter === 'all'
        || (reviewStatusFilter === 'untranslated' && segment.reviewStatus === 'untranslated')
        || (reviewStatusFilter === 'unapproved' && segment.reviewStatus !== 'approved' && segment.reviewStatus !== 'untranslated')
        || (reviewStatusFilter === 'failed' && Boolean(segment.translationError) && segment.reviewStatus !== 'approved')
        || (reviewStatusFilter === 'approved' && segment.reviewStatus === 'approved');
      const hasProblem = Boolean(segment.translationError) || segment.qaFlags.length > 0;
      const matchesProblem = reviewProblemFilter === 'all'
        || (reviewProblemFilter === 'issues' && hasProblem)
        || (reviewProblemFilter === 'clear' && !hasProblem);
      const matchesCategory = categoryFilter === 'all' || segment.category === categoryFilter;
      const matchesKind = reviewKindFilter === 'all' || segment.kind === reviewKindFilter;
      const matchesQaFlag = qaFlagFilter === 'all'
        || (qaFlagFilter === 'flagged' && segment.qaFlags.length > 0)
        || (qaFlagFilter === 'protected' && segment.controlReferences.length > 0)
        || segment.qaFlags.includes(qaFlagFilter);
      const matchesQuery = !normalizedQuery || [
        segment.pathLabel,
        segment.sourceText,
        segment.translatedText,
        segment.finalText,
        segment.translationError,
        ...segment.qaFlags,
        ...segment.controlReferences.flatMap((reference) => [reference.literal, reference.pathLabel, reference.pattern]),
      ].some((value) => String(value ?? '').toLowerCase().includes(normalizedQuery));
      return matchesFocus && matchesStatus && matchesProblem && matchesCategory && matchesKind && matchesQaFlag && matchesQuery;
    });
  }, [reviewable, reviewFocus, reviewFocusIds, reviewStatusFilter, reviewProblemFilter, categoryFilter, reviewKindFilter, qaFlagFilter, reviewQuery]);
  useEffect(() => {
    if (qaFlagFilter !== 'all' && qaFlagFilter !== 'flagged' && qaFlagFilter !== 'protected'
      && !qaFlagOptions.some(({ flag }) => flag === qaFlagFilter)) {
      onQaFlagFilterChange('all');
    }
  }, [qaFlagFilter, qaFlagOptions]);
  const pendingWithText = useMemo(() => resultSegments.filter((segment) => (
    segment.reviewStatus === 'pending'
    && Boolean(segment.finalText?.trim() || segment.translatedText?.trim())
  )), [resultSegments]);
  const safePending = useMemo(() => pendingWithText.filter((segment) => segment.riskLevel === 'low' && segment.qaFlags.length === 0), [pendingWithText]);
  const regexRepairExamples = useMemo(() => selected && reviewFocus && reviewFocusIds.has(selected.id) && reviewFocus.pattern
    ? findRegexRepairExamples(selected.sourceText, draft, reviewFocus.pattern)
    : [], [selected, draft, reviewFocus, reviewFocusIds]);
  useEffect(() => {
    if (!filteredReviewable.some((segment) => segment.id === selected?.id)) {
      onSelect(filteredReviewable[0]?.id ?? '');
    }
  }, [filteredReviewable, selected?.id, onSelect]);
  useEffect(() => {
    const visible = new Set(filteredReviewable.map((segment) => segment.id));
    const next = new Set([...selectedIds].filter((id) => visible.has(id)));
    if (next.size !== selectedIds.size) onSelectedIdsChange(next);
  }, [filteredReviewable, onSelectedIdsChange, selectedIds]);
  const selectedVisibleIds = useMemo(() => filteredReviewable.filter((segment) => selectedIds.has(segment.id)).map((segment) => segment.id), [filteredReviewable, selectedIds]);
  const allVisibleSelected = filteredReviewable.length > 0 && selectedVisibleIds.length === filteredReviewable.length;
  const advancedFilterCount = [reviewProblemFilter, categoryFilter, reviewKindFilter, qaFlagFilter].filter(value => value !== 'all').length;
  return (
    <section className="review-layout">
      <aside className="review-queue">
        <div className="review-queue-controls">
          {reviewFocus && (
            <div className="review-focus-banner">
              <FilterX size={15} />
              <span>已过滤 {reviewFocus.segmentIds.length} 条错误行：{reviewFocus.pathLabel}{reviewFocus.originalMatches != null && reviewFocus.draftMatches != null ? `（${reviewFocus.originalMatches} → ${reviewFocus.draftMatches}）` : ''}</span>
              <button type="button" title="关闭提示并显示全部审核项" aria-label="关闭提示并显示全部审核项" onClick={onClearReviewFocus}><X size={14} /></button>
            </div>
          )}
          <div className="review-queue-header">
            <div className="review-queue-heading">
              <strong>审核队列</strong>
              <span>{filteredReviewable.length} / {reviewable.length}</span>
            </div>
            <div className="review-quick-filters">
              <div className="search-input"><Search size={14} /><input aria-label="审核文字搜索" value={reviewQuery} onChange={event => onReviewQueryChange(event.target.value)} placeholder="搜索原文、译文或路径" /></div>
              <select aria-label="审核状态" value={reviewStatusFilter} onChange={event => onReviewStatusFilterChange(event.target.value as ReviewStatusFilter)}>
                <option value="all">全部审核状态</option><option value="untranslated">未翻译</option><option value="unapproved">未通过</option><option value="failed">翻译失败</option><option value="approved">已通过</option>
              </select>
            </div>
            <div className="review-bulk-actions">
              <button className="review-bulk-button" disabled={resetting || selectedVisibleIds.length === 0} onClick={() => onReviewBulk('copy-machine', selectedVisibleIds)} title="将选中项的机器译文载入人工定稿框">
                <Copy size={14} /><span>载入机翻</span><small>{selectedVisibleIds.length}</small>
              </button>
              <button className="review-bulk-button" disabled={resetting || selectedVisibleIds.length === 0} onClick={() => onReviewBulk('clear-manual', selectedVisibleIds)} title="清除选中项人工定稿，保留机器译文">
                <X size={14} /><span>清除人工稿</span><small>{selectedVisibleIds.length}</small>
              </button>
              <button className="review-bulk-button" title={`通过 ${safePending.length} 条无警告的低疑点项`} disabled={approving || safePending.length === 0} onClick={onApproveSafe}>
                <ShieldCheck size={14} /><span>通过低疑点</span><small>{safePending.length}</small>
              </button>
              <button className="review-bulk-button review-bulk-all" title={`确认无误后通过全部 ${pendingWithText.length} 条已有译文的待审核项`} disabled={approving || pendingWithText.length === 0} onClick={onApproveAll}>
                <CheckCheck size={14} /><span>确认无误后通过</span><small>{pendingWithText.length}</small>
              </button>
            </div>
            <div className="review-filter-heading">
              <span>高级筛选与批量操作{advancedFilterCount > 0 ? ` · ${advancedFilterCount} 项筛选生效` : ''}</span>
              <button type="button" className="review-filter-toggle" aria-expanded={!reviewFiltersCollapsed} onClick={() => onReviewFiltersCollapsedChange(!reviewFiltersCollapsed)}>
                {reviewFiltersCollapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                <span>{reviewFiltersCollapsed ? '展开' : '折叠'}</span>
              </button>
            </div>
          </div>
          {!reviewFiltersCollapsed && <div className="review-filter-bar">
            <label>
              <span>问题状态</span>
              <select aria-label="问题状态" value={reviewProblemFilter} onChange={(event) => onReviewProblemFilterChange(event.target.value as ReviewProblemFilter)}>
                <option value="all">全部</option>
                <option value="issues">有问题（{reviewable.filter((segment) => Boolean(segment.translationError) || segment.qaFlags.length > 0).length}）</option>
                <option value="clear">无问题</option>
              </select>
            </label>
            <label>
              <span>内容分类</span>
              <select aria-label="内容分类" value={categoryFilter} onChange={(event) => onCategoryFilterChange(event.target.value)}>
                <option value="all">全部分类</option>
                {Object.entries(CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>
              <span>文字格式</span>
              <select aria-label="文字格式" value={reviewKindFilter} onChange={(event) => onReviewKindFilterChange(event.target.value)}>
                <option value="all">全部格式</option>
                {Object.entries(KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>
              <span>质量提示</span>
              <select aria-label="质量提示" value={qaFlagFilter} onChange={(event) => onQaFlagFilterChange(event.target.value)}>
                <option value="all">不限提示</option>
                <option value="flagged">有质量提示（{reviewable.filter((segment) => segment.qaFlags.length > 0).length}）</option>
                <option value="protected">受保护脚本引用（{reviewable.filter((segment) => segment.controlReferences.length > 0).length}）</option>
                {qaFlagOptions.map(({ flag, count }) => <option key={flag} value={flag}>{flag}（{count}）</option>)}
              </select>
            </label>
            <label className="review-select-all">
              <span><input type="checkbox" checked={allVisibleSelected} onChange={(event) => onSelectedIdsChange(event.target.checked ? new Set(filteredReviewable.map((segment) => segment.id)) : new Set())} />选择当前结果</span>
              <small>{selectedVisibleIds.length} / {filteredReviewable.length}</small>
            </label>
            <div className="review-result-actions">
              <button
                type="button"
                disabled={resetting || filteredReviewable.length === 0}
                title={`删除当前筛选的 ${filteredReviewable.length} 条结果并重新翻译`}
                onClick={() => onRetranslate(filteredReviewable.map((segment) => segment.id))}
              >
                <RefreshCw size={14} /><span>重译筛选</span><small>{filteredReviewable.length}</small>
              </button>
              <button
                type="button"
                className="danger-action"
                disabled={resetting || resultSegments.length === 0}
                title={`删除当前项目全部 ${resultSegments.length} 条翻译结果`}
                onClick={onClearAllResults}
              >
                <Trash2 size={14} /><span>全部删除</span><small>{resultSegments.length}</small>
              </button>
            </div>
          </div>}
        </div>
        <ReviewQueueList segments={filteredReviewable} selectedId={selected?.id} selectedIds={selectedIds} onSelect={onSelect} onSelectedIdsChange={onSelectedIdsChange} />
        {!filteredReviewable.length && <div className="table-empty">当前筛选无内容</div>}
      </aside>
      <div className="review-editor">
        {selected ? <>
          <div className="review-editor-header">
            <div><span>{CATEGORY_LABELS[selected.category] || selected.category} · {KIND_LABELS[selected.kind] || selected.kind}</span><strong>{selected.pathLabel}</strong></div>
            <div><RiskBadge risk={selected.riskLevel} /><span className="review-status">{selected.translationError && selected.reviewStatus !== 'approved' ? '翻译失败' : STATUS_LABELS[selected.reviewStatus]}</span></div>
          </div>
          {reviewFocus && reviewFocusIds.has(selected.id) && (
            <div className="review-focus-detail-banner">
              <div className="review-focus-detail-heading"><CircleAlert size={16} /><strong>本条文本命中脚本完整性问题</strong></div>
              <div><b>命中问题：</b>{reviewFocus.problem}</div>
              <div><b>修正方案：</b>{reviewFocus.fixSuggestion}</div>
              {regexRepairExamples.length > 0 && (
                <div className="review-focus-examples">
                  <strong>本条具体修改位置（请改右侧“人工定稿”）</strong>
                  {regexRepairExamples.map((example, index) => (
                    <div className="review-focus-example" key={`${example.current}:${index}`}>
                      <span>当前</span><code>{example.current}</code>
                      <span>建议</span><code>{example.suggested}</code>
                    </div>
                  ))}
                </div>
              )}
              <small>校验路径：{reviewFocus.pathLabel}{reviewFocus.originalMatches != null && reviewFocus.draftMatches != null ? ` · 匹配数 ${reviewFocus.originalMatches} → ${reviewFocus.draftMatches}` : ''}</small>
              {reviewFocus.pattern && (
                <details className="review-focus-detail-rule">
                  <summary>查看技术细节（一般不用修改）</summary>
                  <code>{reviewFocus.pattern}</code>
                </details>
              )}
            </div>
          )}
          {selected.translationError && selected.reviewStatus !== 'approved' && (
            <div className="translation-error-banner">
              <CircleAlert size={16} />
              <div>
                <strong>模型翻译失败，可人工接管</strong>
                <span>{selected.translationError}</span>
                <small>{selected.translatedText ? '未通过校验的译文已保留在机器译文框，可载入后修订；审核通过后才会作为最终译文。' : '请先载入原文，只修改其中的可见文字；通过后会作为最终译文写入审核稿。'}</small>
              </div>
            </div>
          )}
          {selected.controlReferences.length > 0 && (
            <div className="control-reference-banner">
              <Link2 size={16} />
              <div>
                <strong>受保护脚本引用</strong>
                {selected.controlReferences.map((reference) => (
                  <span key={`${reference.kind}:${reference.pathLabel}:${reference.literal}`}>
                    <code>{reference.literal}</code><b>→</b>{reference.pathLabel}
                  </span>
                ))}
              </div>
            </div>
          )}
          {selected.qaFlags.length > 0 && <div className="qa-banner"><CircleAlert size={16} />{selected.qaFlags.join('、')}</div>}
          {projectId && <ContextPanel key={`${projectId}-${selected.id}`} projectId={projectId} segmentId={selected.id} sourceText={selected.sourceText} machineText={selected.translatedText || ''} draft={draft} onUse={onDraftChange} />}
          <div className="review-columns">
            <label><span>原文</span><textarea aria-label="原文" readOnly value={selected.sourceText} /></label>
            <label><span>机器译文</span><textarea aria-label="机器译文" readOnly value={selected.translatedText ?? ''} /></label>
            <label><span>人工定稿</span><textarea aria-label="人工定稿" value={draft} onChange={(event) => onDraftChange(event.target.value)} /></label>
          </div>
          <div className="review-actions">
            {projectId && <ManualHistory key={selected.id} segment={selected} draft={draft} disabled={updating || resetting}
              restore={text=>onUpdate({finalText:text,reviewStatus:'pending'})} />}
            {selected.translationError && selected.reviewStatus !== 'approved' && <Button variant="outline" onClick={() => onDraftChange(selected.sourceText)}><Copy size={16} />载入原文</Button>}
            {selected.translationError && selected.translatedText && selected.reviewStatus !== 'approved' && <Button variant="outline" onClick={() => onDraftChange(selected.translatedText!)}><Copy size={16} />载入失败译文</Button>}
            <Button variant="outline" className="danger-ghost" disabled={resetting} onClick={() => onRetranslate([selected.id])}><RefreshCw size={16} />删除并重译</Button>
            <Button variant="outline" disabled={updating} onClick={() => void onUpdate({ finalText: draft, reviewStatus: 'rejected' })}>{updating ? <LoaderCircle className="spin" size={16} /> : <X size={16} />}退回</Button>
            <Button variant="outline" disabled={updating} onClick={() => void onUpdate({ finalText: draft, reviewStatus: draft.trim() ? 'pending' : 'untranslated' })}>{updating ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />}保存修改</Button>
            <Button variant="default" disabled={updating || !draft.trim()} onClick={() => void onUpdate({ finalText: draft, reviewStatus: 'approved' })}>{updating ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}通过</Button>
          </div>
        </> : <div className="table-empty">从左侧选择一个段落</div>}
      </div>
    </section>
  );
}
