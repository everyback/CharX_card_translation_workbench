import type { AsyncDatabase } from '../async-db.js';

// Snapshot the outgoing manual version in the same transaction as every edit,
// including bulk changes, explicit resets and retranslation.
export async function migrateManualHistory(db: AsyncDatabase) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS manual_history (
      id INTEGER PRIMARY KEY,
      segment_id TEXT NOT NULL REFERENCES segments(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      final_text TEXT NOT NULL,
      review_status TEXT NOT NULL,
      saved_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS manual_history_segment ON manual_history(segment_id,id DESC);
    CREATE TRIGGER IF NOT EXISTS save_manual_revision BEFORE UPDATE OF final_text,review_status ON segments
    WHEN NULLIF(TRIM(OLD.final_text),'') IS NOT NULL
      AND (NEW.final_text IS NOT OLD.final_text OR NEW.review_status <> OLD.review_status)
    BEGIN
      INSERT INTO manual_history(segment_id,revision,final_text,review_status,saved_at)
        VALUES(OLD.id,OLD.edit_revision,OLD.final_text,OLD.review_status,OLD.updated_at);
    END;
  `);
}

export async function manualHistory(db: AsyncDatabase, segmentId: string, before?: string) {
  const rows = await db
    .prepare(
      `SELECT id, revision, final_text AS text, review_status AS status, saved_at AS savedAt
    FROM manual_history WHERE segment_id=? AND id < ? ORDER BY id DESC LIMIT 21`,
    )
    .all(segmentId, before ? Number(before) : Number.MAX_SAFE_INTEGER);
  return { items: rows.slice(0, 20), next: rows.length > 20 ? rows[19].id : null };
}
