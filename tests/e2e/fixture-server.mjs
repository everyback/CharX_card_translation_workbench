import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = await mkdtemp(path.join(os.tmpdir(), 'ctw-browser-'));
process.chdir(directory);
for (const key of Object.keys(process.env)) if (/^(WORKBENCH_|TRANSLATION_)/.test(key)) delete process.env[key];
Object.assign(process.env, { WORKBENCH_EMBEDDED: '1', WORKBENCH_DATA_DIR: directory, WORKBENCH_WEB_DIR: path.join(root, 'dist') });
let delay = 25, failures = 0, calls = 0;
const model = createServer(async (request, response) => {
  const chunks = []; for await (const chunk of request) chunks.push(chunk);
  const input = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  if (request.url === '/control') { delay = input.delay ?? delay; failures = input.failures ?? failures; response.end(JSON.stringify({ calls })); return; }
  calls++;
  await new Promise(resolve => setTimeout(resolve, delay));
  if (failures-- > 0) { response.writeHead(503, { 'retry-after': '0' }); response.end('{}'); return; }
  const text = input.messages?.find(m => m.role === 'user')?.content || '';
  const content = [...text.matchAll(/<<<ID:([^>]+)>>>\s*([\s\S]*?)\s*<<<END>>>/g)].map(([, id, source]) => `<<<ID:${id}>>>\n${source.includes('KEEP') ? '你好 ' + (source.match(/__CTW_KEEP_\d+__/g) || []).join(' ') : source === 'forest' ? '森林' : '已翻译文本'}\n<<<END>>>`).join('\n');
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } }));
});
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
const modelAddress = `http://127.0.0.1:${model.address().port}`;
const { startWorkbenchServer, stopWorkbenchServer } = await import(new URL('../../dist-server/server/routes/api.js', import.meta.url));
const { updateSettings } = await import(new URL('../../dist-server/server/scheduler.js', import.meta.url));
await updateSettings({ apiBaseUrl: modelAddress, apiKey: 'synthetic-browser-key', model: 'fixture', sourceLanguage: 'en', targetLanguage: 'zh-CN', streamingEnabled: false, concurrency: 2, batchItems: 1 });
const server = await startWorkbenchServer({ host: '127.0.0.1', port: 0 });
process.send?.({ address: server.address, modelAddress });
async function close() {
  await stopWorkbenchServer();
  await new Promise(resolve => model.close(resolve));
  process.chdir(root);
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  process.exit(0);
}
process.on('message', message => { if (message === 'close') void close(); });
process.on('SIGTERM', () => void close());
