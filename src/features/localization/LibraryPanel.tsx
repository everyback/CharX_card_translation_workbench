import { useState } from 'react';
import { api, jsonBody } from '@/shared/api/http';
import { Button } from '@/shared/ui/button/Button';
import { useLocalResource } from './useLocalResource';

interface Term {
  id: string;
  sourceText: string;
  targetText: string;
  projectId: string;
}
interface Library {
  sources: Array<{ id: string; name: string; family: boolean }>;
  choices: Array<{ id: string; name: string; versionLabel: string }>;
  effective: Term[];
  conflicts: Term[][];
  issues: Array<{
    segmentId: string;
    path: string;
    sourceText: string;
    targetText: string;
    reviewStatus: string;
  }>;
}
interface Plan {
  signature: string;
  reusableCount: number;
}
export function LibraryPanel({
  projectId,
  revision = '',
  onRefresh,
  onReview,
}: {
  projectId: string;
  revision?: string;
  onRefresh?: () => Promise<unknown>;
  onReview?: (id: string) => void;
}) {
  const root = `/api/projects/${projectId}`;
  const library = useLocalResource<Library>(root + '/library', revision);
  const plan = useLocalResource<Plan>(root + '/translation-memory', revision);
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  async function action(run: () => Promise<unknown>) {
    setBusy(true);
    setMessage('');
    try {
      await run();
      library.refresh();
      plan.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="localization-panel" aria-label="译文记忆与共享术语">
      <h3>译文记忆与共享术语</h3>
      <p>
        同项目历史版本自动提供译文；术语使用本版和显式关联来源。关联其他项目后共享其已审核译文和术语，复用结果仍须审核。
      </p>
      <div className="localization-actions">
        <label>
          共享来源
          <select aria-label="共享来源" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">选择语言一致的项目</option>
            {library.data?.choices
              .filter((c) => !library.data?.sources.some((s) => s.id === c.id))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.versionLabel}
                </option>
              ))}
          </select>
        </label>
        <Button
          disabled={busy || !source}
          onClick={() =>
            void action(async () => {
              await api(root + '/library', {
                method: 'PUT',
                ...jsonBody({ sourceProjectId: source, enabled: true }),
              });
              setSource('');
            })
          }
        >
          关联来源
        </Button>
        <Button
          disabled={busy || !plan.data?.reusableCount}
          onClick={() =>
            void action(async () => {
              const result = await api<{ reusedCount: number }>(root + '/translation-memory/apply', {
                method: 'POST',
                ...jsonBody({ signature: plan.data?.signature }),
              });
              await onRefresh?.();
              setMessage(`${result.reusedCount} 条译文已作为待审核稿复用。`);
            })
          }
        >
          复用一致译文 · {plan.data?.reusableCount ?? 0}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            library.refresh();
            plan.refresh();
          }}
        >
          刷新检查
        </Button>
      </div>
      {(message || library.error || plan.error) && (
        <p role="status">{message || library.error || plan.error}</p>
      )}
      {library.data && (
        <>
          <div className="localization-tags">
            {library.data.sources.map((s) => (
              <span key={s.id}>
                {s.name}
                {s.family ? (
                  ' · 同项目'
                ) : (
                  <button
                    disabled={busy}
                    onClick={() =>
                      void action(() =>
                        api(root + '/library', {
                          method: 'PUT',
                          ...jsonBody({ sourceProjectId: s.id, enabled: false }),
                        }),
                      )
                    }
                  >
                    解除关联
                  </button>
                )}
              </span>
            ))}
          </div>
          <details>
            <summary>
              当前可用术语 {library.data.effective.length} 条 · 冲突 {library.data.conflicts.length} 组
            </summary>
            {library.data.conflicts.map((group) => (
              <p className="localization-warning" key={group[0].id}>
                “{group[0].sourceText}”存在不同译法：
                {[...new Set(group.map((t) => t.targetText))].join(' / ')}。解决前不加入模型术语提示。
              </p>
            ))}
            <div className="localization-scroll">
              {library.data.effective.map((t) => (
                <p key={t.id}>
                  {t.sourceText} → {t.targetText}
                  {t.projectId !== projectId ? ' · 共享' : ''}
                </p>
              ))}
            </div>
          </details>
          <details>
            <summary>术语影响检查 · {library.data.issues.length} 处需要复核</summary>
            <p>
              检查已有译文是否包含固定译法；词形变化、缩写或语境差异需人工判断。修改术语后刷新即可重新检查。
            </p>
            <div className="localization-scroll">
              {library.data.issues.map((issue, i) => (
                <div className="localization-row" key={`${issue.segmentId}-${i}`}>
                  <span>
                    {issue.path}：{issue.sourceText} → {issue.targetText}
                  </span>
                  {onReview && <Button onClick={() => onReview(issue.segmentId)}>查看段落</Button>}
                </div>
              ))}
            </div>
          </details>
        </>
      )}
    </section>
  );
}
