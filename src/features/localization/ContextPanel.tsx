import { Button } from '@/shared/ui/button/Button';
import { useLocalResource } from './useLocalResource';

interface Candidate {
  sourceProjectName: string;
  sourceSegmentId: string;
  sourceText: string;
  translation: string;
  exact: boolean;
  reason: string;
}
interface ContextResult {
  matches: Array<{
    context: { labels: string[]; path: string; kind: string; nearby: Array<{ field: string; text: string }> };
    candidates: Candidate[];
    conflict: boolean;
  }>;
  origins?: { source_project_id: string; translation_text: string };
}
export function TextChange({ before, after }: { before: string; after: string }) {
  if (before === after) return <span>内容一致</span>;
  let start = 0,
    end = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
  while (
    end < Math.min(before.length, after.length) - start &&
    before[before.length - end - 1] === after[after.length - end - 1]
  )
    end++;
  return (
    <div className="localization-diff">
      <span>{after.slice(Math.max(0, start - 80), start)}</span>
      <del>{before.slice(start, before.length - end)}</del>
      <ins>{after.slice(start, after.length - end)}</ins>
      <span>{end ? after.slice(after.length - end, after.length - end + 80) : ''}</span>
    </div>
  );
}
export function ContextPanel({
  projectId,
  segmentId,
  sourceText,
  machineText,
  draft,
  onUse,
}: {
  projectId: string;
  segmentId: string;
  sourceText: string;
  machineText: string;
  draft: string;
  onUse: (text: string) => void;
}) {
  const { data, error, loading } = useLocalResource<ContextResult>(
    `/api/projects/${projectId}/translation-memory?segmentId=${encodeURIComponent(segmentId)}`,
  );
  const match = data?.matches[0];
  return (
    <details className="localization-panel context-panel">
      <summary>
        上下文与历史译文
        {match && (
          <span className="context-panel-count">
            历史 {match.candidates.length} 条{match.conflict ? ' · 有冲突' : ''}
          </span>
        )}
      </summary>
      <div className="context-panel-body" role="region" aria-label="上下文与历史译文内容" tabIndex={0}>
        {loading && <p role="status">正在读取上下文…</p>}
        {error && <p role="alert">{error}</p>}
        {match && (
          <>
            <p>
              {match.context.labels.join(' / ') || match.context.path} · {match.context.kind}
            </p>
            {match.context.nearby.map((c) => (
              <details key={c.field}>
                <summary>相邻字段 · {c.field}</summary>
                <pre>{c.text}</pre>
              </details>
            ))}
            {match.conflict && <p className="localization-warning">历史译法存在冲突，需要人工选择。</p>}
            {data?.origins && <p>当前译文来自历史复用，来源记录与复用时译文已保存。</p>}
            {match.candidates.map((c, i) => (
              <article key={`${c.sourceSegmentId}-${i}`}>
                <div className="context-candidate-heading">
                  <div>
                    <strong>{c.sourceProjectName}</strong>
                    <small>{c.reason}</small>
                  </div>
                  <Button variant="outline" onClick={() => onUse(c.translation)}>
                    用作人工草稿
                  </Button>
                </div>
                <TextChange before={c.sourceText} after={sourceText} />
                <pre>{c.translation}</pre>
              </article>
            ))}
            {!match.candidates.length && <p>已关联来源中暂无适合的已审核译文。</p>}
          </>
        )}
        {machineText !== draft && (
          <details>
            <summary>人工稿相对机器译文的改动</summary>
            <TextChange before={machineText} after={draft} />
          </details>
        )}
      </div>
    </details>
  );
}
