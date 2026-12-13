import { useState } from 'react';
import { api } from '@/shared/api/http';
import type { debugWorldbook } from '../../../server/domain/card/worldbook-debugger';
type Report = ReturnType<typeof debugWorldbook>;
const labels = { match: '关键词满足', miss: '未命中', uncertain: '待运行时确认', disabled: '已禁用' };
export function WorldbookDebugger({ projectId }: { projectId: string }) {
  const [text, setText] = useState(''),
    [client, setClient] = useState('SillyTavern'),
    [wholeWords, setWholeWords] = useState(false),
    [caseSensitive, setCaseSensitive] = useState(false),
    [result, setResult] = useState<Report | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [changed, setChanged] = useState(false),
    [page, setPage] = useState(0);
  const rows = result?.rows.filter((row) => !changed || row.changed) || [];
  async function run() {
    setBusy(true);
    setError('');
    try {
      setResult(
        await api<Report>(`/api/projects/${projectId}/worldbook-debug`, {
          method: 'POST',
          body: JSON.stringify({ text, client, wholeWords, caseSensitive }),
        }),
      );
      setPage(0);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="workflow-tools">
      <summary>世界书触发调试器</summary>
      <p>输入一段测试文本，对比原卡和当前已审核草稿的关键词条件。不会调用模型。</p>
      <div className="tool-fields">
        <label>
          客户端规则
          <select
            aria-label="触发客户端"
            value={client}
            onChange={(e) => {
              setClient(e.target.value);
              setResult(null);
            }}
          >
            <option>SillyTavern</option>
            <option>RisuAI</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={wholeWords}
            onChange={(e) => {
              setWholeWords(e.target.checked);
              setResult(null);
            }}
          />
          全局整词匹配
        </label>
        <label>
          <input
            type="checkbox"
            checked={caseSensitive}
            disabled={client === 'RisuAI'}
            onChange={(e) => {
              setCaseSensitive(e.target.checked);
              setResult(null);
            }}
          />
          全局区分大小写（ST）
        </label>
      </div>
      <textarea
        aria-label="触发测试文本"
        maxLength={20000}
        rows={3}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setResult(null);
        }}
        placeholder="输入一句话，例如：我走进了森林。"
      />
      <div className="tool-actions">
        <button disabled={busy} onClick={() => void run()}>
          {busy ? '检查中…' : '对比触发结果'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p role="status">
            规则参考：{result.client} {result.version} · {result.commit.slice(0, 12)} ·
            静态关键词检查，非真实客户端运行。
          </p>
          {result.limitations.map((t) => (
            <p className="tool-note" key={t}>
              {t}
            </p>
          ))}
          <p>
            共 {result.summary.total} 条；原卡满足 {result.summary.before} 条，审核稿满足{' '}
            {result.summary.after} 条，变化 {result.summary.changed} 条。
          </p>
          <label>
            <input
              type="checkbox"
              checked={changed}
              onChange={(e) => {
                setChanged(e.target.checked);
                setPage(0);
              }}
            />
            仅看变化
          </label>
          <div className="tool-table">
            <table>
              <thead>
                <tr>
                  <th>条目</th>
                  <th>原卡</th>
                  <th>审核稿</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(page * 40, (page + 1) * 40).map((row) => (
                  <tr key={row.path}>
                    <td>
                      {row.name}
                      <small>{row.path}</small>
                    </td>
                    {[row.before, row.after].map((side, i) => (
                      <td key={i}>
                        <strong>{labels[side.status]}</strong>
                        <p>{side.reason}</p>
                        {side.matches.map((m, j) => (
                          <span className="trigger-match" key={j}>
                            {m.kind === 'alias' ? '译名' : '原词'} ·{' '}
                            {m.group === 'secondary' ? '次词' : '主词'}：{m.key}
                          </span>
                        ))}
                        {[...side.unresolved, ...side.runtime.map((t) => `${t}需在客户端验证`)].map(
                          (t, j) => (
                            <small key={j}>{t}</small>
                          ),
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="tool-actions">
            <button disabled={page === 0} onClick={() => setPage(page - 1)}>
              上一页
            </button>
            <span>
              {page + 1} / {Math.max(1, Math.ceil(rows.length / 40))}
            </span>
            <button disabled={(page + 1) * 40 >= rows.length} onClick={() => setPage(page + 1)}>
              下一页
            </button>
          </div>
          {!rows.length && <p>没有符合条件的世界书条目。</p>}
        </>
      )}
    </details>
  );
}
