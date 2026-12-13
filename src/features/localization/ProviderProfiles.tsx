import { useEffect, useState } from 'react';
import { api } from '@/shared/api/http';
import type { Settings } from '@/shared/types';
type Profile = {
  id: string;
  name: string;
  apiBaseUrl: string;
  model: string;
  apiKeyConfigured: boolean;
  streamingEnabled: boolean;
};
type Profiles = { activeId: string; profiles: Profile[] };
const blank = {
  id: '',
  name: '',
  apiBaseUrl: '',
  model: '',
  apiKey: '',
  apiKeyConfigured: false,
  streamingEnabled: false,
};
export function ProviderProfiles({ onActivate }: { onActivate: (settings: Settings) => void }) {
  const [data, setData] = useState<Profiles>({ activeId: '', profiles: [] }),
    [form, setForm] = useState(blank),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  useEffect(() => {
    let alive = true;
    api<Profiles>('/api/provider-profiles')
      .then((d) => {
        if (alive) {
          setData(d);
          setForm({ ...d.profiles.find((p) => p.id === d.activeId)!, apiKey: '' });
        }
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []);
  async function action(kind: 'save' | 'select' | 'delete') {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api<Profiles>(
        kind === 'save'
          ? '/api/provider-profiles'
          : `/api/provider-profiles/${form.id}${kind === 'select' ? '/select' : ''}`,
        {
          method: kind === 'delete' ? 'DELETE' : 'POST',
          ...(kind === 'save' ? { body: JSON.stringify({ ...form, id: form.id || undefined }) } : {}),
        },
      );
      setData(result);
      if (kind === 'select') {
        onActivate(await api<Settings>('/api/settings'));
        setNotice('已切换；后续新任务使用此接口。');
      } else if (kind === 'save') {
        const saved = form.id ? result.profiles.find((p) => p.id === form.id) : result.profiles.at(-1);
        setForm({ ...saved!, apiKey: '' });
        setNotice('接口已保存。点击“使用此接口”才会切换。');
        if (saved?.id === result.activeId) onActivate(await api<Settings>('/api/settings'));
      } else {
        setForm(blank);
        setNotice('接口已删除。');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="workflow-tools wide">
      <summary>保存多套接口与切换</summary>
      <p>一次只使用当前接口，不自动试译或切换备用接口。运行中或已暂停的任务结束后才能切换。</p>
      <label>
        已保存接口
        <select
          aria-label="已保存接口"
          value={form.id}
          onChange={(e) => {
            const p = data.profiles.find((p) => p.id === e.target.value);
            setForm(p ? { ...p, apiKey: '' } : blank);
            setNotice('');
          }}
        >
          <option value="">新建接口</option>
          {data.profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.id === data.activeId ? '（当前使用）' : ''}
            </option>
          ))}
        </select>
      </label>
      <div className="tool-fields">
        <label>
          配置名称
          <input
            aria-label="接口配置名称"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </label>
        <label>
          接口地址
          <input
            aria-label="保存接口地址"
            value={form.apiBaseUrl}
            onChange={(e) => setForm({ ...form, apiBaseUrl: e.target.value })}
          />
        </label>
        <label>
          模型
          <input
            aria-label="保存接口模型"
            value={form.model}
            onChange={(e) => setForm({ ...form, model: e.target.value })}
          />
        </label>
        <label>
          API Key
          <input
            aria-label="保存接口密钥"
            type="password"
            autoComplete="off"
            value={form.apiKey}
            placeholder={form.apiKeyConfigured ? '同源地址留空保留，切换来源需重新填写' : '输入密钥'}
            onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={form.streamingEnabled}
            onChange={(e) => setForm({ ...form, streamingEnabled: e.target.checked })}
          />
          流式响应
        </label>
      </div>
      <div className="tool-actions">
        <button disabled={busy} onClick={() => void action('save')}>
          保存接口配置
        </button>
        <button
          disabled={busy || !form.id || form.id === data.activeId}
          onClick={() => void action('select')}
        >
          使用此接口
        </button>
        <button
          disabled={busy || !form.id || form.id === data.activeId}
          onClick={() => void action('delete')}
        >
          删除接口配置
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}
