import type { AsyncDatabase } from '../async-db.js';
export async function migrateWorkflowTools(database: AsyncDatabase) {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS job_provider_bindings (
      job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      identity TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS batch_runs (
      id TEXT PRIMARY KEY, status TEXT NOT NULL, options_json TEXT NOT NULL,
      provider_identity TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS batch_items (
      id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES batch_runs(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL, position INTEGER NOT NULL, status TEXT NOT NULL,
      job_id TEXT, error TEXT, UNIQUE(batch_id, project_id)
    );
    CREATE INDEX IF NOT EXISTS batch_items_order ON batch_items(batch_id,position);
  `);
}
