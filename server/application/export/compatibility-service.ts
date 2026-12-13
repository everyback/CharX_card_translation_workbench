import {runCharx} from './charx-operations.js';
import type { AsyncDatabase } from '../../async-db.js';
import type { ExportPayload } from './export-service.js';
import { coverageInventory, inspectExport, keywordPreservation } from '../../domain/card/compatibility-report.js';
export const CLIENT_CHECKS = ['import', 'worldbook', 'buttons', 'resources', 'request'] as const;
export function createCompatibilityService(deps: { database: AsyncDatabase; exportProject(id: string): Promise<ExportPayload>; clock(): string }) {
  async function report(id: string) {
    const start = performance.now();
    const payload = await deps.exportProject(id);
    const p = await deps.database.prepare('SELECT original_json,original_module_json,source_format FROM projects WHERE id=?').get(id);
    if (!p) throw Object.assign(new Error('项目不存在。'), { statusCode: 404 });
    const artifact = p.source_format==='charx' && typeof payload.body!=='string'
      ? await runCharx('report',payload.body) : inspectExport(payload, String(p.source_format));
    const original = JSON.parse(String(p.original_json)), module = p.original_module_json ? JSON.parse(String(p.original_module_json)) : null;
    const segments = await deps.database.prepare<{ path_json: string; review_status: string; in_scope: number; included: number }>('SELECT path_json,review_status,in_scope,included FROM segments WHERE project_id=?').all(id);
    const cardKeys = keywordPreservation(original, artifact.card), moduleKeys = keywordPreservation(module, artifact.module);
    const evidence = await deps.database.prepare<{ client: string; client_version: string; artifact_hash: string; checks_json: string; notes: string; created_at: string }>('SELECT * FROM client_verifications WHERE project_id=?').all(id);
    return { filename: payload.filename, artifactHash: artifact.artifactHash, contentHash: artifact.contentHash, bytes: artifact.bytes,
      generatedAt: deps.clock(), milliseconds: Math.round(performance.now() - start),
      structure: { status: 'passed', method: '审核稿重建、现有导出保护检查和容器回读', assets: artifact.assets },
      keywords: { preserved: !cardKeys.missing.length && !moduleKeys.missing.length, missing: [...cardKeys.missing, ...moduleKeys.missing.map(p => '$module.' + p)], additions: cardKeys.additions + moduleKeys.additions },
      coverage: coverageInventory(original, module, segments),
      clients: ['RisuAI', 'SillyTavern'].map(client => {
        const item = evidence.find(e => e.client === client);
        return { client, status: !item ? 'unverified' : item.artifact_hash !== artifact.contentHash ? 'stale' : 'recorded',
          version: item?.client_version ?? '', checks: item ? JSON.parse(item.checks_json) : {}, notes: item?.notes ?? '',
          checkedAt: item?.created_at ?? null, evidenceSource: '用户实际客户端验收记录' };
      }) };
  }
  async function record(id: string, input: Record<string, unknown>) {
    if (!['RisuAI', 'SillyTavern'].includes(String(input.client)) || typeof input.version !== 'string' || !input.version.trim() || input.version.length > 120) throw Object.assign(new Error('请填写目标客户端和实际版本。'), { statusCode: 400 });
    const checks = input.checks as Record<string, unknown>;
    if (!checks || CLIENT_CHECKS.some(key => !['passed', 'failed', 'not-applicable', 'unverified'].includes(String(checks[key])))) throw Object.assign(new Error('请逐项记录客户端验收结果。'), { statusCode: 400 });
    const current = await report(id);
    if (current.contentHash !== input.contentHash) throw Object.assign(new Error('导出内容已变化，请重新生成报告并验证当前文件。'), { statusCode: 409 });
    await deps.database.prepare(`INSERT INTO client_verifications VALUES (?,?,?,?,?,?,?) ON CONFLICT(project_id,client) DO UPDATE SET
      artifact_hash=excluded.artifact_hash,client_version=excluded.client_version,checks_json=excluded.checks_json,notes=excluded.notes,created_at=excluded.created_at`)
      .run(id, current.contentHash, input.client, input.version.trim(), JSON.stringify(Object.fromEntries(CLIENT_CHECKS.map(k => [k, checks[k]]))), String(input.notes || '').slice(0, 2000), deps.clock());
    return report(id);
  }
  return { report, record };
}
