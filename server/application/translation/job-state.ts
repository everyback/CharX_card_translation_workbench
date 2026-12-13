import type { AsyncDatabase } from '../../async-db.js';

export async function refreshJobCounts(database: AsyncDatabase, jobId: string, timestamp: string) {
  await database
    .prepare(
      `UPDATE jobs SET
    total_items = (SELECT COUNT(*) FROM job_items WHERE job_id = ? AND (status <> 'cancelled' OR cancel_reason = 'user')),
    completed_items = (SELECT COUNT(*) FROM job_items WHERE job_id = ? AND status = 'completed'),
    failed_items = (SELECT COUNT(*) FROM job_items WHERE job_id = ? AND status = 'failed'),
    updated_at = ? WHERE id = ?`,
    )
    .run(jobId, jobId, jobId, timestamp, jobId);
}

// Called inside the transaction that releases ownership or resolves failed work.
export async function reconcileReviewedJob(database: AsyncDatabase, jobId: string, timestamp: string) {
  await refreshJobCounts(database, jobId, timestamp);
  await database
    .prepare(
      `UPDATE jobs SET status = CASE
    WHEN total_items=0 THEN 'cancelled'
    WHEN total_items > completed_items + failed_items THEN status
    WHEN failed_items>0 OR post_failed_items>0 THEN 'review_with_errors'
    WHEN post_total_items>post_completed_items AND status IN ('queued','running','paused') THEN status
    ELSE 'review' END,
    last_error = CASE WHEN failed_items=0 AND post_failed_items=0 THEN NULL ELSE last_error END
    WHERE id=? AND status<>'cancelled'`,
    )
    .run(jobId);
}
