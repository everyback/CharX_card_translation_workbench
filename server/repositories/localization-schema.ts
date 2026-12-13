import type { AsyncDatabase } from '../async-db.js';

export async function migrateLocalization(database: AsyncDatabase) {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS project_library_links (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source_project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      PRIMARY KEY(project_id, source_project_id), CHECK(project_id <> source_project_id)
    );
    CREATE TABLE IF NOT EXISTS translation_memory_origins (
      segment_id TEXT PRIMARY KEY REFERENCES segments(id) ON DELETE CASCADE,
      source_project_id TEXT NOT NULL,
      source_segment_id TEXT NOT NULL,
      source_text TEXT NOT NULL, translation_text TEXT NOT NULL,
      context_hash TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS project_request_budgets (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      request_limit INTEGER, token_limit INTEGER,
      input_price REAL NOT NULL DEFAULT 0, output_price REAL NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS model_requests (
      id TEXT PRIMARY KEY, job_id TEXT REFERENCES jobs(id) ON DELETE CASCADE,
      provider TEXT NOT NULL, model TEXT NOT NULL, phase TEXT NOT NULL,
      status TEXT NOT NULL, http_status INTEGER, elapsed_ms INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS model_requests_job ON model_requests(job_id, created_at);
    CREATE TABLE IF NOT EXISTS client_verifications (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      artifact_hash TEXT NOT NULL, client TEXT NOT NULL, client_version TEXT NOT NULL,
      checks_json TEXT NOT NULL, notes TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(project_id, client)
    );
  `);
}
