import { useRef, useState } from 'react';
import { History } from 'lucide-react';
import { api } from '@/shared/api/http';
import type { Segment } from '@/shared/types';
import { Button } from '@/shared/ui/button/Button';
import { STATUS_LABELS } from '@/entities/project/model/status-labels';
import './manual-history.css';

type Revision = {
  id: number;
  revision: number;
  text: string;
  savedAt: string;
  status: Segment['reviewStatus'];
};
type Props = {
  segment: Segment;
  draft: string;
  disabled: boolean;
  restore: (text: string) => Promise<void> | undefined;
};

export function ManualHistory({ segment, draft, disabled, restore }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<Revision[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [chosen, setChosen] = useState<Revision>();
  async function load(cursor?: number) {
    setError('');
    setBusy(true);
    if (!cursor) {
      setItems([]);
      setNext(null);
      setChosen(undefined);
      dialog.current?.showModal();
    }
    try {
      const page = await api<{ items: Revision[]; next: number | null }>(
        `/api/segments/${segment.id}/history${cursor ? '?before=' + cursor : ''}`,
      );
      setItems((current) => (cursor ? [...current, ...page.items] : page.items));
      setNext(page.next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant="outline" disabled={disabled || busy} onClick={() => void load()}>
        <History size={16} />
        修改历史
      </Button>
      <dialog className="manual-history" ref={dialog} aria-label="人工译文修改历史">
        <header>
          <strong>人工译文修改历史</strong>
          <Button variant="outline" onClick={() => dialog.current?.close()}>
            关闭
          </Button>
        </header>
        <p>{segment.pathLabel}</p>
        {chosen ? (
          <>
            <strong>当前编辑内容</strong>
            <pre>{draft || '（空）'}</pre>
            <strong>将恢复的版本 · {new Date(chosen.savedAt).toLocaleString()}</strong>
            <pre>{chosen.text}</pre>
            <p>恢复会替换编辑框中的内容，保存为待审核草稿。已保存的人工稿仍可在历史中找回。</p>
            <footer>
              <Button variant="outline" onClick={() => setChosen(undefined)}>
                返回列表
              </Button>
              <Button
                variant="default"
                disabled={disabled}
                onClick={() => {
                  dialog.current?.close();
                  void restore(chosen.text);
                }}
              >
                恢复为待审核草稿
              </Button>
            </footer>
          </>
        ) : (
          <>
            {items.map((item) => (
              <article key={item.id}>
                <header>
                  <span>
                    {new Date(item.savedAt).toLocaleString()} · {STATUS_LABELS[item.status]}
                  </span>
                  <Button variant="outline" onClick={() => setChosen(item)}>
                    对比并恢复
                  </Button>
                </header>
                <pre>{item.text}</pre>
              </article>
            ))}
            {!busy && !error && !items.length && (
              <p>暂无旧版本。已保存的人工稿被修改或清空后会出现在这里。</p>
            )}
            {next && (
              <Button variant="outline" disabled={busy} onClick={() => void load(next)}>
                加载更早版本
              </Button>
            )}
            {busy && <p>正在读取历史…</p>}
            {error && <p role="alert">{error}</p>}
          </>
        )}
      </dialog>
    </>
  );
}
