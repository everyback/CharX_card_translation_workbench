import type { AsyncDatabase } from '../../async-db.js';
import { writeMachineDraft } from '../review/segment-state.js';

export async function completeBatch(
  db: AsyncDatabase,
  now: () => string,
  jobId: string,
  batch: { segmentId: string; jobItemId: string }[],
  translations: Map<string, { text: string; qaFlags: string[] }>,
): Promise<void> {
  const updateSegment = db.prepare(writeMachineDraft);
  const updateItem = db.prepare(
    "UPDATE job_items SET status = 'completed', last_error = NULL, updated_at = ? WHERE id = ? AND job_id = ? AND status = 'running'",
  );
  await db.transaction(async () => {
    for (const item of batch) {
      const translated = translations.get(item.segmentId);
      if (!translated) throw new Error(`缺少段落结果 ${item.segmentId}`);
      const result = await updateSegment.run(
        translated.text,
        JSON.stringify(translated.qaFlags),
        now(),
        item.segmentId,
        item.jobItemId,
        jobId,
      );
      if (result.changes > 0) await updateItem.run(now(), item.jobItemId, jobId);
      else
        await db
          .prepare(
            `UPDATE job_items SET status='cancelled', cancel_reason='manual-review', updated_at=?
        WHERE id=? AND job_id=? AND status='running'`,
          )
          .run(now(), item.jobItemId, jobId);
    }
  });
}
