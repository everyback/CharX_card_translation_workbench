import { useEffect, useState } from 'react';
import { Button } from '@/shared/ui/button/Button';
import { api, jsonBody } from '@/shared/api/http';
import { useLocalResource } from './useLocalResource';
interface Budget {
  requestLimit: number | null;
  tokenLimit: number | null;
  inputPrice: number;
  outputPrice: number;
}
interface Usage {
  budget: Budget;
  jobs: Array<{
    jobId: string;
    model: string;
    requests: number;
    rateLimited: number;
    failedRequests: number;
    unknownUsage: number;
    totalTokens: number;
    estimatedCost: number;
    requestMilliseconds: number;
  }>;
}
export function UsagePanel({ projectId, revision = '' }: { projectId: string; revision?: string }) {
  const resource = useLocalResource<Usage>(`/api/projects/${projectId}/request-usage`, revision);
  const [values, setValues] = useState({ requestLimit: '', tokenLimit: '', inputPrice: '', outputPrice: '' });
  const [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  useEffect(() => {
    if (resource.data && !dirty)
      setValues(
        Object.fromEntries(
          Object.entries(resource.data.budget).map(([key, value]) => [
            key,
            value === null ? '' : String(value),
          ]),
        ) as typeof values,
      );
  }, [resource.data, dirty]);
  async function save() {
    setBusy(true);
    setMessage('');
    try {
      await api(`/api/projects/${projectId}/request-budget`, { method: 'PUT', ...jsonBody(values) });
      setDirty(false);
      resource.refresh();
      setMessage('预算已保存，应用于本项目每个任务。恢复任务会继续累计已有请求。');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="localization-panel" open>
      <summary>请求用量与预算</summary>
      <div className="localization-actions">
        {Object.entries({
          requestLimit: '每任务请求上限',
          tokenLimit: '已知 Token 停止阈值',
          inputPrice: '输入单价 / 百万 Token',
          outputPrice: '输出单价 / 百万 Token',
        }).map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              aria-label={label}
              type="number"
              min="0"
              step={key.endsWith('Price') ? 'any' : '1'}
              placeholder={key.endsWith('Limit') ? '不限' : '0'}
              value={values[key as keyof typeof values]}
              onChange={(e) => {
                setDirty(true);
                setValues((v) => ({ ...v, [key]: e.target.value }));
              }}
            />
          </label>
        ))}
        <Button disabled={busy || !dirty} onClick={() => void save()}>
          保存预算
        </Button>
        <Button onClick={resource.refresh}>刷新用量</Button>
      </div>
      <p>
        请求上限包含失败和重试，发出前原子检查。Token
        阈值依据供应商已返回用量，达到后停止新请求；在途请求仍可完成。未返回用量的请求无法计入 Token
        阈值。费用按当前填写单价估算。
      </p>
      {(resource.error || message) && <p role="status">{resource.error || message}</p>}
      <div className="localization-scroll">
        {resource.data?.jobs.map((j) => (
          <div className="localization-row" key={j.jobId}>
            <span>
              {j.model} · 请求 {j.requests} · 失败 {j.failedRequests} · 限流 {j.rateLimited}
              <br />
              已知 Token {j.totalTokens} · 用量未知 {j.unknownUsage} 次 · 估算 {j.estimatedCost.toFixed(6)} ·
              请求累计 {(j.requestMilliseconds / 1000).toFixed(1)} 秒
            </span>
          </div>
        ))}
      </div>
    </details>
  );
}
