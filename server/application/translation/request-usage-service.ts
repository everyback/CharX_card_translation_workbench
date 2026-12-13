import { randomUUID } from 'node:crypto';
import type { AsyncDatabase } from '../../async-db.js';

export class RequestBudgetError extends Error { constructor() { super('已达到本任务请求预算，请调整预算后继续任务。'); this.name = 'RequestBudgetError'; } }
export interface RequestUsage { input: number | null; output: number | null; total: number | null }
export interface RequestBudget { requestLimit: number | null; tokenLimit: number | null; inputPrice: number; outputPrice: number }
const limits = (value: unknown) => value === null || value === '' || value === undefined ? null : Number(value);
export function parseRequestBudget(input: Record<string, unknown>): RequestBudget {
  const requestLimit = limits(input.requestLimit), tokenLimit = limits(input.tokenLimit);
  const inputPrice = Number(input.inputPrice ?? 0), outputPrice = Number(input.outputPrice ?? 0);
  if ([requestLimit, tokenLimit].some(v => v !== null && (!Number.isSafeInteger(v) || v < 0))
    || [inputPrice, outputPrice].some(v => !Number.isFinite(v) || v < 0)) throw Object.assign(new Error('预算应为非负整数，单价应为非负数；留空表示不限。'), { statusCode: 400 });
  return { requestLimit, tokenLimit, inputPrice, outputPrice };
}
export function providerUsage(value: unknown): RequestUsage {
  const row = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const input = count(row.prompt_tokens ?? row.input_tokens), output = count(row.completion_tokens ?? row.output_tokens);
  return { input, output, total: count(row.total_tokens) ?? (input !== null && output !== null ? input + output : null) };
}
export function createRequestUsageService(database: AsyncDatabase, clock = () => new Date().toISOString()) {
  async function budget(projectId: string): Promise<RequestBudget> {
    return await database.prepare<RequestBudget>(`SELECT request_limit AS requestLimit, token_limit AS tokenLimit,
      input_price AS inputPrice, output_price AS outputPrice FROM project_request_budgets WHERE project_id = ?`).get(projectId)
      ?? { requestLimit: null, tokenLimit: null, inputPrice: 0, outputPrice: 0 };
  }
  async function saveBudget(projectId: string, input: Record<string, unknown>) {
    const b = parseRequestBudget(input);
    await database.prepare(`INSERT INTO project_request_budgets VALUES (?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET
      request_limit=excluded.request_limit,token_limit=excluded.token_limit,input_price=excluded.input_price,output_price=excluded.output_price`)
      .run(projectId, b.requestLimit, b.tokenLimit, b.inputPrice, b.outputPrice);
    return b;
  }
  async function begin(jobId: string | undefined, provider: string, model: string, phase: string) {
    return database.transaction(async () => {
      const job = jobId ? await database.prepare<{ project_id: string; status: string }>('SELECT project_id,status FROM jobs WHERE id = ?').get(jobId) : undefined;
      if (jobId && (!job || !['running', 'queued'].includes(job.status))) throw new RequestBudgetError();
      if (job) {
        const b = await budget(job.project_id);
        const used = await database.prepare<{ calls: number; tokens: number }>('SELECT COUNT(*) AS calls, COALESCE(SUM(total_tokens),0) AS tokens FROM model_requests WHERE job_id = ?').get(jobId);
        if ((b.requestLimit !== null && Number(used?.calls || 0) >= b.requestLimit) || (b.tokenLimit !== null && Number(used?.tokens || 0) >= b.tokenLimit)) throw new RequestBudgetError();
      }
      const id = randomUUID();
      await database.prepare(`INSERT INTO model_requests(id,job_id,provider,model,phase,status,created_at) VALUES (?,?,?,?,?,'running',?)`).run(id, jobId ?? null, provider, model, phase, clock());
      return id;
    });
  }
  async function finish(id: string, status: string, elapsedMs: number, httpStatus: number | null, usage: RequestUsage = { input: null, output: null, total: null }) {
    await database.prepare(`UPDATE model_requests SET status=?,elapsed_ms=?,http_status=?,input_tokens=?,output_tokens=?,total_tokens=? WHERE id=?`)
      .run(status, Math.max(0, Math.round(elapsedMs)), httpStatus, usage.input, usage.output, usage.total, id);
  }
  async function pause(jobId: string) {
    await database.transaction(async () => {
      await database.prepare("UPDATE jobs SET status='paused',last_error=?,updated_at=? WHERE id=? AND status IN ('queued','running')").run(new RequestBudgetError().message, clock(), jobId);
      await database.prepare("UPDATE projects SET status='review',updated_at=? WHERE id=(SELECT project_id FROM jobs WHERE id=?)").run(clock(), jobId);
    });
  }
  async function report(projectId: string) {
    const b = await budget(projectId);
    const jobs = await database.prepare(`SELECT j.id AS jobId,j.model,j.status,COUNT(r.id) AS requests,
      SUM(CASE WHEN r.status='rate-limited' THEN 1 ELSE 0 END) AS rateLimited,
      SUM(CASE WHEN r.id IS NOT NULL AND r.total_tokens IS NULL THEN 1 ELSE 0 END) AS unknownUsage,
      COALESCE(SUM(r.input_tokens),0) AS inputTokens,COALESCE(SUM(r.output_tokens),0) AS outputTokens,
      COALESCE(SUM(r.total_tokens),0) AS totalTokens,COALESCE(SUM(r.elapsed_ms),0) AS requestMilliseconds,
      SUM(CASE WHEN r.status IN ('failed','rate-limited','interrupted') THEN 1 ELSE 0 END) AS failedRequests
      FROM jobs j LEFT JOIN model_requests r ON r.job_id=j.id WHERE j.project_id=? GROUP BY j.id ORDER BY j.created_at DESC`).all(projectId);
    return { budget: b, jobs: jobs.map(j => ({ ...j, estimatedCost: (Number(j.inputTokens) * b.inputPrice + Number(j.outputTokens) * b.outputPrice) / 1e6 })) };
  }
  return { budget, saveBudget, begin, finish, report, pause };
}
