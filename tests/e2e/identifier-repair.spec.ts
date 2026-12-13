import { test, expect } from '@playwright/test';
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { zipSync, strToU8 } from 'fflate';
import { createRisuModule } from '../../server/domain/card/risum.js';
import { parseCharx } from '../../server/domain/card/charx.js';
import { missingRisuActionCallbacks } from '../../server/domain/card/risu-actions.js';

test('old-card repair requires review before downloading a preserved CHARX', async ({ page, request }, info) => {
  const child: ChildProcess = fork(fileURLToPath(new URL('./fixture-server.mjs', import.meta.url)), [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  child.stdout?.on('data', () => {}); child.stderr?.on('data', () => {});
  const address = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('isolated fixture startup timeout')), 30000);
    child.once('message', value => { clearTimeout(timer); resolve((value as { address: string }).address); });
    child.once('exit', code => { clearTimeout(timer); reject(Error(`fixture exited ${code}`)); });
  });
  expect(new URL(address).port).not.toBe('8787');
  const module = { regex: [{ in: 'PANEL', type: 'editdisplay', out: '<button risu-trigger="Panel77_Start">Start</button>' }],
    trigger: [{ effect: [{ code: 'function Panel77_Start(id) return id end' }] }] };
  const bytes = (translated: boolean) => {
    const m = structuredClone(module);
    if (translated) m.regex[0].out = '<button risu-trigger="Panel77_开始">开始</button>';
    return Buffer.from(zipSync({ 'card.json': strToU8('{"data":{"name":"Synthetic repair fixture"}}'),
      'module.risum': createRisuModule(m, [new Uint8Array([1, 2, 3])]), 'assets/keep.bin': new Uint8Array([9, 8, 7]) }));
  };
  try {
    const created = await request.post(`${address}/api/projects`, { data: { card: { name: 'Repair fixture', description: 'Hello' } } });
    const { id } = await created.json();
    await page.goto(`${address}/?project=${id}&tab=export`);
    await page.getByText('修复旧译卡中的程序标识符（CHARX）', { exact: true }).click();
    await page.getByLabel('修复使用的正确原件').setInputFiles({ name: 'correct.charx', mimeType: 'application/zip', buffer: bytes(false) });
    await page.getByLabel('待修复译卡', { exact: true }).setInputFiles({ name: 'translated.charx', mimeType: 'application/zip', buffer: bytes(true) });
    await page.getByRole('button', { name: '生成修复清单' }).click();
    await expect(page.getByRole('button', { name: '导出已确认的 0 项修复' })).toBeDisabled();
    await expect(page.getByText('当前 Lua 中存在静态定义', { exact: true })).toBeVisible();
    await page.getByLabel('确认修复 Panel77_开始').check();
    await page.screenshot({ path: info.outputPath('identifier-repair-review.png'), fullPage: true });
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出已确认的 1 项修复' }).click();
    const download = await downloadPromise;
    const output = parseCharx(await readFile((await download.path())!));
    expect(missingRisuActionCallbacks(output.module!)).toEqual([]);
    expect((output.module!.regex as typeof module.regex)[0].out).toContain('>开始</button>');
    await expect(page.getByRole('status')).toContainText('已导出 1 项审核后的修复');
  } finally {
    child.send('close');
    await new Promise<void>(resolve => { child.once('exit', () => resolve()); setTimeout(() => { child.kill(); resolve(); }, 8000).unref(); });
  }
});
