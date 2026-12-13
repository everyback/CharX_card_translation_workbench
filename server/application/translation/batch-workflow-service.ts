import { pendingTranslation } from '../review/segment-state.js';
import { randomUUID } from 'node:crypto';
import { strToU8 } from 'fflate';
import { createBatchArchive, ArchiveWriteError } from '../export/batch-archive.js';
import type { AsyncDatabase } from '../../async-db.js';
import type { ScopePreset } from '../../domain/card/card.js';
import type { ExportPayload } from '../export/export-service.js';
const scopes = ['core', 'standard', 'visible-scripts', 'all-visible', 'all', 'lua-only'];
const problem = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });
interface Options {
  scope: ScopePreset;
  sourceLanguage: string;
  targetLanguage: string;
  mode: 'target' | 'preserve';
  translate: boolean;
}
export function createBatchWorkflowService(deps: {
  database: AsyncDatabase;
  clock: () => string;
  provider: () => string;
  scan: (
    id: string,
    scope: ScopePreset,
    batch: { sourceLanguage: string; beforeCommit: () => Promise<void> },
  ) => Promise<unknown>;
  start: (
    id: string,
    scope: string,
    onCreated?: (id: string) => Promise<void>,
  ) => Promise<Record<string, unknown>>;
  exportProject: (id: string) => Promise<ExportPayload>;
}) {
  const { database: db, clock } = deps;
  let ticking = false,
    stopped = false;
  let running: Promise<void> | undefined;
  // Historical queues stop ticking. Resolve their child jobs on every read and export.
  const itemStatus = `CASE
    WHEN b.status IN ('translating','failed') AND j.status='review' THEN 'review'
    WHEN b.status='translating' AND (j.id IS NULL OR j.status IN ('failed','cancelled','review_with_errors')) THEN 'failed'
    ELSE b.status END`;
  async function list() {
    const rows = await db
      .prepare(
        'SELECT id,status,options_json,created_at AS createdAt FROM batch_runs ORDER BY created_at DESC LIMIT 50',
      )
      .all();
    return Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        status: r.status,
        options: JSON.parse(String(r.options_json)),
        createdAt: r.createdAt,
        items: await db
          .prepare(
            `SELECT b.id,b.project_id AS projectId,COALESCE(p.name,'已删除的项目') AS name,
      ${itemStatus} AS status,b.job_id AS jobId,
      CASE WHEN j.status='review' THEN NULL ELSE b.error END AS error,
      (SELECT COUNT(*) FROM segments s WHERE s.project_id=b.project_id AND s.review_status='pending' AND s.in_scope=1) AS pendingReviewCount
      FROM batch_items b LEFT JOIN jobs j ON j.id=b.job_id LEFT JOIN projects p ON p.id=b.project_id WHERE batch_id=? ORDER BY position`,
          )
          .all(r.id),
      })),
    );
  }
  async function create(input: Record<string, unknown>) {
    const ids = Array.isArray(input.projectIds)
      ? [...new Set(input.projectIds.filter((v): v is string => typeof v === 'string'))]
      : [];
    if (!ids.length || ids.length > 1000) throw problem('请选择 1 至 1000 个项目。');
    const options: Options = {
      scope: input.scope as ScopePreset,
      sourceLanguage: String(input.sourceLanguage || 'auto').trim(),
      targetLanguage: String(input.targetLanguage || '').trim(),
      mode: input.mode === 'preserve' ? 'preserve' : 'target',
      translate: input.translate === true,
    };
    if (
      !scopes.includes(options.scope) ||
      !options.targetLanguage ||
      options.targetLanguage.length > 80 ||
      options.sourceLanguage.length > 80
    )
      throw problem('请选择范围并填写有效语言。');
    const id = randomUUID();
    await db.transaction(async () => {
      if (await db.prepare("SELECT id FROM batch_runs WHERE status IN ('running','paused') LIMIT 1").get())
        throw problem('请先完成或取消现有批量队列。', 409);
      for (const projectId of ids) {
        if (!(await db.prepare('SELECT id FROM projects WHERE id=?').get(projectId)))
          throw problem('选择的项目已不存在，请刷新。', 404);
        if (
          await db
            .prepare("SELECT id FROM jobs WHERE project_id=? AND status IN ('queued','running','paused')")
            .get(projectId)
        )
          throw problem('所选项目中仍有翻译任务，请先结束。', 409);
      }
      await db
        .prepare('INSERT INTO batch_runs VALUES (?,?,?,?,?,?)')
        .run(id, 'running', JSON.stringify(options), deps.provider(), clock(), clock());
      for (let index = 0; index < ids.length; index++)
        await db
          .prepare('INSERT INTO batch_items(id,batch_id,project_id,position,status) VALUES (?,?,?,?,?)')
          .run(randomUUID(), id, ids[index], index, 'queued');
    });
    return { id };
  }
  async function action(id: string, action: string, itemId?: string) {
    await db.transaction(async () => {
      const run = await db.prepare('SELECT * FROM batch_runs WHERE id=?').get(id);
      if (!run) throw problem('批量队列不存在。', 404);
      if (action === 'skip') {
        const result = await db
          .prepare(
            "UPDATE batch_items SET status='skipped',error=NULL WHERE batch_id=? AND id=? AND status IN ('queued','failed')",
          )
          .run(id, itemId || '');
        if (!result.changes) throw problem('只能跳过尚未开始或已失败的项目。', 409);
      } else {
        if (!['pause', 'resume', 'cancel'].includes(action)) throw problem('无效操作。');
        if (!['running', 'paused'].includes(String(run.status))) throw problem('此队列已结束。', 409);
        if (action === 'resume' && run.provider_identity !== deps.provider())
          throw problem('接口已变化，请选择创建队列时的接口，或新建队列。', 409);
        await db
          .prepare('UPDATE batch_runs SET status=?,updated_at=? WHERE id=?')
          .run(action === 'pause' ? 'paused' : action === 'resume' ? 'running' : 'cancelled', clock(), id);
        if (action === 'cancel')
          await db
            .prepare(
              "UPDATE batch_items SET status='skipped' WHERE batch_id=? AND status IN ('queued','scanning')",
            )
            .run(id);
      }
    });
    return { ok: true };
  }
  async function tickWork() {
    const run = await db
      .prepare("SELECT * FROM batch_runs WHERE status='running' ORDER BY created_at LIMIT 1")
      .get();
    if (!run) return;
    const active = await db
      .prepare(
        "SELECT b.*,j.status AS job_status FROM batch_items b LEFT JOIN jobs j ON j.id=b.job_id WHERE batch_id=? AND b.status='translating' ORDER BY position LIMIT 1",
      )
      .get(run.id);
    if (active) {
      if (['queued', 'running'].includes(String(active.job_status))) return;
      if (active.job_status === 'paused') {
        await action(String(run.id), 'pause');
        return;
      }
      await db
        .prepare('UPDATE batch_items SET status=?,error=? WHERE id=?')
        .run(
          active.job_status === 'review' ? 'review' : 'failed',
          active.job_status === 'review' ? null : '翻译任务未全部完成，请打开任务页检查后重试。',
          active.id,
        );
      return;
    }
    const item = await db
      .prepare("SELECT * FROM batch_items WHERE batch_id=? AND status='queued' ORDER BY position LIMIT 1")
      .get(run.id);
    if (!item) {
      await db
        .prepare("UPDATE batch_runs SET status='completed',updated_at=? WHERE id=? AND status='running'")
        .run(clock(), run.id);
      return;
    }
    const options = JSON.parse(String(run.options_json)) as Options;
    try {
      await db.transaction(async () => {
        const current = await db.prepare('SELECT status FROM batch_runs WHERE id=?').get(run.id);
        if (current?.status !== 'running' || run.provider_identity !== deps.provider())
          throw problem('队列已暂停或接口变化。', 409);
        const claimed = await db
          .prepare("UPDATE batch_items SET status='scanning' WHERE id=? AND status='queued'")
          .run(item.id);
        if (!claimed.changes) throw problem('此项目已跳过或正在处理。', 409);
      });
      await deps.scan(String(item.project_id), options.scope, {
        sourceLanguage: options.sourceLanguage,
        beforeCommit: async () => {
          const state = await db.prepare('SELECT status FROM batch_runs WHERE id=?').get(run.id);
          if (state?.status !== 'running') throw problem('队列已暂停。', 409);
          const project = await db
            .prepare('SELECT source_language,target_language,language_behavior_mode FROM projects WHERE id=?')
            .get(item.project_id);
          if (!project) throw problem('项目已删除。', 404);
          const differs =
            project.source_language !== options.sourceLanguage ||
            project.target_language !== options.targetLanguage ||
            project.language_behavior_mode !== options.mode;
          if (
            differs &&
            (await db
              .prepare(
                `SELECT id FROM segments WHERE project_id=? AND (translated_text IS NOT NULL OR final_text IS NOT NULL) LIMIT 1`,
              )
              .get(item.project_id))
          )
            throw problem('已有译文的语言设定不同；为避免混用，请先创建新版本或统一语言。', 409);
          await db
            .prepare(
              'UPDATE projects SET source_language=?,target_language=?,language_behavior_mode=?,updated_at=? WHERE id=?',
            )
            .run(options.sourceLanguage, options.targetLanguage, options.mode, clock(), item.project_id);
        },
      });
      const pending = await db
        .prepare(`SELECT id FROM segments WHERE project_id=? AND ${pendingTranslation} LIMIT 1`)
        .get(item.project_id);
      if (options.translate && pending)
        await deps.start(String(item.project_id), options.scope, async (jobId) => {
          const current = await db.prepare('SELECT status FROM batch_runs WHERE id=?').get(run.id);
          if (current?.status !== 'running') throw problem('队列已暂停。', 409);
          const result = await db
            .prepare("UPDATE batch_items SET status='translating',job_id=? WHERE id=? AND status='scanning'")
            .run(jobId, item.id);
          if (!result.changes) throw problem('此项目的队列状态已变化。', 409);
        });
      else
        await db
          .prepare("UPDATE batch_items SET status='review' WHERE id=? AND status='scanning'")
          .run(item.id);
    } catch (error) {
      const current = await db.prepare('SELECT status FROM batch_runs WHERE id=?').get(run.id);
      if (current?.status === 'running')
        await db
          .prepare(
            "UPDATE batch_items SET status='failed',error=? WHERE id=? AND status IN ('queued','scanning')",
          )
          .run(
            (error as { statusCode?: number }).statusCode
              ? (error as Error).message
              : '项目处理失败；可单独打开项目检查。',
            item.id,
          );
      else
        await db
          .prepare("UPDATE batch_items SET status=? WHERE id=? AND status='scanning'")
          .run(current?.status === 'paused' ? 'queued' : 'skipped', item.id);
    }
  }
  async function tick() {
    if (ticking || stopped) return;
    ticking = true;
    running = tickWork();
    try {
      await running;
    } finally {
      ticking = false;
      running = undefined;
    }
  }
  async function recover() {
    await db.transaction(async () => {
      await db.prepare("UPDATE batch_runs SET status='paused' WHERE status='running'").run();
      await db
        .prepare(
          "UPDATE batch_items SET status=CASE WHEN (SELECT status FROM batch_runs WHERE id=batch_id)='paused' THEN 'queued' ELSE 'skipped' END WHERE status='scanning'",
        )
        .run();
    });
  }
  async function close() {
    stopped = true;
    await running;
  }
  async function exportBatch(id: string) {
    if (!(await db.prepare('SELECT id FROM batch_runs WHERE id=?').get(id)))
      throw problem('队列不存在。', 404);
    const items = await db
      .prepare(
        `SELECT b.project_id, ${itemStatus} AS status FROM batch_items b LEFT JOIN jobs j ON j.id=b.job_id WHERE b.batch_id=? ORDER BY b.position`,
      )
      .all(id);
    return createBatchArchive(async (add) => {
      const manifest: unknown[] = [];
      let size = 0;
      for (const [i, item] of items.entries()) {
        try {
          if (item.status !== 'review') {
            manifest.push({ projectId: item.project_id, status: item.status, exported: false });
            continue;
          }
          const output = await deps.exportProject(String(item.project_id));
          const bytes = typeof output.body === 'string' ? strToU8(output.body) : output.body;
          size += bytes.byteLength;
          if (size > 256 * 1024 * 1024) throw problem('批量导出超过 256 MiB，请分批导出。', 413);
          const filename = `${i + 1}-${output.filename.replace(/[\\/<>:"|?*\x00-\x1f]/g, '_')}`;
          await add(filename, bytes);
          manifest.push({
            projectId: item.project_id,
            filename,
            exported: true,
            note: '仅应用已审核内容，未审核内容保留原文',
          });
        } catch (error) {
          if ((error as { statusCode?: number }).statusCode === 413 || error instanceof ArchiveWriteError)
            throw error;
          manifest.push({
            projectId: item.project_id,
            exported: false,
            error: (error as { statusCode?: number }).statusCode ? (error as Error).message : '导出检查失败',
          });
        }
      }
      await add('manifest.json', strToU8(JSON.stringify(manifest, null, 2)));
    });
  }
  return { list, create, action, tick, recover, close, exportBatch };
}
