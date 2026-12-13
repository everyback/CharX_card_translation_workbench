import { writeMachineDraft } from './segment-state.js';
import type { AsyncDatabase } from '../../async-db.js';
import type { RejectedTranslationError } from '../../domain/translation/translation-errors.js';

/** Keep the rejected output available for review without completing the running item. */
export async function saveRejectedTranslation(
  database: AsyncDatabase,
  now: () => string,
  jobId: string,
  jobItemId: string,
  error: RejectedTranslationError,
): Promise<void> {
  await database.unitOfWork(async () => {
    const result = await database.prepare(writeMachineDraft).run(
      error.translatedText, JSON.stringify(error.qaFlags), now(), error.segmentId, jobItemId, jobId);
    // The same item can retry after a QA failure until an editor takes over.
    if (result.changes) await database.prepare('UPDATE job_items SET segment_revision=segment_revision+1 WHERE id=?').run(jobItemId);
  });
}
