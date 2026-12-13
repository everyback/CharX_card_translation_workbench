import type { FastifyInstance } from 'fastify';
import type { AsyncDatabase } from '../async-db.js';
import type { createTranslationLibraryService } from '../application/translation/translation-library-service.js';
import type { createRequestUsageService } from '../application/translation/request-usage-service.js';
import type { createCompatibilityService } from '../application/export/compatibility-service.js';

export function registerLocalizationRoutes(app: FastifyInstance, deps: {
  database: AsyncDatabase; library: ReturnType<typeof createTranslationLibraryService>;
  usage: ReturnType<typeof createRequestUsageService>; compatibility: ReturnType<typeof createCompatibilityService>;
}) {
  app.register(async scope => {
  scope.setErrorHandler((error, _request, reply) => {
    const e = error as Error & { statusCode?: number };
    const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500;
    return reply.code(status).send({ error: status < 500 ? e.message : '本地化操作失败，请刷新后重试。' });
  });
  const app = scope;
  const root = '/api/projects/:projectId';
  type Params = { projectId: string };
  const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  app.get<{ Params: Params; Querystring: { segmentId?: string } }>(root + '/translation-memory', request => deps.library.plan(request.params.projectId, request.query.segmentId));
  app.post<{ Params: Params }>(root + '/translation-memory/apply', request => deps.library.apply(request.params.projectId, String(object(request.body).signature || '')));
  app.get<{ Params: Params }>(root + '/library', async request => {
    const { current, sources } = await deps.library.sources(request.params.projectId);
    const choices = await deps.database.prepare(`SELECT id,name,version_label AS versionLabel FROM projects WHERE id <> ? AND source_language=? AND target_language=? AND language_behavior_mode=? ORDER BY name`).all(current.id, current.source_language, current.target_language, current.language_behavior_mode);
    return { sources: sources.map(s => ({ id: s.id, name: s.name, family: (s.family_id || s.id) === (current.family_id || current.id) })), choices, ...await deps.library.glossary(current.id), ...await deps.library.terminology(current.id) };
  });
  app.put<{ Params: Params }>(root + '/library', async request => {
    const input = object(request.body);
    if (typeof input.sourceProjectId !== 'string' || typeof input.enabled !== 'boolean') throw Object.assign(new Error('请选择来源项目及关联状态。'), { statusCode: 400 });
    await deps.library.setLink(request.params.projectId, input.sourceProjectId, input.enabled);
    return { ok: true };
  });
  app.get<{ Params: Params }>(root + '/request-usage', async request => {
    await deps.library.sources(request.params.projectId);
    return deps.usage.report(request.params.projectId);
  });
  app.put<{ Params: Params }>(root + '/request-budget', async request => {
    await deps.library.sources(request.params.projectId);
    return deps.usage.saveBudget(request.params.projectId, object(request.body));
  });
  app.post<{ Params: Params }>(root + '/compatibility-report', request => deps.compatibility.report(request.params.projectId));
  app.put<{ Params: Params }>(root + '/client-verification', request => deps.compatibility.record(request.params.projectId, object(request.body)));
  });
}
