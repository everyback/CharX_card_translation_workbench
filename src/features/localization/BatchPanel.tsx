import { useEffect, useState } from 'react';
import { api } from '@/shared/api/http';
import type { ProjectSummary, Settings } from '@/shared/types';
type Batch = {
  id: string;
  status: string;
  options: { scope: string; sourceLanguage: string; targetLanguage: string };
  items: {
    id: string;
    projectId: string;
    name: string;
    status: string;
    error: string | null;
    pendingReviewCount: number;
  }[];
};
const labels: Record<string, string> = {
  running: '进行中',
  paused: '已暂停',
  completed: '已完成',
  cancelled: '已取消',
  queued: '等待处理',
  scanning: '扫描中',
  translating: '翻译中',
  review: '可审核',
  failed: '失败',
  skipped: '已跳过',
};
export function BatchPanel({
  projects,
  settings,
}: {
  projects: ProjectSummary[];
  settings: Settings | null;
}) {
  const [open, setOpen] = useState(false),
    [selected, setSelected] = useState<string[]>([]),
    [runs, setRuns] = useState<Batch[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [scope, setScope] = useState('all'),
    [source, setSource] = useState(settings?.sourceLanguage || 'auto'),
    [target, setTarget] = useState(settings?.targetLanguage || 'zh-CN'),
    [mode, setMode] = useState('target'),
    [translate, setTranslate] = useState(false);
  const refresh = () => api<Batch[]>('/api/batches').then(setRuns);
  useEffect(() => {
    if (!open) return;
    let alive = true,
      inflight = false;
    const update = async () => {
      if (inflight) return;
      inflight = true;
      try {
        const result = await api<Batch[]>('/api/batches');
        if (alive) setRuns(result);
      } catch (e) {
        if (alive) setError((e as Error).message);
      } finally {
        inflight = false;
      }
    };
    void update();
    const timer = setInterval(() => void update(), 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [open]);
  async function request(path: string, body: unknown = {}) {
    setBusy(true);
    setError('');
    try {
      await api(path, { method: 'POST', body: JSON.stringify(body) });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function download(id: string) {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/batches/${id}/export`);
      if (!response.ok) throw new Error((await response.json()).error);
      const url = URL.createObjectURL(await response.blob()),
        a = document.createElement('a');
      a.href = url;
      a.download = 'reviewed-batch.zip';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="workflow-tools" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>批量处理队列</summary>
      {open && (
        <>
          <p>
            统一扫描范围与语言，按项目顺序处理。翻译后集中审核，批量导出只应用已审核内容。暂停或取消队列会停止后续项目，当前翻译任务可在任务页暂停或取消。
          </p>
          <div className="tool-projects">
            <label>
              <input
                type="checkbox"
                checked={projects.length > 0 && projects.every((p) => selected.includes(p.id))}
                onChange={(e) => setSelected(e.target.checked ? projects.map((p) => p.id) : [])}
              />
              全选当前版本
            </label>
            {projects.map((p) => (
              <label key={p.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(p.id)}
                  onChange={(e) =>
                    setSelected(e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id))
                  }
                />
                {p.name}
              </label>
            ))}
          </div>
          <div className="tool-fields">
            <label>
              统一范围
              <select aria-label="批量范围" value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="core">核心内容</option>
                <option value="standard">标准内容</option>
                <option value="visible-scripts">可见脚本</option>
                <option value="all-visible">全部可见内容</option>
                <option value="all">全部内容</option>
                <option value="lua-only">仅 Lua</option>
              </select>
            </label>
            <label>
              源语言
              <input aria-label="批量源语言" value={source} onChange={(e) => setSource(e.target.value)} />
            </label>
            <label>
              目标语言
              <input aria-label="批量目标语言" value={target} onChange={(e) => setTarget(e.target.value)} />
            </label>
            <label>
              语言设定
              <select value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="target">跟随目标语言</option>
                <option value="preserve">保留原设定</option>
              </select>
            </label>
          </div>
          <label>
            <input type="checkbox" checked={translate} onChange={(e) => setTranslate(e.target.checked)} />
            扫描后排队翻译（使用当前接口，会产生模型用量）
          </label>
          <div className="tool-actions">
            <button
              disabled={
                busy || !selected.length || runs.some((r) => ['running', 'paused'].includes(r.status))
              }
              onClick={() =>
                void request('/api/batches', {
                  projectIds: selected,
                  scope,
                  sourceLanguage: source,
                  targetLanguage: target,
                  mode,
                  translate,
                })
              }
            >
              创建批量队列
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
          {runs.map((run) => (
            <section className="batch-run" key={run.id}>
              <strong>
                {labels[run.status]} · {run.options.sourceLanguage} → {run.options.targetLanguage}
              </strong>
              <div className="tool-actions">
                {['running', 'paused'].includes(run.status) && (
                  <>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void request(`/api/batches/${run.id}/${run.status === 'paused' ? 'resume' : 'pause'}`)
                      }
                    >
                      {run.status === 'paused' ? '继续队列' : '暂停队列'}
                    </button>
                    <button disabled={busy} onClick={() => void request(`/api/batches/${run.id}/cancel`)}>
                      取消队列
                    </button>
                  </>
                )}
                <button
                  disabled={busy || !run.items.some((i) => i.status === 'review')}
                  onClick={() => void download(run.id)}
                >
                  批量导出审核稿
                </button>
              </div>
              <BatchItems
                items={run.items}
                busy={busy}
                onSkip={(itemId) => void request(`/api/batches/${run.id}/skip`, { itemId })}
              />
            </section>
          ))}
        </>
      )}
    </details>
  );
}

function BatchItems({
  items,
  busy,
  onSkip,
}: {
  items: Batch['items'];
  busy: boolean;
  onSkip: (id: string) => void;
}) {
  return (
    <div className="tool-table">
      <table>
        <thead>
          <tr>
            <th>项目</th>
            <th>状态</th>
            <th>待审核</th>
            <th>操作 / 说明</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <td>{item.name}</td>
              <td>{labels[item.status]}</td>
              <td>{item.pendingReviewCount}</td>
              <td>
                <a href={`?project=${encodeURIComponent(item.projectId)}&tab=review`}>审核</a> ·{' '}
                <a href={`?project=${encodeURIComponent(item.projectId)}&tab=jobs`}>任务</a>
                {['queued', 'failed'].includes(item.status) && (
                  <button disabled={busy} onClick={() => onSkip(item.id)}>
                    跳过
                  </button>
                )}
                {item.error && <p>{item.error}</p>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
