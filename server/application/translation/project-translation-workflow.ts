import { pendingTranslation } from '../review/segment-state.js';
import type { AsyncDatabase } from '../../async-db.js';
import type { TranslationJobService } from './translation-job-service.js';
const problem = (message: string, statusCode = 409) => Object.assign(new Error(message), { statusCode });
export function createProjectTranslationWorkflow(deps: {
  database: AsyncDatabase;
  jobs: TranslationJobService;
  settings: () => { apiKeyConfigured: boolean; model: string };
  scheduleJob: (id: string) => void;
}) {
  return async (projectId: string, scope: string, onCreated?: (id: string) => Promise<void>) => {
    const creation = await deps.database.transaction(async () => {
      const project = await deps.database
        .prepare('SELECT scope,status FROM projects WHERE id=?')
        .get(projectId);
      if (!project) throw problem('项目不存在。', 404);
      if (project.status === 'new' || (scope && project.scope !== scope))
        throw Object.assign(problem('翻译范围已变化，请先按所选范围重新扫描。'), {
          code: 'SCAN_SCOPE_CHANGED',
        });
      const settings = deps.settings();
      if (!settings.apiKeyConfigured || !settings.model) throw problem('请先配置 API Key 和模型名称。', 400);
      const rows = await deps.database
        .prepare(`SELECT id FROM segments WHERE project_id=? AND ${pendingTranslation} ORDER BY sort_order`)
        .all(projectId);
      if (!rows.length) throw problem('没有待翻译的已选段落。', 400);
      const result = await deps.jobs.createTranslationJob(
        projectId,
        String(project.scope),
        settings.model,
        rows.map((r) => String(r.id)),
        false,
      );
      await onCreated?.(result.jobId);
      return result;
    });
    if (creation.created) deps.scheduleJob(creation.jobId);
    return (await deps.jobs.jobById(creation.jobId))!;
  };
}
