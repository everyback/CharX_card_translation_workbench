import type { AsyncDatabase } from '../../async-db.js';
// Ordinary runs may only claim untouched work. Explicit retranslation clears a selection first.
export const pendingTranslation = `in_scope = 1 AND included = 1
  AND review_status IN ('untranslated','rejected') AND NULLIF(TRIM(final_text), '') IS NULL
  AND path_label <> '$module.namespace'`;

export function manualReviewStatus(previous: string, requested: string, finalText: unknown) {
  if (requested === 'approved' || requested === 'rejected' || requested === 'pending') return requested;
  if (typeof finalText === 'string') return finalText.trim() ? 'pending' : 'untranslated';
  return requested === 'untranslated' ? requested : previous;
}

// Both accepted and QA-rejected responses must still own the same edit revision.
export const writeMachineDraft = `UPDATE segments
  SET translated_text = ?, final_text = NULL, edit_revision=edit_revision+1, review_status = 'pending', qa_flags = ?, updated_at = ?
  WHERE id = ? AND review_status <> 'approved' AND NULLIF(TRIM(final_text), '') IS NULL
    AND EXISTS (SELECT 1 FROM job_items WHERE id = ? AND job_id = ?
      AND segment_id = segments.id AND status = 'running' AND segment_revision = segments.edit_revision)`;

export const reuseDraft = `UPDATE segments SET translated_text = ?, review_status = 'pending',
  edit_revision = edit_revision + 1, updated_at = ?
  WHERE id = ? AND review_status = 'untranslated' AND translated_text IS NULL AND final_text IS NULL`;

export const resetDraft = `UPDATE segments SET edit_revision = edit_revision + 1, translated_text = NULL,
  final_text = NULL, review_status = 'untranslated', qa_flags = '[]', updated_at = ? WHERE id = ?`;

export const approveDraft = `UPDATE segments SET review_status = 'approved',
  edit_revision = edit_revision + 1, updated_at = ? WHERE id = ?`;

export const editConflict = '其他窗口或翻译任务已更新段落，请刷新后核对并重试。';

export function checkRevisions(rows: { id: unknown; edit_revision: unknown }[], expected: unknown) {
  if (expected === undefined) return;
  if (
    !expected ||
    typeof expected !== 'object' ||
    rows.some((row) => (expected as Record<string, unknown>)[String(row.id)] !== row.edit_revision)
  ) {
    throw Object.assign(new Error(editConflict), { statusCode: 409, code: 'EDIT_CONFLICT' });
  }
}

export async function checkSelectedRevisions(
  database: AsyncDatabase,
  projectId: string,
  ids: readonly string[],
  expected: unknown,
) {
  if (expected === undefined) return;
  const rows = await database
    .prepare<{ id: string; edit_revision: number }>(
      `SELECT id,edit_revision FROM segments
    WHERE project_id=? AND id IN (SELECT value FROM json_each(?))`,
    )
    .all(projectId, JSON.stringify(ids));
  checkRevisions(rows, expected);
  if (rows.length !== new Set(ids).size) throw Object.assign(new Error(editConflict), { statusCode: 409 });
}

export async function changeManualDrafts(
  db: AsyncDatabase,
  projectId: string,
  ids: string[],
  action: 'clear-manual' | 'copy-machine',
  expected: unknown,
  timestamp: string,
  takeOver: (id: string, label: string) => Promise<void>,
) {
  let updated = 0;
  const copyMachine = db.prepare(`
    UPDATE segments
    SET edit_revision = edit_revision + 1, final_text = translated_text,
        review_status = CASE WHEN translated_text IS NULL OR TRIM(translated_text) = '' THEN review_status ELSE 'pending' END,
        qa_flags = CASE WHEN translated_text IS NULL OR TRIM(translated_text) = '' THEN qa_flags ELSE json_insert(CASE WHEN json_valid(qa_flags) THEN qa_flags ELSE '[]' END, '$[#]', '已批量载入机器译文，待人工确认') END,
        updated_at = ?
    WHERE id = ? AND project_id = ?
  `);
  const clearManual = db.prepare(
    "UPDATE segments SET edit_revision = edit_revision + 1, final_text = NULL, review_status = CASE WHEN translated_text IS NULL OR TRIM(translated_text) = '' THEN 'untranslated' ELSE 'pending' END, updated_at = ? WHERE id = ? AND project_id = ?",
  );
  await db.transaction(async () => {
    await checkSelectedRevisions(db, projectId, ids, expected);
    for (const idValue of ids) {
      if (
        action === 'copy-machine' &&
        !(await db
          .prepare("SELECT id FROM segments WHERE id=? AND TRIM(COALESCE(translated_text,''))<>''")
          .get(idValue))
      )
        continue;
      updated++;
      await takeOver(idValue, '批量审核操作');
      if (action === 'copy-machine') await copyMachine.run(timestamp, idValue, projectId);
      else await clearManual.run(timestamp, idValue, projectId);
    }
  });
  return updated;
}
