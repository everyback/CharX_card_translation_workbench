import { test,expect } from '@playwright/test';
import { fork,type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { zipSync,strToU8,unzipSync,strFromU8 } from 'fflate';
let child: ChildProcess, address: string, modelAddress: string;
test.beforeAll(async () => {
  child = fork(fileURLToPath(new URL('./fixture-server.mjs', import.meta.url)), [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let errors = '';
  child.stdout?.on('data', () => {}); child.stderr?.on('data', chunk => { errors += chunk.toString(); });
  const ready = await new Promise<{ address: string; modelAddress: string }>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Fixture startup timed out: ${errors}`)), 30000);
    child.once('message', value => { clearTimeout(timeout); resolve(value as { address: string; modelAddress: string }); });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Fixture exited ${code}: ${errors}`)); });
  });
  ({ address, modelAddress } = ready);
  expect(new URL(address).port).not.toBe('8787');
});
test.afterAll(async () => {
  if (child?.connected) {
    child.send('close');
    await new Promise<void>(resolve => { child.once('exit', () => resolve()); setTimeout(() => { child.kill(); resolve(); }, 8000).unref(); });
  }
});

test('save and switch endpoints manually without trial calls',async({page,request})=>{
  const before=await (await request.post(modelAddress+'/control',{data:{}})).json();
  await page.goto(address);await page.getByRole('button',{name:/模型设置|模型与调度/}).first().click();
  await page.getByText('保存多套接口与切换',{exact:true}).click();
  await page.getByLabel('已保存接口',{exact:true}).selectOption('');
  await page.getByLabel('接口配置名称',{exact:true}).fill('备用测试接口');
  await page.getByLabel('保存接口地址',{exact:true}).fill(modelAddress);
  await page.getByLabel('保存接口模型',{exact:true}).fill('second-fixture');
  await page.getByLabel('保存接口密钥',{exact:true}).fill('synthetic-alternate');
  await page.getByRole('button',{name:'保存接口配置',exact:true}).click();
  await expect(page.getByText('接口已保存。点击“使用此接口”才会切换。')).toBeVisible();
  expect((await (await request.get(address+'/api/settings')).json()).model).toBe('fixture');
  await page.getByRole('button',{name:'使用此接口',exact:true}).click();
  await expect(page.getByText('已切换；后续新任务使用此接口。')).toBeVisible();
  expect((await (await request.get(address+'/api/settings')).json()).model).toBe('second-fixture');
  const profiles=await (await request.get(address+'/api/provider-profiles')).text();expect(profiles).not.toContain('synthetic-alternate');
  const after=await (await request.post(modelAddress+'/control',{data:{}})).json();expect(after.calls).toBe(before.calls);
});

test('debug aliases and sandboxed visible preview with local images',async({page,request},info)=>{
  const original=await readFile(new URL('../../node_modules/png-chunks-extract/test.png',import.meta.url));
  const html='<style>@import url("https://blocked.invalid/style");.label{width:280px;color:red}</style><div class="label"><button onclick="top.location=\'https://blocked.invalid/click\'">Open</button><img src="assets/test.png"><img src="https://blocked.invalid/image"><a href="https://blocked.invalid/link">Link</a></div><script>top.__previewExecuted=1;fetch("https://blocked.invalid/script")</script>';
  const card={name:'Preview fixture',description:html,character_book:{entries:[{id:1,keys:['forest'],content:'Forest story'}]}};
  const created=await request.post(address+'/api/projects/import',{multipart:{file:{name:'preview.charx',mimeType:'application/octet-stream',buffer:Buffer.from(zipSync({'card.json':strToU8(JSON.stringify(card)),'assets/test.png':original}))}}});
  const {id}=await created.json();await request.post(`${address}/api/projects/${id}/scan`,{data:{scope:'all'}});
  const detail=await (await request.get(`${address}/api/projects/${id}`)).json();const alias=detail.segments.find((s:any)=>s.kind==='lorebook-key-alias');expect(alias).toBeTruthy();
  await request.patch(`${address}/api/segments/${alias.id}`,{data:{finalText:'森林',reviewStatus:'approved'}});
  const label=detail.segments.find((s:any)=>s.sourceText.includes('Open'));expect(label).toBeTruthy();await request.patch(`${address}/api/segments/${label.id}`,{data:{finalText:label.sourceText.replace('Open','打开'),reviewStatus:'approved'}});
  let externalRequests=0;page.on('request',r=>{if(r.url().includes('blocked.invalid'))externalRequests++;});
  await page.goto(`${address}/?project=${id}&tab=export`);
  await page.getByText('世界书触发调试器',{exact:true}).click();await page.getByLabel('触发测试文本').fill('森林');await page.getByRole('button',{name:'对比触发结果'}).click();
  await expect(page.getByText('译名 · 主词：森林')).toBeVisible();await expect(page.getByText(/SillyTavern 1.19.0/)).toBeVisible();
  await page.getByText('可见内容对比预览',{exact:true}).click();await page.getByRole('button',{name:'加载 / 刷新预览'}).click();
  await page.getByLabel('预览字段',{exact:true}).selectOption('card.description');await page.getByLabel('预览宽度',{exact:true}).selectOption('320');
  const before=page.frameLocator('iframe[title="原卡静态预览"]'),after=page.frameLocator('iframe[title="审核稿静态预览"]');
  await expect(before.getByRole('button',{name:'Open'})).toBeDisabled();await expect(after.getByRole('button',{name:'打开'})).toBeDisabled();
  await expect(after.locator('img')).toHaveAttribute('src',/^data:image\/png;base64,/);expect(await after.locator('script').count()).toBe(0);expect(await after.locator('a[href]').count()).toBe(0);
  expect(await page.evaluate(()=>('__previewExecuted'in window))).toBe(false);expect(externalRequests).toBe(0);
  await page.screenshot({path:info.outputPath('debug-preview.png'),fullPage:true});
});

test('batch queue translates sequentially, centralizes review and exports only approved drafts',async({page,request},info)=>{
  await request.put(address+'/api/settings',{data:{model:'second-fixture'}});
  await request.post(modelAddress+'/control',{data:{delay:180,failures:0}});
  const ids:string[]=[];
  for(const name of ['Queue card A','Queue card B'])ids.push((await (await request.post(address+'/api/projects',{data:{card:{name,description:'Hello {{user}}'}}})).json()).id);
  await page.goto(address+'/?tab=library');await page.getByText('批量处理队列',{exact:true}).click();
  for(const name of ['Queue card A','Queue card B'])await page.getByRole('checkbox',{name,exact:true}).check();
  await page.getByRole('checkbox',{name:'扫描后排队翻译（使用当前接口，会产生模型用量）'}).check();
  const created=page.waitForResponse(r=>r.url().endsWith('/api/batches')&&r.request().method()==='POST');await page.getByRole('button',{name:'创建批量队列'}).click();const {id}=await (await created).json();
  let observedFirst=false;
  await expect.poll(async()=>{const run=(await (await request.get(address+'/api/batches')).json()).find((r:any)=>r.id===id);if(run.items[0].status==='translating'&&run.items[1].status==='queued')observedFirst=true;return run.status;},{timeout:30000,intervals:[50]}).toBe('completed');
  expect(observedFirst).toBe(true);
  const first=await (await request.get(`${address}/api/projects/${ids[0]}`)).json(),second=await (await request.get(`${address}/api/projects/${ids[1]}`)).json();
  expect(first.jobs[0].model).toBe('second-fixture');expect(second.jobs[0].model).toBe('second-fixture');
  const field=first.segments.find((s:any)=>s.sourceText==='Hello {{user}}');await request.patch(`${address}/api/segments/${field.id}`,{data:{finalText:'已审核的问候 {{user}}',reviewStatus:'approved'}});
  await page.reload();await page.getByText('批量处理队列',{exact:true}).click();
  const event=page.waitForEvent('download');await page.getByRole('button',{name:'批量导出审核稿'}).click();const download=await event;const path=info.outputPath('batch.zip');await download.saveAs(path);
  const zip=unzipSync(await readFile(path));const manifest=JSON.parse(strFromU8(zip['manifest.json']));expect(manifest).toHaveLength(2);
  expect(JSON.parse(strFromU8(zip[manifest[0].filename])).description).toBe('已审核的问候 {{user}}');expect(JSON.parse(strFromU8(zip[manifest[1].filename])).description).toBe('Hello {{user}}');
  await page.screenshot({path:info.outputPath('batch-queue.png'),fullPage:true});
});
