import { useEffect, useState } from 'react';
import { api } from '@/shared/api/http';
import { staticPreviewDocument } from './static-preview';
type Preview = { rows: { path: string; before: string; after: string }[]; truncated: boolean; note: string };
type Resource = {
  path: string;
  displayName: string;
  kind: string;
  mimeType: string;
  imageCandidate?: { status: string };
};
const raster = /^image\/(png|jpeg|gif|webp)$/;
async function imageData(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('资源读取失败');
  const blob = await response.blob();
  if (!raster.test(blob.type) || blob.size > 12 * 1024 * 1024) return '';
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
export function ContentPreview({ projectId }: { projectId: string }) {
  const [data, setData] = useState<Preview | null>(null),
    [resources, setResources] = useState<Resource[]>([]),
    [selected, setSelected] = useState(''),
    [resource, setResource] = useState(''),
    [width, setWidth] = useState(480),
    [frames, setFrames] = useState<string[]>([]),
    [pictures, setPictures] = useState<string[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    setError('');
    try {
      const [preview, assets] = await Promise.all([
        api<Preview>(`/api/projects/${projectId}/content-preview`),
        api<{ resources: Resource[] }>(`/api/projects/${projectId}/resources`),
      ]);
      setData(preview);
      setSelected(preview.rows[0]?.path || '');
      setResources(assets.resources.filter((r) => r.kind === 'image' && raster.test(r.mimeType)));
      setFrames([]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const row = data?.rows.find((r) => r.path === selected);
    if (!row) return;
    let alive = true;
    setFrames([]);
    void (async () => {
      const refs = new Set<string>();
      for (const source of [row.before, row.after]) {
        const t = document.createElement('template');
        t.innerHTML = source;
        t.content.querySelectorAll('img').forEach((img) => refs.add(img.getAttribute('src') || ''));
      }
      const before: Record<string, string> = {},
        after: Record<string, string> = {};
      // Bound embedded resource work; additional resources remain visible as placeholders.
      for (const ref of Array.from(refs).slice(0, 12)) {
        const normalized = ref.replace(/^\{\{(?:raw|image)::(.*?)\}\}$/, '$1').replace(/^embeded:\/\//, '');
        const asset = resources.find((r) => r.path === normalized || r.displayName === normalized);
        if (!asset) continue;
        try {
          before[ref] = await imageData(
            `/api/projects/${projectId}/resources/file?path=${encodeURIComponent(asset.path)}`,
          );
          after[ref] =
            asset.imageCandidate?.status === 'confirmed'
              ? await imageData(
                  `/api/projects/${projectId}/resources/image-edit/file?path=${encodeURIComponent(asset.path)}`,
                )
              : before[ref];
        } catch {
          /* An unavailable asset remains a visible placeholder. */
        }
      }
      if (alive)
        setFrames([staticPreviewDocument(row.before, before), staticPreviewDocument(row.after, after)]);
    })().catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [data, selected, resources, projectId]);
  useEffect(() => {
    let alive = true;
    setPictures([]);
    const asset = resources.find((r) => r.path === resource);
    if (!asset) return;
    void Promise.all([
      imageData(`/api/projects/${projectId}/resources/file?path=${encodeURIComponent(resource)}`),
      imageData(
        `/api/projects/${projectId}/resources/${asset.imageCandidate?.status === 'confirmed' ? 'image-edit/' : ''}file?path=${encodeURIComponent(resource)}`,
      ),
    ])
      .then((p) => alive && setPictures(p))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [resource, resources, projectId]);
  return (
    <details className="workflow-tools">
      <summary>可见内容对比预览</summary>
      <p>
        静态预览：并排检查已审核文字、按钮标签及图片。脚本、按钮动作和客户端宏不执行；外部资源不联网加载。
      </p>
      <div className="tool-actions">
        <button disabled={busy} onClick={() => void load()}>
          {busy ? '读取中…' : '加载 / 刷新预览'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>{data.note}</p>
          {data.truncated && <p>内容较多，已限制为前 300 个字段、每字段 100000 字。</p>}
          <div className="tool-fields">
            <label>
              可见字段
              <select aria-label="预览字段" value={selected} onChange={(e) => setSelected(e.target.value)}>
                {data.rows.map((row) => (
                  <option key={row.path}>{row.path}</option>
                ))}
              </select>
            </label>
            <label>
              每侧视口宽度
              <select aria-label="预览宽度" value={width} onChange={(e) => setWidth(Number(e.target.value))}>
                <option value={320}>320 px</option>
                <option value={480}>480 px</option>
                <option value={768}>768 px</option>
              </select>
            </label>
          </div>
          {!data.rows.length && <p>未发现可预览文字。</p>}
          <div className="preview-scroll">
            <div className="preview-pair" style={{ gridTemplateColumns: `repeat(2,${width}px)` }}>
              {frames.map((doc, i) => (
                <div key={i}>
                  <strong>{i === 0 ? '原卡' : '已审核草稿'}</strong>
                  <iframe
                    title={i === 0 ? '原卡静态预览' : '审核稿静态预览'}
                    sandbox=""
                    referrerPolicy="no-referrer"
                    srcDoc={doc}
                    style={{ width, height: 420 }}
                  />
                </div>
              ))}
            </div>
          </div>
          <label>
            图片资源对比
            <select aria-label="图片资源对比" value={resource} onChange={(e) => setResource(e.target.value)}>
              <option value="">选择图片</option>
              {resources.map((r) => (
                <option key={r.path} value={r.path}>
                  {r.displayName}
                  {r.imageCandidate?.status === 'confirmed' ? '（已确认替换）' : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="preview-pictures">
            {pictures.map(
              (src, i) =>
                src && (
                  <figure key={i}>
                    <figcaption>{i === 0 ? '原资源' : '审核后资源'}</figcaption>
                    <img src={src} alt={i === 0 ? '原资源' : '审核后资源'} />
                  </figure>
                ),
            )}
          </div>
        </>
      )}
    </details>
  );
}
