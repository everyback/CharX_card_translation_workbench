import { test, expect } from '@playwright/test';
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let child: ChildProcess, address: string;
test.beforeAll(async () => {
  child = fork(fileURLToPath(new URL('./fixture-server.mjs', import.meta.url)), [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let errors = '';
  child.stdout?.on('data', () => {});
  child.stderr?.on('data', chunk => { errors += chunk.toString(); });
  address = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Fixture startup timed out: ${errors}`)), 30000);
    child.once('message', value => { clearTimeout(timeout); resolve((value as { address: string }).address); });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Fixture exited ${code}: ${errors}`)); });
  });
  expect(new URL(address).port).not.toBe('8787');
});
test.afterAll(async () => {
  if (child?.connected) {
    child.send('close');
    await new Promise<void>(resolve => { child.once('exit', () => resolve()); setTimeout(() => { child.kill(); resolve(); }, 8000).unref(); });
  }
});

for (const viewport of [{ width: 1440, height: 1000 }, { width: 1440, height: 600 }, { width: 1024, height: 768 }]) {
  test(`review context stays compact and scrollable at ${viewport.width}x${viewport.height}`, async ({ page, request }, info) => {
    await page.setViewportSize(viewport);
    const sourceText = 'A long history in the harbor.';
    const { id } = await (await request.post(`${address}/api/projects`, { data: { card: { name: 'Review layout', description: sourceText } } })).json();
    await request.post(`${address}/api/projects/${id}/scan`, { data: { scope: 'all' } });
    const detail = await (await request.get(`${address}/api/projects/${id}`)).json();
    const segment = detail.segments.find((candidate: { sourceText: string }) => candidate.sourceText === sourceText);
    expect((await request.patch(`${address}/api/segments/${segment.id}`, { data: { finalText: '港口历史', reviewStatus: 'pending' } })).ok()).toBeTruthy();
    // A bounded synthetic response isolates layout behavior from memory matching.
    await page.route('**/translation-memory?segmentId=*', route => route.fulfill({ json: {
      matches: [{ context: { labels: ['Harbor history'], path: 'description', kind: 'field', nearby: [{ field: 'content', text: 'A neighboring story.\n'.repeat(70) }] }, conflict: false,
        candidates: Array.from({ length: 12 }, (_, index) => ({ sourceProjectName: `历史版本 ${index + 1}`, sourceSegmentId: `history-${index}`, sourceText, translation: `历史译文 ${index + 1}\n${'港口里的故事。\n'.repeat(8)}`, exact: true, reason: '原文、上下文与保护检查一致' })) }],
    } }));
    await page.goto(`${address}/?project=${id}&tab=review&segment=${segment.id}`);
    const panel = page.locator('.context-panel');
    const summary = panel.locator(':scope > summary');
    const content = page.getByRole('region', { name: '上下文与历史译文内容' });
    await expect(summary).toContainText('历史 12 条');
    await expect(panel).not.toHaveAttribute('open');
    expect((await panel.boundingBox())!.height).toBeLessThan(56);
    await page.screenshot({ path: info.outputPath('review-collapsed.png') });
    await summary.click();
    await expect(content).toBeVisible();
    const bounds = await content.boundingBox();
    expect(bounds!.height).toBeLessThanOrEqual(Math.min(viewport.height * 0.28, 240) + 1);
    expect(await content.evaluate(element => element.scrollHeight > element.clientHeight)).toBeTruthy();
    await panel.getByText('相邻字段 · content', { exact: true }).click();
    expect((await content.boundingBox())!.height).toBeLessThanOrEqual(Math.min(viewport.height * 0.28, 240) + 1);
    await content.hover({ position: { x: bounds!.width - 12, y: 20 } });
    await page.mouse.wheel(0, 300);
    await expect.poll(() => content.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    await content.focus();
    await page.keyboard.press('End');
    await expect.poll(() => content.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    if (viewport.width > 1040 && viewport.height >= 900) {
      await expect(page.getByLabel('人工定稿', { exact: true })).toBeInViewport();
      await expect(page.getByRole('button', { name: '通过', exact: true })).toBeInViewport();
    }
    await page.screenshot({ path: info.outputPath('review-expanded.png') });
    await panel.getByRole('button', { name: '用作人工草稿', exact: true }).last().click();
    const draft = page.getByLabel('人工定稿', { exact: true });
    await expect(draft).toHaveValue(/历史译文 12/);
    await draft.scrollIntoViewIfNeeded();
    await expect(draft).toBeInViewport();
    await draft.fill('布局滚动后保存的人工稿');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect.poll(async () => (await (await request.get(`${address}/api/projects/${id}`)).json()).segments.find((candidate: { id: string }) => candidate.id === segment.id).finalText).toBe('布局滚动后保存的人工稿');
    await summary.click();
    await expect(panel).not.toHaveAttribute('open');
  });
}
