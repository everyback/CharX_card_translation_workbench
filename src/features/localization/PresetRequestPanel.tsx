import { useState } from 'react';
import type { PresetProjectView } from '@/features/preset/model/types';

export function PresetRequestPanel({ items }: { items: NonNullable<PresetProjectView['requestPreview']> }) {
  const [enabled, setEnabled] = useState<string[]>([]);
  const keys = [...new Set(items.flatMap((item) => (item.toggleKey ? [item.toggleKey] : [])))];
  const visible = items.filter((item) => !item.toggleKey || enabled.includes(item.toggleKey));
  return (
    <details className="localization-panel">
      <summary>请求模板顺序预览 · {visible.length} 项</summary>
      <p>
        展示转换后的模板顺序与可选开关。角色、聊天记录、世界书、宏、脚本和上下文裁剪由客户端在运行时处理；此处不执行，也不发送模型请求。
      </p>
      {keys.map((key) => (
        <label key={key}>
          <input
            type="checkbox"
            checked={enabled.includes(key)}
            onChange={(e) =>
              setEnabled(e.target.checked ? [...enabled, key] : enabled.filter((k) => k !== key))
            }
          />{' '}
          {key}
          <br />
        </label>
      ))}
      {visible.map((item) => (
        <article key={item.index}>
          <strong>
            #{item.index + 1} · {item.type} · {item.role}
          </strong>
          <pre>{item.text || `[运行时插入 ${item.type}]`}</pre>
          {!!item.unresolved.length && <small>待客户端解析：{item.unresolved.join('、')}</small>}
        </article>
      ))}
    </details>
  );
}
