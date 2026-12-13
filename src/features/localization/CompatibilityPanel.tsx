import { useState } from 'react';
import { Button } from '@/shared/ui/button/Button';
import { api, jsonBody } from '@/shared/api/http';
interface Report {
  filename: string;
  artifactHash: string;
  contentHash: string;
  bytes: number;
  generatedAt: string;
  milliseconds: number;
  structure: { status: string; method: string; assets: number };
  keywords: { preserved: boolean; additions: number; missing: string[] };
  coverage: {
    counts: { scanned: number; protected: number; unclassified: number };
    unknownPaths: string[];
    segments: { total: number; approved: number; retained: number };
  };
  clients: Array<{
    client: string;
    status: string;
    version: string;
    checks: Record<string, string>;
    checkedAt: string | null;
    evidenceSource: string;
  }>;
}
const labels = {
  import: '导入与正文',
  worldbook: '世界书触发',
  buttons: '按钮与交互',
  resources: '图片与资源',
  request: '最终模型请求',
};
const statuses: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  'not-applicable': '不适用',
  unverified: '未验证',
};
export function CompatibilityPanel({ projectId, disabled }: { projectId: string; disabled: boolean }) {
  const [report, setReport] = useState<Report | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [client, setClient] = useState('RisuAI'),
    [version, setVersion] = useState(''),
    [notes, setNotes] = useState('');
  const [checks, setChecks] = useState<Record<string, string>>(
    Object.fromEntries(Object.keys(labels).map((key) => [key, 'unverified'])),
  );
  async function run(record = false) {
    setBusy(true);
    setError('');
    try {
      setReport(
        await api<Report>(
          `/api/projects/${projectId}/${record ? 'client-verification' : 'compatibility-report'}`,
          {
            method: record ? 'PUT' : 'POST',
            ...(record ? jsonBody({ client, version, checks, notes, contentHash: report?.contentHash }) : {}),
          },
        ),
      );
    } catch (error) {
      setReport(null);
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  function download() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'localization-report.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section className="localization-panel" aria-label="导出与客户端验收报告">
      <h3>导出与客户端验收报告</h3>
      <p>生成当前审核稿，执行导出保护检查并回读生成的文件。客户端运行结果需在实际客户端验证后记录。</p>
      <div className="localization-actions">
        <Button disabled={disabled || busy} onClick={() => void run()}>
          {busy ? '正在检查…' : '生成审核稿并检查'}
        </Button>
        {report && <Button onClick={download}>下载验收报告</Button>}
      </div>
      {error && <p role="alert">{error}</p>}
      {report && (
        <>
          <p>
            {report.filename} · {(report.bytes / 1024).toFixed(1)} KB · 检查耗时 {report.milliseconds} ms
            <br />
            报告时间：{new Date(report.generatedAt).toLocaleString()}
          </p>
          <p>
            结构与容器回读：通过。已审核 {report.coverage.segments.approved} 条，保留原文{' '}
            {report.coverage.segments.retained} 条。
            <br />
            原触发词：{report.keywords.preserved ? '已保留' : '发现缺失'}；新增别名{' '}
            {report.keywords.additions} 项。
          </p>
          <details>
            <summary>扫描覆盖与未分类字段</summary>
            <p>
              已扫描字符串 {report.coverage.counts.scanned} · 结构元数据 {report.coverage.counts.protected} ·
              未分类 {report.coverage.counts.unclassified}。未分类字段需要检查，不能据此断言已全部翻译。
            </p>
            <pre>{report.coverage.unknownPaths.join('\n') || '没有未分类字符串'}</pre>
          </details>
          <details>
            <summary>文件指纹</summary>
            <pre>
              文件 SHA256：{report.artifactHash}
              {'\n'}内容指纹：{report.contentHash}
            </pre>
          </details>
          {report.clients.map((c) => (
            <p key={c.client}>
              <strong>
                {c.client} {c.version}
              </strong>
              ：
              {c.status === 'unverified'
                ? '尚未验证'
                : c.status === 'stale'
                  ? '内容已变化，旧验收已失效'
                  : '已有用户验收记录'}
              {c.status === 'recorded' && (
                <>
                  <br />
                  {Object.entries(c.checks)
                    .map(([key, value]) => `${labels[key as keyof typeof labels]}：${statuses[value]}`)
                    .join('；')}
                </>
              )}
            </p>
          ))}
          <details>
            <summary>记录实际客户端验收</summary>
            <p>填写实际测试的客户端版本或提交号。记录绑定本次内容指纹，后续内容变化会使记录失效。</p>
            <div className="localization-actions">
              <label>
                客户端
                <select
                  value={client}
                  onChange={(e) => {
                    setClient(e.target.value);
                    setVersion('');
                    setChecks(Object.fromEntries(Object.keys(labels).map((k) => [k, 'unverified'])));
                  }}
                >
                  <option>RisuAI</option>
                  <option>SillyTavern</option>
                </select>
              </label>
              <label>
                实际版本 / 提交号
                <input value={version} onChange={(e) => setVersion(e.target.value)} />
              </label>
              {Object.entries(labels).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <select
                    value={checks[key]}
                    onChange={(e) => setChecks((c) => ({ ...c, [key]: e.target.value }))}
                  >
                    {Object.entries(statuses).map(([value, title]) => (
                      <option key={value} value={value}>
                        {title}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <textarea
              aria-label="验收说明"
              placeholder="测试场景与观察结果"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
            <Button disabled={busy || disabled || !version.trim()} onClick={() => void run(true)}>
              保存客户端验收记录
            </Button>
          </details>
        </>
      )}
    </section>
  );
}
