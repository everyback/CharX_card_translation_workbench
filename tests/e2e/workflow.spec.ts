import { test, expect } from '@playwright/test';
import { fork, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import { parseCharx } from '../../server/domain/card/charx';
import { parseCardPng, writeCardPng } from '../../server/domain/card/png';
import { createRisuModule, parseRisuModule } from '../../server/domain/card/risum';

let child: ChildProcess, address: string, modelAddress: string;
test.beforeAll(async () => {
  child = fork(fileURLToPath(new URL('./fixture-server.mjs', import.meta.url)), [], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let errors = '';
  child.stdout?.on('data', () => {});
  child.stderr?.on('data', (chunk) => {
    errors += chunk.toString();
  });
  const ready = await new Promise<{ address: string; modelAddress: string }>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Fixture startup timed out: ${errors}`)), 30000);
    child.once('message', (value) => {
      clearTimeout(timeout);
      resolve(value as { address: string; modelAddress: string });
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Fixture exited ${code}: ${errors}`));
    });
  });
  ({ address, modelAddress } = ready);
  expect(new URL(address).port).not.toBe('8787');
});
test.afterAll(async () => {
  if (child?.connected) {
    child.send('close');
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      setTimeout(() => {
        child.kill();
        resolve();
      }, 8000).unref();
    });
  }
});

const unpack = (bytes: Buffer, format: string): any =>
  format === 'json'
    ? JSON.parse(bytes.toString())
    : format === 'png'
      ? parseCardPng(bytes).card
      : format === 'risum'
        ? parseRisuModule(bytes).module
        : parseCharx(bytes).card;
for (const format of ['json', 'charx', 'png', 'risum'])
  test(`${format}: browser import, translation, manual review, actual download and reimport`, async ({
    page,
    request,
  }, info) => {
    const card = {
      name: `Harbor ${format}`,
      description: 'Hello {{user}}',
      scenario: 'A quiet harbor',
      character_book: { entries: [{ id: 1, keys: ['forest'], content: 'Forest story' }] },
      ...(format === 'risum'
        ? { lorebook: [{ key: 'forest', content: 'Forest story', comment: 'Forest' }] }
        : {}),
    };
    const buffer =
      format === 'json'
        ? Buffer.from(JSON.stringify(card))
        : format === 'png'
          ? writeCardPng(
              await readFile(new URL('../../node_modules/png-chunks-extract/test.png', import.meta.url)),
              card,
              ['chara'],
            )
          : format === 'risum'
            ? createRisuModule(card)
            : Buffer.from(
                zipSync({
                  'card.json': strToU8(JSON.stringify(card)),
                  'assets/example.txt': strToU8('unchanged asset'),
                }),
              );
    await page.goto(address);
    const imported = page.waitForResponse(
      (r) => r.url().includes('/api/projects/import') && r.request().method() === 'POST',
    );
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({ name: `harbor.${format}`, mimeType: 'application/octet-stream', buffer });
    const id = (await (await imported).json()).id;
    await expect
      .poll(async () => (await (await request.get(`${address}/api/projects/${id}`)).json()).segments.length)
      .toBeGreaterThan(0);
    await page.goto(`${address}/?project=${id}&tab=segments`);
    await page.getByRole('button', { name: '开始翻译', exact: true }).click();
    await expect
      .poll(async () => (await (await request.get(`${address}/api/projects/${id}`)).json()).jobs[0]?.status)
      .toBe('review');
    const detail = await (await request.get(`${address}/api/projects/${id}`)).json();
    const segment = detail.segments.find((s: any) => s.sourceText === card.description);
    await page.goto(`${address}/?project=${id}&tab=review&segment=${segment.id}`);
    await page.getByLabel('人工定稿', { exact: true }).fill('人工审核的你好 {{user}}');
    await page.getByRole('button', { name: '通过', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await (await request.get(`${address}/api/projects/${id}`)).json()).segments.find(
            (s: any) => s.id === segment.id,
          ).reviewStatus,
      )
      .toBe('approved');
    await page.reload();
    await expect(page.getByLabel('人工定稿', { exact: true })).toHaveValue('人工审核的你好 {{user}}');
    await page.goto(`${address}/?project=${id}&tab=export`);
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: '保存并导出', exact: true }).click();
    const download = await downloadEvent;
    const destination = info.outputPath(download.suggestedFilename());
    await download.saveAs(destination);
    const bytes = await readFile(destination);
    const exported = unpack(bytes, format);
    expect(exported.description).toBe('人工审核的你好 {{user}}');
    expect(exported.scenario).toBe(card.scenario);
    expect(exported.character_book.entries[0].keys).toEqual(['forest']);
    const reimport = await request.post(`${address}/api/projects/import`, {
      multipart: {
        file: { name: download.suggestedFilename(), mimeType: 'application/octet-stream', buffer: bytes },
      },
    });
    expect(reimport.ok()).toBeTruthy();
    await page.getByRole('button', { name: '生成审核稿并检查' }).click();
    await expect(page.getByText('结构与容器回读：通过。', { exact: false })).toBeVisible();
    await page.screenshot({ path: info.outputPath('export-report.png'), fullPage: true });
    await request.patch(`${address}/api/segments/${segment.id}`, { data: { reviewStatus: 'pending' } });
    const withdrawn = await request.get(`${address}/api/projects/${id}/export`);
    const withdrawnBytes = await withdrawn.body();
    expect(unpack(withdrawnBytes, format).description).toBe(card.description);
  });

test('budget stops concurrent requests, refresh preserves pause and resume completes', async ({
  page,
  request,
}) => {
  await request.post(modelAddress + '/control', { data: { delay: 150, failures: 0 } });
  const created = await request.post(address + '/api/projects', {
    data: {
      card: {
        name: 'Budget fixture',
        description: 'Hello {{user}}',
        personality: 'Patient',
        scenario: 'A harbor',
      },
    },
  });
  const { id } = await created.json();
  await request.post(`${address}/api/projects/${id}/scan`, { data: { scope: 'all' } });
  await page.goto(`${address}/?project=${id}&tab=jobs`);
  await page.getByLabel('每任务请求上限').fill('1');
  await page.getByRole('button', { name: '保存预算' }).click();
  await expect(page.getByText('预算已保存', { exact: false })).toBeVisible();
  await page.goto(`${address}/?project=${id}&tab=segments`);
  await page.getByRole('button', { name: '开始翻译', exact: true }).click();
  await expect
    .poll(async () => (await (await request.get(`${address}/api/projects/${id}`)).json()).jobs[0]?.status)
    .toBe('paused');
  await page.reload();
  await expect(page.getByText('已暂停', { exact: true }).first()).toBeVisible();
  const usage = await (await request.get(`${address}/api/projects/${id}/request-usage`)).json();
  expect(usage.jobs[0].requests).toBe(1);
  await page.getByLabel('每任务请求上限').fill('20');
  await page.getByRole('button', { name: '保存预算' }).click();
  await expect(page.getByText('预算已保存', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: /继续/ }).first().click();
  await expect
    .poll(async () => (await (await request.get(`${address}/api/projects/${id}`)).json()).jobs[0]?.status)
    .toBe('review');
});

test('explicit library sharing reuses only pending drafts and exposes terminology conflicts', async ({
  page,
  request,
}) => {
  const card = { name: 'Library UI', description: 'Hello {{user}}', scenario: 'Same context' };
  async function create() {
    const { id } = await (await request.post(address + '/api/projects', { data: { card } })).json();
    await request.post(`${address}/api/projects/${id}/scan`, { data: { scope: 'all' } });
    return id;
  }
  const source = await create(),
    target = await create();
  const detail = await (await request.get(`${address}/api/projects/${source}`)).json();
  await request.patch(
    `${address}/api/segments/${detail.segments.find((s: any) => s.sourceText === card.description).id}`,
    { data: { finalText: '你好 {{user}}', reviewStatus: 'approved' } },
  );
  for (const [id, targetText] of [
    [source, '你好'],
    [target, '您好'],
  ])
    await request.post(`${address}/api/projects/${id}/glossary`, {
      data: { sourceText: 'Hello', targetText },
    });
  await page.goto(`${address}/?project=${target}&tab=glossary`);
  await page.getByLabel('共享来源', { exact: true }).selectOption(source);
  await page.getByRole('button', { name: '关联来源', exact: true }).click();
  await page.getByRole('button', { name: '复用一致译文 · 1', exact: true }).click();
  await expect(page.getByText('1 条译文已作为待审核稿复用。', { exact: true })).toBeVisible();
  await page.getByText('当前可用术语 0 条 · 冲突 1 组', { exact: true }).click();
  await expect(page.getByText('解决前不加入模型术语提示。', { exact: false })).toBeVisible();
  const after = await (await request.get(`${address}/api/projects/${target}`)).json();
  const segment = after.segments.find((s: any) => s.sourceText === card.description);
  expect(segment.reviewStatus).toBe('pending');
  await page.goto(`${address}/?project=${target}&tab=review&segment=${segment.id}`);
  await page.getByText('上下文与历史译文', { exact: false }).click();
  await expect(page.getByText('当前译文来自历史复用', { exact: false })).toBeVisible();
  expect((await (await request.get(`${address}/api/projects/${target}/export`)).json()).description).toBe(
    card.description,
  );
});

test('cancel survives refresh and transient provider failure recovers with tracked retries', async ({
  page,
  request,
}) => {
  await request.post(modelAddress + '/control', { data: { delay: 1500, failures: 0 } });
  const { id } = await (
    await request.post(address + '/api/projects', {
      data: { card: { name: 'Cancel', description: 'Hello {{user}}', scenario: 'Harbor' } },
    })
  ).json();
  await request.post(`${address}/api/projects/${id}/scan`, { data: { scope: 'all' } });
  await page.goto(`${address}/?project=${id}&tab=segments`);
  await page.getByRole('button', { name: '开始翻译', exact: true }).click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect
    .poll(async () => (await (await request.get(`${address}/api/projects/${id}`)).json()).jobs[0]?.status)
    .toBe('cancelled');
  await page.reload();
  await expect(page.getByText('已取消', { exact: true }).first()).toBeVisible();
  await request.post(modelAddress + '/control', { data: { delay: 20, failures: 1 } });
  await page.getByRole('button', { name: '继续翻译', exact: true }).click();
  await expect
    .poll(async () => (await (await request.get(`${address}/api/projects/${id}`)).json()).jobs[0]?.status)
    .toBe('review');
  const usage = await (await request.get(`${address}/api/projects/${id}/request-usage`)).json();
  expect(usage.jobs[0].failedRequests).toBeGreaterThan(0);
});

test('large card scan, memory lookup and browser load expose measured timings', async ({
  page,
  request,
}, info) => {
  const entries = Array.from({ length: 3000 }, (_, id) => ({
    id,
    keys: [`place_${id}`],
    content: `Location ${id} has a harbor and a library. {{user}} visits the town.`,
  }));
  const start = performance.now();
  const { id } = await (
    await request.post(address + '/api/projects', {
      data: { card: { name: 'Large fixture', description: 'Harbor', character_book: { entries } } },
    })
  ).json();
  const imported = performance.now();
  expect(
    (await request.post(`${address}/api/projects/${id}/scan`, { data: { scope: 'all' } })).ok(),
  ).toBeTruthy();
  const scanned = performance.now();
  expect((await request.get(`${address}/api/projects/${id}/translation-memory`)).ok()).toBeTruthy();
  const searched = performance.now();
  await page.goto(`${address}/?project=${id}&tab=segments`);
  await expect(page.getByRole('button', { name: '开始翻译', exact: true })).toBeVisible();
  const metrics = {
    entries: entries.length,
    importMs: imported - start,
    scanMs: scanned - imported,
    memoryLookupMs: searched - scanned,
    browserReadyMs: performance.now() - searched,
  };
  await info.attach('large-card-metrics.json', {
    body: JSON.stringify(metrics, null, 2),
    contentType: 'application/json',
  });
  console.log('Large card timings:', metrics);
});

test('manual drafts and approval survive cancellation, resume and ordinary runs', async ({ request }) => {
  await request.post(modelAddress + '/control', { data: { delay: 1500, failures: 0 } });
  const { id } = await (
    await request.post(address + '/api/projects', {
      data: { card: { name: 'Manual', description: 'Harbor', scenario: 'Morning', personality: 'Kind' } },
    })
  ).json();
  const project = address + '/api/projects/' + id;
  await request.post(project + '/scan', { data: { scope: 'all' } });
  const details = async () => (await request.get(project)).json();
  const fields = (await details()).segments;
  const segment = (text: string) =>
    address + '/api/segments/' + fields.find((s: any) => s.sourceText === text).id;
  const job = await (await request.post(project + '/jobs', { data: { scope: 'all' } })).json();
  await request.post(address + '/api/jobs/' + job.id + '/cancel');
  await request.patch(segment('Harbor'), { data: { finalText: '人工定稿', reviewStatus: 'approved' } });
  await request.patch(segment('Morning'), { data: { finalText: '清晨', reviewStatus: 'untranslated' } });
  await request.post(modelAddress + '/control', { data: { delay: 5, failures: 0 } });
  expect((await request.post(address + '/api/jobs/' + job.id + '/resume')).ok()).toBeTruthy();
  await expect.poll(async () => (await details()).jobs[0].status).toBe('review');
  const after = await details();
  expect(after.segments.find((s: any) => s.sourceText === 'Harbor')).toMatchObject({
    finalText: '人工定稿',
    reviewStatus: 'approved',
  });
  expect(after.segments.find((s: any) => s.sourceText === 'Morning')).toMatchObject({
    finalText: '清晨',
    reviewStatus: 'pending',
  });
  expect((await request.post(project + '/jobs', { data: { scope: 'all' } })).status()).toBe(400);
  await request.patch(segment('Harbor'), { data: { finalText: '改后草稿' } });
  expect((await (await request.get(project + '/export')).json()).description).toBe('Harbor');
});

test('manual revision history restores an older draft and rejects stale saves', async ({ page, request }) => {
  const created = await request.post(address + '/api/projects', {
    data: { card: { name: 'History', description: 'Harbor' } },
  });
  const { id } = await created.json();
  const project = address + '/api/projects/' + id;
  await request.post(project + '/scan', { data: { scope: 'all' } });
  const detail = await (await request.get(project)).json();
  const segment = detail.segments.find((item: any) => item.sourceText === 'Harbor');
  const endpoint = address + '/api/segments/' + segment.id;
  expect(segment.editRevision).toBe(0);
  const first = await request.patch(endpoint, {
    data: { finalText: '第一版', reviewStatus: 'approved', expectedRevision: 0 },
  });
  expect(first.ok()).toBeTruthy();
  const afterFirst = await (await request.get(project)).json();
  const current = afterFirst.segments.find((item: any) => item.id === segment.id);
  const stale = await request.patch(endpoint, {
    data: { finalText: '过期修改', reviewStatus: 'pending', expectedRevision: 0 },
  });
  expect(stale.status()).toBe(409);
  expect((await stale.json()).code).toBe('EDIT_CONFLICT');
  const second = await request.patch(endpoint, {
    data: { finalText: '第二版', reviewStatus: 'pending', expectedRevision: current.editRevision },
  });
  expect(second.ok()).toBeTruthy();
  const history = await (await request.get(endpoint + '/history')).json();
  expect(history.items[0]).toMatchObject({ text: '第一版', status: 'approved' });

  await page.goto(`${address}/?project=${id}&tab=review&segment=${segment.id}`);
  await page.getByRole('button', { name: '修改历史', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '人工译文修改历史' })).toBeVisible();
  await page.getByRole('button', { name: '对比并恢复', exact: true }).click();
  await page.getByRole('button', { name: '恢复为待审核草稿', exact: true }).click();
  await expect(page.getByLabel('人工定稿', { exact: true })).toHaveValue('第一版');
  await expect.poll(async () => (await (await request.get(project)).json()).segments.find((item: any) => item.id === segment.id).finalText).toBe('第一版');
  const restored = (await (await request.get(project)).json()).segments.find((item: any) => item.id === segment.id);
  expect(restored.reviewStatus).toBe('pending');
  expect((await (await request.get(project + '/export')).json()).description).toBe('Harbor');
  expect((await (await request.get(endpoint + '/history')).json()).items.map((item:any) => item.text)).toContain('第二版');

  const staleBulk = await request.post(project + '/review-bulk', {
    data:{action:'clear-manual',segmentIds:[segment.id],expectedRevisions:{[segment.id]:0}},
  });
  expect(staleBulk.status()).toBe(409);
  expect((await (await request.get(project)).json()).segments.find((item:any)=>item.id===segment.id).finalText).toBe('第一版');

  await page.getByLabel('人工定稿', { exact:true }).fill('本地编辑');
  const remote = await request.patch(endpoint, {
    data:{finalText:'另一窗口定稿',reviewStatus:'approved',expectedRevision:restored.editRevision},
  });
  expect(remote.ok()).toBeTruthy();
  await page.getByRole('button', {name:'保存修改',exact:true}).click();
  await expect(page.getByText('段落已在别处更新', {exact:true})).toBeVisible();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await expect(page.getByLabel('人工定稿',{exact:true})).toHaveValue('本地编辑');
  expect((await (await request.get(project)).json()).segments.find((item:any)=>item.id===segment.id).finalText).toBe('另一窗口定稿');
});

test('a persistent 503 uses three HTTP attempts total for one segment', async ({ request }) => {
  await request.post(modelAddress + '/control', { data: { delay: 5, failures: 12 } });
  try {
    const { id } = await (
      await request.post(address + '/api/projects', {
        data: { card: { name: 'Retry', description: 'Harbor' } },
      })
    ).json();
    const project = address + '/api/projects/' + id;
    await request.post(project + '/scan', { data: { scope: 'all' } });
    const segment = (await (await request.get(project)).json()).segments[0];
    const job = await (
      await request.post(project + '/retranslate', { data: { segmentIds: [segment.id] } })
    ).json();
    await expect
      .poll(async () => (await (await request.get(address + '/api/jobs/' + job.id)).json()).status)
      .toBe('review_with_errors');
    const usage = await (await request.get(project + '/request-usage')).json();
    expect(usage.jobs[0].requests).toBe(3);
  } finally {
    await request.post(modelAddress + '/control', { data: { delay: 25, failures: 0 } });
  }
});


test('concurrent starts bill once and empty manual drafts display the retried machine translation', async ({page,request}) => {
  await request.post(modelAddress+'/control',{data:{delay:300,failures:0}});
  const {id}=await (await request.post(address+'/api/projects',{data:{card:{name:'Concurrent',description:'Harbor'}}})).json();
  const project=address+'/api/projects/'+id;
  await request.post(project+'/scan',{data:{scope:'all'}});
  const starts=await Promise.all([request.post(project+'/jobs',{data:{scope:'all'}}),request.post(project+'/jobs',{data:{scope:'all'}})]);
  expect(starts.every(response=>response.ok())).toBeTruthy();
  const [first,second]=await Promise.all(starts.map(response=>response.json()));
  expect(first.id).toBe(second.id);
  const details=async()=>(await request.get(project)).json();
  await expect.poll(async()=>(await details()).jobs[0].status).toBe('review');
  const done=await details();
  expect(done.jobs).toHaveLength(1);
  const usage=await (await request.get(project+'/request-usage')).json();
  expect(usage.jobs[0].requests).toBe(done.jobs[0].totalItems);
  const segment=done.segments.find((item:any)=>item.sourceText==='Harbor');
  const endpoint=address+'/api/segments/'+segment.id;
  expect((await request.patch(endpoint,{data:{finalText:'   ',reviewStatus:'untranslated',expectedRevision:segment.editRevision}})).ok()).toBeTruthy();
  expect((await request.post(project+'/jobs',{data:{scope:'all'}})).ok()).toBeTruthy();
  await expect.poll(async()=>(await details()).segments.find((item:any)=>item.id===segment.id).reviewStatus).toBe('pending');
  const retried=(await details()).segments.find((item:any)=>item.id===segment.id);
  expect(retried.finalText).toBeNull();
  expect(retried.translatedText).toBeTruthy();
  await page.goto(`${address}/?project=${id}&tab=review&segment=${segment.id}`);
  await expect(page.getByLabel('人工定稿',{exact:true})).toHaveValue(retried.translatedText);
  await page.getByRole('button',{name:'通过',exact:true}).click();
  await expect.poll(async()=>(await details()).segments.find((item:any)=>item.id===segment.id).reviewStatus).toBe('approved');
  expect((await (await request.get(project+'/export')).json()).description).toBe(retried.translatedText);
  await request.post(modelAddress+'/control',{data:{delay:25,failures:0}});
});
