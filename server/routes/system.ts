import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { PROJECT_TITLE_COLUMNS, PROJECT_VERSION_COLUMNS } from '../repositories/project-queries.js';
import { readWorkflowProgress } from '../repositories/workflow-progress.js';
import { listAvailableModels, publicSettings, updateSettings, providerProfiles } from '../scheduler.js';

let dashboardCache: { expiresAt: number; value: {
  projects: number;
  pendingReview: number;
  activeJobs: number;
  settings: ReturnType<typeof publicSettings>;
} } | null = null;
let projectListCache: { expiresAt: number; value: unknown[] } | null = null;

export function registerSystemRoutes(app: FastifyInstance): void {
  app.get('/api/health', async () => ({
    ok: true,
    service: 'card-translation-workbench',
    databaseWorkers: db.workerCount,
  }));

  app.get<{ Querystring: { fresh?: string } }>('/api/dashboard', async (request) => {
    const currentTime = Date.now();
    if (request.query.fresh !== '1' && dashboardCache && dashboardCache.expiresAt > currentTime) return dashboardCache.value;
    const projects = Number((await db.prepare('SELECT COUNT(DISTINCT COALESCE(family_id, id)) AS count FROM projects').get() as { count: number }).count);
    const pendingReview = Number((await db.prepare("SELECT COUNT(*) AS count FROM segments WHERE in_scope = 1 AND review_status = 'pending'").get() as { count: number }).count);
    const activeJobs = Number((await db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE status IN ('queued', 'running', 'paused')").get() as { count: number }).count);
    const value = { projects, pendingReview, activeJobs, settings: publicSettings() };
    dashboardCache = { expiresAt: currentTime + 5000, value };
    return value;
  });

  app.register(async scope => {
    scope.setErrorHandler((error,_request,reply)=>{
      const e=error as Error & {statusCode?:number}; const status=e.statusCode && e.statusCode>=400 && e.statusCode<500 ? e.statusCode : 500;
      return reply.code(status).send({error:status===500?'接口配置保存失败，请重试。':e.message});
    });
  scope.get('/api/provider-profiles', async () => providerProfiles.list());
  scope.post('/api/provider-profiles', async request => providerProfiles.mutate('save', asRecord(request.body)));
  scope.post<{ Params: { id: string } }>('/api/provider-profiles/:id/select', async request => providerProfiles.mutate('select', { id: request.params.id }));
  scope.delete<{ Params: { id: string } }>('/api/provider-profiles/:id', async request => providerProfiles.mutate('delete', { id: request.params.id }));
  scope.get('/api/settings', async () => publicSettings());

  scope.get('/api/models', async () => listAvailableModels());

  scope.put('/api/settings', async (request) => updateSettings(asRecord(request.body)));
  });

  app.get<{ Querystring: { fresh?: string } }>('/api/projects', async (request) => {
    const currentTime = Date.now();
    if (request.query.fresh !== '1' && projectListCache && projectListCache.expiresAt > currentTime) return projectListCache.value;
    const projects = await db.prepare(`
      SELECT
        p.id,
        p.name,
        ${PROJECT_TITLE_COLUMNS},
        ${PROJECT_VERSION_COLUMNS},
        p.source_format AS sourceFormat,
        p.source_language AS sourceLanguage,
        p.target_language AS targetLanguage,
        p.language_behavior_mode AS languageBehaviorMode,
        p.scope,
        p.status,
        p.created_at AS createdAt,
        p.updated_at AS updatedAt,
        COUNT(s.id) AS segmentCount,
        SUM(CASE WHEN s.review_status = 'approved' THEN 1 ELSE 0 END) AS approvedCount,
        SUM(CASE WHEN s.review_status = 'pending' THEN 1 ELSE 0 END) AS pendingReviewCount
      FROM projects p
      LEFT JOIN segments s ON s.project_id = p.id AND s.in_scope = 1
      GROUP BY p.id
      ORDER BY p.updated_at DESC
    `).all();
    const progress = await readWorkflowProgress(db);
    const value = projects.map(project => ({ ...project, ...progress.get(String(project.id)) }));
    projectListCache = { expiresAt: currentTime + 5000, value };
    return value;
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
