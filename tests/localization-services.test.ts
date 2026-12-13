import './helpers/isolated-runtime.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { db } from '../server/db.js';
import { createRequestUsageService, providerUsage, parseRequestBudget, RequestBudgetError } from '../server/application/translation/request-usage-service.js';
import { createModelClient, modelTaskContext, retryAfterMilliseconds } from '../server/application/translation/model-client.js';
import { translationContext } from '../server/domain/translation/context.js';
import { shouldSplitTranslationBatch } from '../server/domain/translation/translation-errors.js';
import { createRisuModule, parseRisuModule } from '../server/domain/card/risum.js';

test('translation library preserves review, context, provenance, language and transaction boundaries', async t => {
  process.env.WORKBENCH_EMBEDDED = '1';
  const { startWorkbenchServer, stopWorkbenchServer } = await import('../server/routes/api.js');
  const { address } = await startWorkbenchServer({ host: '127.0.0.1', port: 0 });
  const request = async (url: string, method = 'GET', payload?: unknown) => {
    const response = await fetch(address + url, { method, headers: payload === undefined ? {} : { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
    return { status: response.status, data: await response.json() as any };
  };
  const json = async (url: string, method = 'GET', payload?: unknown) => { const r = await request(url, method, payload); assert.ok(r.status < 300, JSON.stringify(r)); return r.data; };
  const card = { name: 'Library', description: 'Hello {{user}}', scenario: 'A quiet place', character_book: { entries: [{ id: 5, keys: ['forest'], content: 'Forest story' }] } };
  const create = async (value = card) => { const p = await json('/api/projects', 'POST', { card: value }); await json(`/api/projects/${p.id}/scan`, 'POST', { scope: 'all' }); return p.id as string; };
  const description = async (id: string) => (await json(`/api/projects/${id}`)).segments.find((s: any) => s.sourceText === 'Hello {{user}}');
  try {
    await t.test('RISUM export appends approved trigger aliases, reports them and restores originals after withdrawal', async () => {
      const form = new FormData();
      form.append('file', new Blob([createRisuModule({ name: 'Module', lorebook: [{ key: 'forest', secondkey: 'school', content: 'Story' }] })]), 'fixture.risum');
      const imported = await fetch(address + '/api/projects/import', { method: 'POST', body: form });
      assert.equal(imported.status, 201);
      const { id } = await imported.json() as { id: string };
      await db.prepare("UPDATE projects SET source_language='en' WHERE id=?").run(id);
      await json(`/api/projects/${id}/scan`, 'POST', { scope: 'all' });
      const aliases = (await json(`/api/projects/${id}`)).segments.filter((s: any) => s.kind === 'lorebook-key-alias');
      assert.equal(aliases.length, 2);
      for (const s of aliases) await json(`/api/segments/${s.id}`, 'PATCH', { finalText: s.sourceText === 'forest' ? '森林' : '学校', reviewStatus: 'approved' });
      const exported = parseRisuModule(new Uint8Array(await (await fetch(address + `/api/projects/${id}/export`)).arrayBuffer())).module;
      assert.deepEqual((exported.lorebook as any[]).map(e => [e.key, e.secondkey]), [['forest, 森林', 'school, 学校']]);
      const report = await json(`/api/projects/${id}/compatibility-report`, 'POST');
      assert.equal(report.keywords.preserved, true); assert.equal(report.keywords.additions, 2);
      for (const s of aliases) await json(`/api/segments/${s.id}`, 'PATCH', { reviewStatus: 'pending' });
      const withdrawn = parseRisuModule(new Uint8Array(await (await fetch(address + `/api/projects/${id}/export`)).arrayBuffer())).module;
      assert.deepEqual((withdrawn.lorebook as any[]).map(e => [e.key, e.secondkey]), [['forest', 'school']]);
    });
    await t.test('repeated phrases reuse the right context and detect conflicts beyond the preview', async () => {
      const entries = Array.from({length:300}, (_, id) => ({id,keys:[],content:'Repeated phrase'}));
      const duplicate = {...card, character_book:{entries}};
      const source = await create(duplicate), target = await create(duplicate);
      await db.prepare("UPDATE segments SET review_status='approved',translated_text='重复文本' WHERE project_id=? AND source_text='Repeated phrase'").run(source);
      const root = `/api/projects/${target}`;
      await json(root+'/library','PUT',{sourceProjectId:source,enabled:true});
      assert.equal((await json(root+'/translation-memory')).reusableCount,300);
      const other = await create(duplicate);
      await db.prepare("UPDATE segments SET review_status='approved',translated_text='另一译法' WHERE project_id=? AND source_text='Repeated phrase'").run(other);
      await json(root+'/library','PUT',{sourceProjectId:other,enabled:true});
      const plan=await json(root+'/translation-memory');
      assert.equal(plan.reusableCount,0);
      assert.equal(plan.matches.filter((m:any)=>m.conflict).length,300);
    });
    const a = await create(), b = await create();
    const source = await description(a), target = await description(b);
    await json(`/api/segments/${source.id}`, 'PATCH', { finalText: '你好 {{user}}', reviewStatus: 'approved' });
    const root = `/api/projects/${b}`;
    await t.test('sharing is explicit and revoked source approval invalidates a preview', async () => {
      assert.equal((await json(root + '/translation-memory')).reusableCount, 0);
      await json(root + '/library', 'PUT', { sourceProjectId: a, enabled: true });
      const plan = await json(root + '/translation-memory'); assert.equal(plan.reusableCount, 1);
      await json(`/api/segments/${source.id}`, 'PATCH', { reviewStatus: 'pending' });
      assert.equal((await request(root + '/translation-memory/apply', 'POST', { signature: plan.signature })).status, 409);
      await json(`/api/segments/${source.id}`, 'PATCH', { reviewStatus: 'approved' });
    });
    await t.test('failed provenance write rolls back draft and successful reuse stays pending', async () => {
      const plan = await json(root + '/translation-memory');
      await db.exec("CREATE TRIGGER fail_memory BEFORE INSERT ON translation_memory_origins BEGIN SELECT RAISE(ABORT,'synthetic provenance failure'); END;");
      assert.equal((await request(root + '/translation-memory/apply', 'POST', { signature: plan.signature })).status, 500);
      assert.equal((await description(b)).translatedText, null);
      await db.exec('DROP TRIGGER fail_memory');
      assert.equal((await json(root + '/translation-memory/apply', 'POST', { signature: plan.signature })).reusedCount, 1);
      const result = await description(b); assert.equal(result.reviewStatus, 'pending'); assert.equal(result.finalText, null);
      assert.equal((await json(root + `/translation-memory?segmentId=${target.id}`)).origins.source_segment_id, source.id);
      const exported = await fetch(address + root + '/export').then(r => r.json());
      assert.equal(exported.description, 'Hello {{user}}');
      assert.deepEqual(exported.character_book.entries[0].keys, ['forest']);
    });
    await t.test('context change and missing protected token prevent reuse; shared glossary conflicts are visible', async () => {
      const changed = await create({ ...card, scenario: 'A noisy place' });
      await json(`/api/projects/${changed}/library`, 'PUT', { sourceProjectId: a, enabled: true });
      assert.equal((await json(`/api/projects/${changed}/translation-memory`)).reusableCount, 0);
      const selected = await description(changed);
      const hints = await json(`/api/projects/${changed}/translation-memory?segmentId=${selected.id}`);
      assert.equal(hints.matches[0].candidates[0].exact, false);
      await db.prepare('UPDATE segments SET final_text=? WHERE id=?').run('你好', source.id);
      assert.equal((await json(`/api/projects/${changed}/translation-memory`)).reusableCount, 0);
      await db.prepare('UPDATE segments SET final_text=? WHERE id=?').run('你好 {{user}}', source.id);
      await json(`/api/projects/${a}/glossary`, 'POST', { sourceText: 'Hello', targetText: '你好' });
      assert.equal((await json(root + '/library')).effective[0].targetText, '你好');
      await json(root + '/glossary', 'POST', { sourceText: 'Hello', targetText: '您好' });
      const terms = await json(root + '/library'); assert.equal(terms.conflicts.length, 1); assert.equal(terms.effective.length, 0);
    });
    await t.test('new versions inherit explicit library links and request limits', async () => {
      await json(root + '/request-budget', 'PUT', { requestLimit: 7, tokenLimit: 1000 });
      const version = await json('/api/projects', 'POST', { card, baseVersionId: b, versionLabel: 'Inherited' });
      const links = await db.prepare('SELECT source_project_id FROM project_library_links WHERE project_id=?').all(version.id);
      assert.deepEqual(links.map(row => row.source_project_id), [a]);
      assert.equal((await json(`/api/projects/${version.id}/request-usage`)).budget.requestLimit, 7);
    });
    await t.test('artifact report round trips real bytes and invalidates old client evidence', async () => {
      await json(`/api/segments/${target.id}`, 'PATCH', { reviewStatus: 'approved' });
      const report = await json(root + '/compatibility-report', 'POST');
      assert.equal(report.keywords.preserved, true); assert.equal(report.structure.status, 'passed'); assert.equal(report.clients[0].status, 'unverified');
      const checks = { import: 'passed', worldbook: 'passed', buttons: 'not-applicable', resources: 'not-applicable', request: 'unverified' };
      await json(root + '/client-verification', 'PUT', { client: 'RisuAI', version: 'synthetic-fixture-v1', checks, contentHash: report.contentHash });
      assert.equal((await json(root + '/compatibility-report', 'POST')).clients[0].status, 'recorded');
      await json(`/api/segments/${target.id}`, 'PATCH', { reviewStatus: 'pending' });
      assert.equal((await json(root + '/compatibility-report', 'POST')).clients[0].status, 'stale');
      assert.equal((await request(root + '/client-verification', 'PUT', { client: 'RisuAI', version: 'fixture', checks, contentHash: report.contentHash })).status, 409);
    });
    await t.test('request reservations enforce concurrent budgets and preserve unknown usage', async () => {
      const usage = createRequestUsageService(db);
      await db.prepare("INSERT INTO jobs(id,project_id,status,scope,model,created_at,updated_at) VALUES ('budget-job',?,'running','all','fixture',?,?)").run(b, new Date().toISOString(), new Date().toISOString());
      await usage.saveBudget(b, { requestLimit: 2, tokenLimit: null, inputPrice: 2, outputPrice: 4 });
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => usage.begin('budget-job', 'http://fixture', 'fixture', 'model')));
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 2);
      assert.ok(results.filter(r => r.status === 'rejected').every(r => (r as PromiseRejectedResult).reason instanceof RequestBudgetError));
      const id = (results.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<string>).value;
      await usage.finish(id, 'completed', 123, 200, { input: 10, output: 20, total: 30 });
      const report = await usage.report(b); const job = report.jobs.find(j => j.jobId === 'budget-job')!;
      assert.equal(job.requests, 2); assert.equal(job.unknownUsage, 1); assert.equal(job.estimatedCost, 0.0001);
      await usage.saveBudget(b, { requestLimit: 10 });
      let calls = 0;
      const client = createModelClient(usage, (async () => ++calls === 1 ? new Response('secret must never be recorded', { status: 429, headers: { 'retry-after': '0' } }) : new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })) as typeof fetch);
      await modelTaskContext.run('budget-job', async () => assert.equal(await client.content(await client.request('http://fixture/chat/completions', { method: 'POST', body: '{"model":"fixture"}' }), true), 'ok'));
      assert.equal(calls, 2);
      const after = (await usage.report(b)).jobs.find(j => j.jobId === 'budget-job')!;
      assert.equal(after.rateLimited, 1); assert.equal(after.totalTokens, 35);
      const oversized = createModelClient(usage, (async () => new Response('context_length_exceeded: secret fixture payload', { status: 400 })) as typeof fetch);
      await assert.rejects(() => oversized.request('http://fixture', { body: '{}' }), error => {
        assert.equal(shouldSplitTranslationBatch(error), true);
        assert.doesNotMatch(String(error), /secret|fixture payload/); return true;
      });
      const { recoverInterruptedJobs } = await import('../server/scheduler.js');
      await db.prepare("UPDATE jobs SET status='paused' WHERE id='budget-job'").run();
      await recoverInterruptedJobs();
      assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM model_requests WHERE status='running'").get())?.n, 0);
      assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM model_requests WHERE status='interrupted'").get())?.n, 1);
    });
  } finally { await stopWorkbenchServer(); }
});

test('context identity includes visible sibling semantics and budgets reject invalid values', () => {
  const field = { path_json: '["description"]', kind: 'field', source_text: 'Hi' };
  assert.notEqual(translationContext({ description: 'Hi', scenario: 'Forest' }, null, field).hash, translationContext({ description: 'Hi', scenario: 'City' }, null, field).hash);
  assert.deepEqual(providerUsage(null), { input: null, output: null, total: null });
  assert.deepEqual(providerUsage({ prompt_tokens: 0, completion_tokens: 0 }), { input: 0, output: 0, total: 0 });
  assert.throws(() => parseRequestBudget({ requestLimit: -1 })); assert.throws(() => parseRequestBudget({ tokenLimit: 1.5 }));
  assert.equal(retryAfterMilliseconds('2'), 2000);
});

test('exhausted batches pause only their own execution and reset on success',async()=>{
  const {providerRecovered,providerStopReason,canRetryTranslation}=await import('../server/application/translation/retry-policy.js');
  const {ProviderHttpError}=await import('../server/application/translation/model-client.js');
  const signal=new AbortController().signal;
  const busy=new ProviderHttpError(503);
  assert.equal(providerStopReason(signal,busy),undefined);
  providerRecovered(signal);
  assert.equal(providerStopReason(signal,busy),undefined);
  assert.equal(providerStopReason(signal,busy),undefined);
  assert.equal(providerStopReason(signal,busy),'paused');
  assert.equal(providerStopReason(new AbortController().signal,busy),undefined);
  const unauthorized=new ProviderHttpError(401);
  assert.equal(canRetryTranslation(unauthorized),false);
  assert.equal(providerStopReason(signal,unauthorized),'failed');
});
