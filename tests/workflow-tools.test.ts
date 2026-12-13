import { AsyncDatabase } from '../server/async-db.js';
import './helpers/isolated-runtime.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import { db, setting } from '../server/db.js';
import { createBatchWorkflowService } from '../server/application/translation/batch-workflow-service.js';
import { createTranslationJobService } from '../server/application/translation/translation-job-service.js';
import { currentProviderIdentity } from '../server/scheduler.js';

test('profiles, approval-gated inspection and durable sequential batches', async (t) => {
  process.env.WORKBENCH_EMBEDDED = '1';
  const { startWorkbenchServer, stopWorkbenchServer } = await import('../server/routes/api.js');
  const { address } = await startWorkbenchServer({ host: '127.0.0.1', port: 0 });
  const req = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(address + path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, data: (await response.json()) as any };
  };
  const json = async (path: string, method = 'GET', body?: unknown) => {
    const r = await req(path, method, body);
    assert.ok(r.status < 300, JSON.stringify(r));
    return r.data;
  };
  const create = async (name: string, extra: Record<string, unknown> = {}) =>
    (await json('/api/projects', 'POST', { card: { name, description: 'Hello {{user}}', ...extra } }))
      .id as string;
  const scan = (id: string) => json(`/api/projects/${id}/scan`, 'POST', { scope: 'all' });
  try {
    let alternate = '';
    await t.test('manual history survives rescan, paginates, and rolls back with edits', async () => {
      const projectId=await create('History retention');
      await scan(projectId);
      const project=await json('/api/projects/'+projectId);
      const segment=project.segments.find((item:any)=>item.sourceText==='Hello {{user}}');
      const endpoint='/api/segments/'+segment.id;
      for(let index=0;index<25;index++) await json(endpoint,'PATCH',{finalText:`版本 ${index} {{user}}`,reviewStatus:'pending'});
      const first=await json(endpoint+'/history');
      assert.equal(first.items.length,20);
      assert.equal(first.items[0].text,'版本 23 {{user}}');
      assert.ok(first.next);
      const older=await json(endpoint+'/history?before='+first.next);
      assert.equal(older.items.length,4);
      assert.equal(older.items.at(-1).text,'版本 0 {{user}}');
      await scan(projectId);
      assert.equal((await json(endpoint+'/history')).items.length,20);
      await assert.rejects(db.transaction(async()=>{
        await db.prepare("UPDATE segments SET final_text='rolled back',edit_revision=edit_revision+1 WHERE id=?").run(segment.id);
        throw new Error('synthetic rollback');
      }),/synthetic rollback/);
      assert.deepEqual(await json(endpoint+'/history'),first);
      await json('/api/projects/'+projectId+'/review-bulk','POST',{action:'clear-manual',segmentIds:[segment.id]});
      assert.equal((await json(endpoint+'/history')).items[0].text,'版本 24 {{user}}');
    });

    await t.test('image endpoint keys follow origins and configuration rollback is atomic', async () => {
      await json('/api/settings', 'PUT', {
        imageApiUrl:'https://images.example.test/v1/edit', imageApiKey:'synthetic-image-key', imageModel:'fixture',
      });
      assert.equal((await json('/api/settings')).imageApiKeyConfigured,true);
      await json('/api/settings','PUT',{imageApiUrl:'https://images.example.test/other',imageApiKey:''});
      assert.equal((await json('/api/settings')).imageApiKeyConfigured,true);
      await json('/api/settings','PUT',{imageApiUrl:'https://images.example.test:8443/edit',imageApiKey:''});
      assert.equal((await json('/api/settings')).imageApiKeyConfigured,false);
      await json('/api/settings','PUT',{imageApiKey:'synthetic-new-key'});
      await db.exec("CREATE TRIGGER fail_image BEFORE UPDATE ON settings WHEN NEW.key='image_model' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
      assert.equal((await req('/api/settings','PUT',{imageApiUrl:'https://different.example.test/edit',imageModel:'other'})).status,500);
      await db.exec('DROP TRIGGER fail_image');
      assert.equal((await json('/api/settings')).imageApiUrl,'https://images.example.test:8443/edit');
      assert.equal((await json('/api/settings')).imageApiKeyConfigured,true);
      await json('/api/settings','PUT',{imageApiUrl:''});
      assert.equal((await json('/api/settings')).imageApiKeyConfigured,false);
      assert.ok(!JSON.stringify(await json('/api/settings')).includes('synthetic-new-key'));
    });

    await t.test(
      'saved profiles never return keys, switching is explicit and active tasks block provider changes',
      async () => {
        const initial = await json('/api/provider-profiles');
        const result = await json('/api/provider-profiles', 'POST', {
          name: 'Second endpoint',
          apiBaseUrl: 'http://127.0.0.1:9/v1',
          apiKey: 'synthetic-second-key',
          model: 'second',
          streamingEnabled: false,
        });
        assert.equal(result.activeId, initial.activeId);
        assert.ok(!JSON.stringify(result).includes('synthetic-second-key'));
        alternate = result.profiles.at(-1).id;
        assert.equal(
          (
            await req('/api/provider-profiles', 'POST', {
              name: 'Invalid',
              apiBaseUrl: 'https://token:secret@example.test',
            })
          ).status,
          400,
        );
        const p = await create('Provider owner');
        await db
          .prepare(
            "INSERT INTO jobs(id,project_id,status,scope,model,created_at,updated_at) VALUES ('profile-live',?,'paused','all','fixture','now','now')",
          )
          .run(p);
        assert.equal((await req(`/api/provider-profiles/${alternate}/select`, 'POST')).status, 409);
        assert.equal(
          (await req('/api/settings', 'PUT', { apiBaseUrl: 'https://other.test/v1' })).status,
          409,
        );
        await db.prepare("DELETE FROM jobs WHERE id='profile-live'").run();
        await json(`/api/provider-profiles/${alternate}/select`, 'POST');
        const settings = await json('/api/settings');
        assert.equal(settings.model, 'second');
        assert.equal(settings.apiKeyConfigured, true);
        assert.equal(settings.streamingEnabled, false);
        assert.ok(!('apiKey' in settings));
        assert.equal(
          (
            await req('/api/settings', 'PUT', {
              activeProfileId: initial.activeId,
              apiBaseUrl: 'https://stale-window.invalid',
              model: 'stale',
              apiKey: '',
            })
          ).status,
          409,
        );
        assert.equal((await json('/api/settings')).apiBaseUrl, 'http://127.0.0.1:9/v1');
        await json('/api/provider-profiles', 'POST', { id: alternate, name: 'Renamed', apiKey: '' });
        assert.equal((await json('/api/settings')).apiKeyConfigured, true);
        await json('/api/settings', 'PUT', { apiBaseUrl: 'http://127.0.0.1:9/other', apiKey: '' });
        assert.equal((await json('/api/settings')).apiKeyConfigured, true);
        await json('/api/settings', 'PUT', { apiBaseUrl: 'http://127.0.0.1:8/other', apiKey: '' });
        assert.equal((await json('/api/settings')).apiKeyConfigured, false);
        await json('/api/settings', 'PUT', {
          apiBaseUrl: 'http://127.0.0.1:9/v1',
          apiKey: 'synthetic-second-key',
        });
        const snapshot = setting('provider_profiles_v1');
        await db.exec(
          "CREATE TRIGGER fail_profile BEFORE UPDATE ON settings WHEN NEW.key='provider_profiles_v1' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;",
        );
        assert.equal(
          (await req('/api/provider-profiles', 'POST', { id: alternate, name: 'Should roll back' })).status,
          500,
        );
        await db.exec('DROP TRIGGER fail_profile');
        assert.equal(setting('provider_profiles_v1'), snapshot);
      },
    );
    await t.test('approved aliases and visible text are used, withdrawal restores the original', async () => {
      const id = await create('Visible', {
        description: '<div><button>Open</button></div>',
        character_book: { entries: [{ id: 1, keys: ['forest'], content: 'Forest story' }] },
      });
      await db.prepare("UPDATE projects SET source_language='en' WHERE id=?").run(id);
      await scan(id);
      const segments = (await json(`/api/projects/${id}`)).segments;
      const alias = segments.find((s: any) => s.kind === 'lorebook-key-alias');
      assert.ok(alias);
      await json(`/api/segments/${alias.id}`, 'PATCH', { finalText: '森林', reviewStatus: 'pending' });
      const debug = () =>
        json(`/api/projects/${id}/worldbook-debug`, 'POST', { client: 'SillyTavern', text: '森林' });
      assert.equal((await debug()).summary.after, 0);
      await json(`/api/segments/${alias.id}`, 'PATCH', { reviewStatus: 'approved' });
      assert.equal((await debug()).summary.after, 1);
      const visible = segments.find((s: any) => s.sourceText.includes('Open'));
      assert.ok(visible);
      await json(`/api/segments/${visible.id}`, 'PATCH', {
        finalText: visible.sourceText.replace('Open', '打开'),
        reviewStatus: 'approved',
      });
      const preview = await json(`/api/projects/${id}/content-preview`);
      assert.ok(preview.rows.some((r: any) => r.after.includes('打开')));
      await json(`/api/segments/${visible.id}`, 'PATCH', { reviewStatus: 'pending' });
      assert.ok(
        (await json(`/api/projects/${id}/content-preview`)).rows.every((r: any) => !r.after.includes('打开')),
      );
      await json(`/api/segments/${alias.id}`, 'PATCH', { reviewStatus: 'pending' });
      assert.equal((await debug()).summary.after, 0);
    });
    await t.test('composed scan rolls back protocol and segment writes on failure', async () => {
      const id = await create('Rollback');
      await db.exec(
        "CREATE TRIGGER fail_scan BEFORE INSERT ON segments BEGIN SELECT RAISE(ABORT,'synthetic scan failure'); END;",
      );
      assert.equal((await req(`/api/projects/${id}/scan`, 'POST', { scope: 'all' })).status, 500);
      await db.exec('DROP TRIGGER fail_scan');
      assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM segments WHERE project_id=?').get(id))?.n, 0);
      assert.equal((await db.prepare('SELECT status FROM projects WHERE id=?').get(id))?.status, 'new');
      await scan(id);
    });
    await t.test('task bindings and batch item association roll back together', async () => {
      const id = await create('Task rollback');
      await scan(id);
      const s = (await json(`/api/projects/${id}`)).segments[0];
      const jobs = createTranslationJobService({
        database: db,
        clock: () => new Date().toISOString(),
        createId: () => 'rolled-back-job',
        captureProvider: currentProviderIdentity,
      });
      await assert.rejects(
        db.transaction(async () => {
          await jobs.createTranslationJob(id, 'all', 'second', [s.id], false);
          throw new Error('association failed');
        }),
      );
      assert.equal(await db.prepare("SELECT id FROM jobs WHERE id='rolled-back-job'").get(), undefined);
      assert.equal(
        await db.prepare("SELECT job_id FROM job_provider_bindings WHERE job_id='rolled-back-job'").get(),
        undefined,
      );
    });
    await t.test('retrying an old task after a switch refuses to call another provider', async () => {
      const id = await create('Fixed provider');
      await scan(id);
      const s = (await json(`/api/projects/${id}`)).segments[0];
      const jobs = createTranslationJobService({
        database: db,
        clock: () => new Date().toISOString(),
        createId: randomUUID,
        captureProvider: currentProviderIdentity,
      });
      const job = await jobs.createTranslationJob(id, 'all', 'second', [s.id], false);
      await db.prepare("UPDATE jobs SET status='failed',failed_items=1 WHERE id=?").run(job.jobId);
      await db.prepare("UPDATE job_items SET status='failed' WHERE job_id=?").run(job.jobId);
      await json('/api/provider-profiles/default/select', 'POST');
      await json(`/api/jobs/${job.jobId}/retry-failed`, 'POST');
      let result: any;
      for (let i = 0; i < 100; i++) {
        result = await jobs.jobById(job.jobId);
        if (result.status === 'failed') break;
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.equal(result.status, 'failed');
      assert.match(result.lastError, /接口已切换/);
      assert.equal(
        (await db.prepare('SELECT COUNT(*) AS n FROM model_requests WHERE job_id=?').get(job.jobId))?.n,
        0,
      );
      await json(`/api/provider-profiles/${alternate}/select`, 'POST');
    });
    await t.test(
      'batch advances one project at a time, persists pause, isolates failures and exports a manifest',
      async () => {
        const database = new AsyncDatabase(':memory:', 1);
        for (const table of ['projects', 'segments', 'jobs', 'batch_runs', 'batch_items']) {
          const schema = await db
            .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?")
            .get(table);
          await database.exec(String(schema!.sql));
        }
        const create = async (name: string) => {
          const id = randomUUID();
          await database
            .prepare(
              "INSERT INTO projects(id,name,original_hash,original_json,draft_json,created_at,updated_at) VALUES (?,?,'synthetic','{}','{}','now','now')",
            )
            .run(id, name);
          return id;
        };
        try {
          const a = await create('Batch A'),
            b = await create('Batch B'),
            c = await create('Batch C');
          let fail = b;
          const starts: string[] = [];
          const service = createBatchWorkflowService({
            database,
            clock: () => new Date().toISOString(),
            provider: currentProviderIdentity,
            scan: async (id) => {
              if (id === fail)
                throw Object.assign(new Error('synthetic protection failure'), { statusCode: 409 });
              await database
                .prepare(
                  "INSERT OR IGNORE INTO segments(id,project_id,path_json,path_label,category,kind,source_text,risk_level,sort_order,updated_at) VALUES (?,?,'[\"description\"]','description','core','field','Hello','low',0,'now')",
                )
                .run('batch-' + id, id);
            },
            start: async (id, _scope, onCreated) => {
              const jobId = 'batch-job-' + id;
              await database.transaction(async () => {
                await database
                  .prepare(
                    "INSERT INTO jobs(id,project_id,status,scope,model,created_at,updated_at) VALUES (?,?,'running','all','second','now','now')",
                  )
                  .run(jobId, id);
                await onCreated?.(jobId);
              });
              starts.push(id);
              return { id: jobId };
            },
            exportProject: async (id) => ({
              contentType: 'application/json',
              filename: 'same.json',
              body: JSON.stringify({ id }),
            }),
          });
          const { id } = await service.create({
            projectIds: [a, b, c],
            scope: 'all',
            sourceLanguage: 'auto',
            targetLanguage: 'zh-CN',
            translate: true,
          });
          await service.tick();
          assert.deepEqual(starts, [a]);
          await service.tick();
          assert.deepEqual(starts, [a]);
          await service.recover();
          assert.equal((await service.list())[0].status, 'paused');
          await service.tick();
          assert.equal(starts.length, 1);
          await service.action(id, 'resume');
          await database.prepare("UPDATE jobs SET status='review' WHERE id=?").run('batch-job-' + a);
          await service.tick();
          await service.tick();
          assert.equal((await service.list())[0].items[1].status, 'failed');
          await service.tick();
          assert.deepEqual(starts, [a, c]);
          await database.prepare("UPDATE jobs SET status='failed' WHERE id=?").run('batch-job-' + c);
          await service.tick();
          await service.tick();
          await database.prepare("UPDATE jobs SET status='review' WHERE id=?").run('batch-job-' + c);
          const result = (await service.list())[0];
          assert.equal(result.status, 'completed');
          assert.deepEqual(
            result.items.map((i) => i.status),
            ['review', 'failed', 'review'],
          );
          const zip = unzipSync(Buffer.concat(await (await service.exportBatch(id)).toArray()));
          assert.ok(zip['1-same.json'] && zip['3-same.json']);
          assert.equal(JSON.parse(strFromU8(zip['manifest.json']))[1].exported, false);
          const d = await create('Batch D');
          const cancelled = await service.create({
            projectIds: [d],
            scope: 'all',
            targetLanguage: 'zh-CN',
            translate: true,
          });
          await service.tick();
          await service.action(cancelled.id, 'cancel');
          await database.prepare("UPDATE jobs SET status='review' WHERE id=?").run('batch-job-' + d);
          assert.equal((await service.list()).find((r) => r.id === cancelled.id)?.items[0].status, 'review');
          const stream = await service.exportBatch(cancelled.id);
          assert.ok(unzipSync(Buffer.concat(await stream.toArray()))['1-same.json']);
          await service.close();
          fail = '';
        } finally {
          await database.close();
        }
      },
    );
    await t.test('real HTTP batch scans without model calls and protects existing language', async () => {
      const a = await create('Batch HTTP'),
        b = await create('Wrong language');
      await scan(b);
      await db.prepare("UPDATE projects SET target_language='ja' WHERE id=?").run(b);
      await db.prepare("UPDATE segments SET translated_text='保留' WHERE project_id=?").run(b);
      const { id } = await json('/api/batches', 'POST', {
        projectIds: [a, b],
        scope: 'all',
        sourceLanguage: 'auto',
        targetLanguage: 'zh-CN',
        translate: false,
      });
      assert.equal((await req('/api/provider-profiles/default/select', 'POST')).status, 409);
      let run: any;
      for (let i = 0; i < 160; i++) {
        run = (await json('/api/batches')).find((r: any) => r.id === id);
        if (run.status === 'completed') break;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      assert.equal(run.status, 'completed');
      assert.deepEqual(
        run.items.map((r: any) => r.status),
        ['review', 'failed'],
      );
      assert.match(run.items[1].error, /语言/);
      assert.equal(
        (await db.prepare('SELECT target_language FROM projects WHERE id=?').get(b))?.target_language,
        'ja',
      );
      assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM model_requests').get())?.n, 0);
    });
  } finally {
    await stopWorkbenchServer();
  }
});
