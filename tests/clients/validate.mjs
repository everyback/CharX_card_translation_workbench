// Optional fixed-checkout integration test. Never point this at a running user instance.
import assert from 'node:assert/strict';
import { fork, spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { chromium } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { createRisuModule } from '../../dist-server/server/domain/card/risum.js';
import { writeCardPng } from '../../dist-server/server/domain/card/png.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).map(arg => { const i = arg.indexOf('='); return [arg.slice(0, i), arg.slice(i + 1)]; }));
if (!args['--risu'] || !args['--tavern']) throw new Error('Supply --risu=<disposable RisuAI checkout> --tavern=<disposable SillyTavern checkout>, with dependencies already installed.');
const directory = await mkdtemp(path.join(os.tmpdir(), 'ctw-client-run-'));
const output = path.join(root, 'test-results', 'clients'); await mkdir(output, { recursive: true });
const children = [];
let browser;
const revisions = JSON.parse(await readFile(new URL('./versions.json', import.meta.url), 'utf8'));
const results = { generatedAt: new Date().toISOString(), clients: {}, checks: [], limitations: ['Synthetic fixtures only; no claim of arbitrary-card script, button or live model-request equivalence.'] };
const port = async () => {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const value = probe.address().port; await new Promise(resolve => probe.close(resolve)); return value;
};
async function start(checkout, entry, options, env = {}) {
  const p = spawn(process.execPath, [entry, ...options], { cwd: checkout, windowsHide: true, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(p); let log = ''; p.stdout.on('data', v => { log = (log + v).slice(-8000); }); p.stderr.on('data', v => { log = (log + v).slice(-8000); });
  return { p, log: () => log };
}
async function ready(url, process) {
  for (let i = 0; i < 240; i++) {
    if (process.p.exitCode !== null) throw new Error(process.log());
    try { if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Startup timeout: ${process.log()}`);
}
try {
  for (const [client, checkout] of [['RisuAI', args['--risu']], ['SillyTavern', args['--tavern']]]) {
    results.clients[client] = { commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8', windowsHide: true }).trim() };
    assert.equal(results.clients[client].commit, revisions[client], `${client} checkout differs from tests/clients/versions.json`);
  }
  const tavernPort = await port(), risuPort = await port();
  const tavernURL = `http://127.0.0.1:${tavernPort}`, risuURL = `http://127.0.0.1:${risuPort}`;
  const tavern = await start(args['--tavern'], 'server.js', ['--port', String(tavernPort), '--listen', 'false', '--listenAddressIPv4', '127.0.0.1', '--enableIPv6', 'false', '--browserLaunchEnabled', 'false', '--dataRoot', path.join(directory, 'tavern-data'), '--configPath', path.join(directory, 'tavern-config.yaml')]);
  const risu = await start(args['--risu'], 'node_modules/vite/bin/vite.js', ['--host', '127.0.0.1', '--port', String(risuPort), '--strictPort'], { VITE_RISU_LEGAL_CONFIGURED: 'TRUE' });
  await Promise.all([ready(tavernURL, tavern), ready(risuURL, risu)]);
  const workbench = fork(path.join(root, 'tests/e2e/fixture-server.mjs'), [], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  children.push(workbench); workbench.stdout.on('data', () => {}); workbench.stderr.on('data', () => {});
  const { address } = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Workbench startup timeout')), 30000);
    workbench.once('message', data => { clearTimeout(timer); resolve(data); });
  });
  const json = async (url, method = 'GET', data) => {
    const r = await fetch(address + url, { method, ...(data === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }) });
    const body = await r.json(); assert.ok(r.ok, JSON.stringify(body)); return body;
  };
  const pixel = await readFile(path.join(root, 'node_modules/png-chunks-extract/test.png'));
  const entry = { id: 1, keys: ['forest'], secondary_keys: [], content: 'Forest story', enabled: true, insertion_order: 100, case_sensitive: false, use_regex: false, constant: false, selective: false, position: 'before_char', extensions: {} };
  const card = { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Client fixture', description: 'Hello {{user}}', personality: 'Calm', scenario: 'A harbor', first_mes: 'Welcome', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: 'synthetic', character_version: '1', extensions: {}, character_book: { name: 'Fixture lore', entries: [entry] } } };
  const module = { name: 'Client module', description: 'Hello {{user}}', lorebook: [{ key: 'forest', secondkey: '', content: 'Forest story', comment: 'Fixture lore', mode: 'normal', insertorder: 100, alwaysActive: false, selective: false }], regex: [], trigger: [], assets: [['fixture', '', 'png']] };
  const sources = { json: Buffer.from(JSON.stringify(card)), png: writeCardPng(pixel, card, ['chara','ccv3']), charx: Buffer.from(zipSync({ 'card.json': strToU8(JSON.stringify(card)), 'assets/icon.png': pixel })), risum: createRisuModule(module, [pixel]) };
  const artifacts = {};
  for (const [format, source] of Object.entries(sources)) {
    const form = new FormData(); form.append('file', new Blob([source]), `fixture.${format}`);
    const r = await fetch(address + '/api/projects/import', { method: 'POST', body: form }); assert.ok(r.ok);
    const { id } = await r.json(); await json(`/api/projects/${id}/scan`, 'POST', { scope: 'all' });
    const detail = await json(`/api/projects/${id}`);
    for (const s of detail.segments) {
      const translation = s.sourceText === 'Hello {{user}}' ? '你好 {{user}}' : s.sourceText === 'Forest story' ? '森林故事' : s.kind === 'lorebook-key-alias' && s.sourceText === 'forest' ? '森林' : null;
      if (translation) await json(`/api/segments/${s.id}`, 'PATCH', { finalText: translation, reviewStatus: 'approved' });
    }
    const exported = await fetch(address + `/api/projects/${id}/export`); assert.ok(exported.ok);
    artifacts[format] = Buffer.from(await exported.arrayBuffer());
    await writeFile(path.join(output, `fixture.${format}`), artifacts[format]);
  }
  browser = await chromium.launch();
  const st = await browser.newPage(); await st.goto(tavernURL);
  await st.waitForFunction(async () => Boolean((await import('/script.js')).getRequestHeaders()['X-CSRF-Token']));
  const headers = await st.evaluate(async () => (await import('/script.js')).getRequestHeaders({ omitContentType: true }));
  results.clients.SillyTavern.version = JSON.parse(await readFile(path.join(args['--tavern'], 'package.json'), 'utf8')).version;
  for (const format of ['json','png','charx']) {
    const r = await st.request.post(tavernURL + '/api/characters/import', { headers, multipart: { file_type: format, avatar: { name: `fixture.${format}`, mimeType: 'application/octet-stream', buffer: artifacts[format] } } });
    const imported = await r.json(); assert.ok(imported.file_name, JSON.stringify(imported));
    const data = await (await st.request.post(tavernURL + '/api/characters/get', { headers, data: { avatar_url: imported.file_name + '.png' } })).json();
    assert.equal(data.description, '你好 {{user}}'); assert.equal(data.data.character_book.entries[0].content, '森林故事');
    assert.deepEqual(data.data.character_book.entries[0].keys, ['forest','森林']);
    results.checks.push({ client: 'SillyTavern', format, import: 'passed', approvedText: 'passed', originalAndAlias: 'passed' });
  }
  // Use the actual client's scanner with a worldbook converted from our export.
  const stTrigger = await st.evaluate(async ({ exported, token }) => {
    const wi = await import('/scripts/world-info.js');
    const data = wi.convertCharacterBook(exported.data.character_book);
    const saved = await fetch('/api/worldinfo/edit', { method: 'POST', headers: { 'content-type': 'application/json', 'X-CSRF-Token': token }, body: JSON.stringify({ name: 'ctw-synthetic', data }) });
    if (!saved.ok) throw new Error('Worldbook fixture save failed');
    wi.setWorldInfoSettings({ world_info: ['ctw-synthetic'], world_info_depth: 2, world_info_budget: 80, world_info_match_whole_words: false }, { world_names: ['ctw-synthetic'] });
    const output = {};
    for (const key of ['forest', '森林', 'unrelated']) { const result = await wi.checkWorldInfo([key], 8192, true); output[key] = [...result.allActivatedEntries].map(e => e.content); }
    return output;
  }, { exported: JSON.parse(artifacts.json.toString()), token: headers['X-CSRF-Token'] });
  assert.ok(stTrigger.forest.some(text => text.includes('森林故事'))); assert.ok(stTrigger['森林'].some(text => text.includes('森林故事'))); assert.equal(stTrigger.unrelated.length, 0);
  results.checks.push({ client: 'SillyTavern', worldbookScanner: 'passed', positiveKeys: ['forest','森林'], negativeControl: 'passed' });
  await st.screenshot({ path: path.join(output, 'sillytavern.png') });
  const risuPage = await browser.newPage();
  // Host upstream modules without mounting its onboarding/autosave UI watchers.
  // The importers, storage, parser, tokenizer and scanner remain upstream code.
  await risuPage.route(risuURL + '/ctw-test', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>RisuAI integration fixture</title><p>Testing upstream importers and worldbook scanner.</p>' }));
  await risuPage.goto(risuURL + '/ctw-test');
  // Vite may reload once while discovering the lazy lorebook/tokenizer graph.
  for (let attempt = 0; ; attempt++) {
    try {
      await risuPage.evaluate(async () => {
        await Promise.all([import('/src/ts/characterCards.ts'), import('/src/ts/process/modules.ts'), import('/src/ts/process/lorebook.svelte.ts')]);
        const db = await import('/src/ts/storage/database.svelte.ts'); db.setDatabase(db.getDatabase());
        db.getDatabase().aiModel = 'reverse_proxy'; db.getDatabase().customTokenizer = 'tik';
        await (await import('/src/ts/tokenizer.ts')).tokenize('森林故事');
      });
      await risuPage.waitForLoadState('networkidle'); break;
    } catch (error) { if (attempt >= 2 || !/context was destroyed|navigation/i.test(String(error))) throw error; await risuPage.waitForLoadState('load'); }
  }
  for (const format of ['json','png','charx','risum']) {
    const imported = await risuPage.evaluate(async ({ bytes, format }) => {
      const db = await import('/src/ts/storage/database.svelte.ts');
      db.setDatabase(db.getDatabase());
      if (format === 'risum') {
        const bufferModule = await import('/node_modules/.vite/deps/buffer.js');
        const Buffer = bufferModule.Buffer || bufferModule.default.Buffer;
        const { readModule } = await import('/src/ts/process/modules.ts');
        const module = await readModule(Buffer.from(bytes));
        return { version: db.appVer, description: module.description, lore: module.lorebook, assets: module.assets };
      }
      const { importCharacterProcess } = await import('/src/ts/characterCards.ts');
      const result = await importCharacterProcess({ name: `fixture.${format}`, data: new Uint8Array(bytes), returnCharacter: true });
      const character = typeof result === 'object' && result ? result : db.getDatabase().characters.at(-1);
      return { version: db.appVer, description: character.desc, lore: character.globalLore };
    }, { bytes: [...artifacts[format]], format });
    results.clients.RisuAI.version = imported.version;
    assert.equal(imported.description, '你好 {{user}}');
    assert.ok(imported.lore.some(e => e.content === '森林故事' && e.key.includes('forest') && e.key.includes('森林')), JSON.stringify(imported.lore));
    if (format === 'risum') assert.ok(imported.assets[0][1]);
    results.checks.push({ client: 'RisuAI', format, import: 'passed', approvedText: 'passed', originalAndAlias: 'passed', ...(format === 'risum' ? { assetExtraction: 'passed' } : {}) });
  }
  const risuTrigger = await risuPage.evaluate(async () => {
    const db = await import('/src/ts/storage/database.svelte.ts');
    const stores = await import('/src/ts/stores.svelte.ts');
    const { loadLoreBookV3Prompt } = await import('/src/ts/process/lorebook.svelte.ts');
    stores.selectedCharID.set(0); const char = db.getDatabase().characters[0];
    char.chatPage = 0; char.loreSettings = { scanDepth: 3, tokenBudget: 2048, recursiveScanning: false, fullWordMatching: false };
    const output = {};
    for (const key of ['forest','森林','unrelated']) {
      char.chats[0].message = [{ role: 'user', data: key }];
      output[key] = (await loadLoreBookV3Prompt()).actives.map(e => e.prompt);
    }
    return output;
  });
  assert.ok(risuTrigger.forest.some(text => text.includes('森林故事'))); assert.ok(risuTrigger['森林'].some(text => text.includes('森林故事'))); assert.equal(risuTrigger.unrelated.length, 0);
  results.checks.push({ client: 'RisuAI', worldbookScanner: 'passed', positiveKeys: ['forest','森林'], negativeControl: 'passed' });
  await risuPage.screenshot({ path: path.join(output, 'risuai.png') });
  console.log(JSON.stringify(results, null, 2));
} catch (error) {
  results.error = String(error?.stack || error); console.error(results.error); process.exitCode = 1;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(results, null, 2));
  await browser?.close();
  for (const p of children.reverse()) {
    if (p.exitCode !== null) continue;
    if (p.connected) p.send('close'); else p.kill();
    await new Promise(resolve => { p.once('exit', resolve); setTimeout(() => { p.kill(); resolve(); }, 8000).unref(); });
  }
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
