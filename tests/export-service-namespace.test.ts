import { buildReviewedDraft, loadReviewedDraft } from '../server/application/export/reviewed-draft.js';
import { countRegexMatchesInStrings } from '../server/domain/card/card.js';
import { buildLuaManagementReport } from '../server/domain/lua/lua-management.js';
import { unzipSync, strFromU8 } from 'fflate';
import { buildPresetProjectView } from '../server/domain/card/st-preset-edit.js';
import { createReviewService } from '../server/application/review/review-service.js';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AsyncDatabase } from '../server/async-db.js';
import { createExportService, ProjectWorkflowError } from '../server/application/export/export-service.js';
import { createNamespaceReviewService } from '../server/application/export/namespace-review-service.js';

async function createNamespaceDatabase(): Promise<{ database: AsyncDatabase; directory: string }> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ctw-export-namespace-'));
  const database = new AsyncDatabase(path.join(directory, 'test.sqlite'));
  await database.exec(`
    CREATE TABLE projects (
      source_language TEXT NOT NULL DEFAULT 'auto',
      id TEXT PRIMARY KEY,
      name TEXT,
      original_json TEXT NOT NULL,
      draft_json TEXT NOT NULL,
      original_module_json TEXT,
      draft_module_json TEXT,
      module_review_state TEXT,
      preset_review_state TEXT,
      target_language TEXT,
      source_format TEXT NOT NULL,
      source_filename TEXT,
      regex_validation_overrides TEXT,
      source_blob BLOB,
      preset_block_index INTEGER,
      source_storage_path TEXT,
      source_storage_bytes INTEGER,
      source_metadata_keys TEXT,
      draft_source_blob BLOB,
      draft_storage_path TEXT,
      draft_storage_bytes INTEGER,
      draft_storage_sha256 TEXT,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE segments (
      edit_revision INTEGER NOT NULL DEFAULT 0,
      in_scope INTEGER NOT NULL DEFAULT 1,
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      path_json TEXT NOT NULL,
      path_label TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'core',
      kind TEXT NOT NULL,
      protocol_delimiter TEXT,
      source_text TEXT NOT NULL,
      start_pos INTEGER,
      end_pos INTEGER,
      translated_text TEXT,
      final_text TEXT,
      risk_level TEXT NOT NULL DEFAULT 'low',
      review_status TEXT NOT NULL,
      included INTEGER NOT NULL DEFAULT 1,
      qa_flags TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT '2026-09-03T00:00:00.000Z'
    );
    CREATE TABLE jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      status TEXT NOT NULL
    );
    CREATE TABLE resource_image_candidates (
      project_id TEXT NOT NULL,
      resource_path TEXT NOT NULL,
      image_blob BLOB,
      storage_path TEXT,
      status TEXT NOT NULL
    );
  `);
  return { database, directory };
}

test('card-only manual and backfilled approvals cannot bypass runtime integrity', async () => {
  const { database, directory } = await createNamespaceDatabase();
  const html = '<button class="pick" data-action="start" risu-btn="OpenPanel">Hello {{getvar::mode}}</button>';
  const original = { data: { first_mes: html } };
  try {
    await database.prepare(`INSERT INTO projects(id,original_json,draft_json,source_format,status,updated_at)
      VALUES (?,?,?,?,?,?)`).run('card-controls', JSON.stringify(original), JSON.stringify(original), 'json', 'ready', 'now');
    await database.prepare(`INSERT INTO segments(id,project_id,path_json,path_label,kind,source_text,translated_text,review_status)
      VALUES (?,?,?,?,?,?,?,?)`).run('legacy-approved', 'card-controls', '["data","first_mes"]', 'data.first_mes', 'field', html,
        html.replace('getvar::mode', 'getvar::模式'), 'approved');
    const service = createExportService({ database, clock: () => 'now', targetLanguage: () => 'zh-CN', review: {
      projectLanguageBehaviorIssue: async () => null, approvedSegmentProtectionIssue: async () => null,
      resolveMirroredModuleLorebookFailures: async () => {},
    } });
    for (const mutation of [html.replace('getvar::mode', 'getvar::模式'), html.replace('OpenPanel', '打开面板'), html.replace('data-action="start"', 'data-action="开始"')]) {
      await database.prepare('UPDATE segments SET translated_text=? WHERE id=?').run(mutation, 'legacy-approved');
      await assert.rejects(service.applyProject('card-controls'), (error: unknown) => error instanceof ProjectWorkflowError && error.statusCode === 409);
      await assert.rejects(service.exportProject('card-controls'), (error: unknown) => error instanceof ProjectWorkflowError && error.statusCode === 409);
      const stored = await database.prepare<{ draft: string }>('SELECT draft_json AS draft FROM projects WHERE id=?').get('card-controls');
      assert.equal(stored?.draft, JSON.stringify(original));
    }
    await database.prepare('UPDATE segments SET translated_text=? WHERE id=?').run(html.replace('Hello', '你好'), 'legacy-approved');
    await service.applyProject('card-controls');
    await service.exportProject('card-controls');
  } finally { await database.close(); await rm(directory, { recursive: true, force: true }); }
});

test('export blocks changed Risu action attributes without rewriting the stored draft', async () => {
  const { database, directory } = await createNamespaceDatabase();
  const originalModule = {
    regex: [{ type: 'editdisplay', in: 'PANEL', out: '<button risu-trigger="View42_Open">Open</button>' }],
    trigger: [{ effect: [{ code: 'function View42_Open(id) return id end' }] }],
  };
  const draftModule = structuredClone(originalModule);
  draftModule.regex[0].out = '<button risu-trigger="View42_打开">打开</button>';
  const storedDraft = JSON.stringify(draftModule);
  try {
    await database.prepare(`
      INSERT INTO projects(id, original_json, draft_json, original_module_json, draft_module_json,
        source_format, status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('action-guard', '{}', '{}', JSON.stringify(originalModule), storedDraft,
      'risum', 'ready', '2026-09-03T00:00:00.000Z');
    const service = createExportService({
      database,
      clock: () => '2026-09-03T00:00:00.000Z',
      targetLanguage: () => 'zh-CN',
      review: {
        projectLanguageBehaviorIssue: async () => null,
        approvedSegmentProtectionIssue: async () => null,
        resolveMirroredModuleLorebookFailures: async () => {},
      },
    });
    await assert.rejects(service.exportProject('action-guard'), (error: unknown) =>
      error instanceof ProjectWorkflowError
      && error.statusCode === 409
      && error.payload.pathLabel === '模块.regex.0.out');
    const row = await database.prepare<{ draft: string }>(
      'SELECT draft_module_json AS draft FROM projects WHERE id = ?',
    ).get('action-guard');
    assert.equal(row?.draft, storedDraft);
  } finally {
    await database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('application blocks an unreviewed Mahou Shoujo namespace stored without the module path prefix', async () => {
  const { database, directory } = await createNamespaceDatabase();
  const module = {
    namespace: 'mahou_shoujo_ni_akogarete',
    trigger: [{ effect: [{ code: 'return {{module_assetlist::mahou_shoujo_ni_akogarete}}' }] }],
  };
  try {
    await database.prepare(`
      INSERT INTO projects(
        id, original_json, draft_json, original_module_json, draft_module_json,
        source_format, status, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'mahou-shoujo', '{}', '{}', JSON.stringify(module), JSON.stringify(module),
      'risum', 'ready', '2026-09-03T00:00:00.000Z',
    );
    await database.prepare(`
      INSERT INTO segments(
        id, project_id, path_json, path_label, kind, source_text,
        start_pos, end_pos, translated_text, final_text, review_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'module-namespace', 'mahou-shoujo', JSON.stringify(['namespace']), '$module.namespace', 'field', module.namespace,
      null, null, '憧憬魔法少女', '憧憬魔法少女', 'pending',
    );

    const service = createExportService({
      database,
      clock: () => '2026-09-03T00:00:00.000Z',
      targetLanguage: () => 'zh-CN',
      review: {
        projectLanguageBehaviorIssue: async () => null,
        approvedSegmentProtectionIssue: async () => null,
        resolveMirroredModuleLorebookFailures: async () => {},
      },
    });

    await assert.rejects(
      service.applyProject('mahou-shoujo'),
      (error: unknown) => error instanceof ProjectWorkflowError
        && error.payload.code === 'RISU_NAMESPACE_UNREVIEWED'
        && error.payload.pathLabel === '$module.namespace',
    );
    await assert.rejects(
      service.exportProject('mahou-shoujo'),
      (error: unknown) => error instanceof ProjectWorkflowError
        && error.payload.code === 'RISU_NAMESPACE_UNREVIEWED'
        && error.payload.pathLabel === '$module.namespace',
    );
    const row = await database.prepare<{ draftModule: string }>(
      'SELECT draft_module_json AS draftModule FROM projects WHERE id = ?',
    ).get('mahou-shoujo');
    assert.equal(row?.draftModule, JSON.stringify(module));

    await database.prepare('UPDATE segments SET review_status = ? WHERE id = ?')
      .run('approved', 'module-namespace');
    await service.applyProject('mahou-shoujo');
    const applied = await database.prepare<{ draftModule: string }>(
      'SELECT draft_module_json AS draftModule FROM projects WHERE id = ?',
    ).get('mahou-shoujo');
    const appliedModule = JSON.parse(applied?.draftModule || '{}') as typeof module;
    assert.equal(appliedModule.namespace, '憧憬魔法少女');
    assert.match(appliedModule.trigger[0].effect[0].code, /module_assetlist::憧憬魔法少女/u);

    const exportPayload = await service.exportProject('mahou-shoujo');
    assert.equal(exportPayload.contentType, 'application/json; charset=utf-8');
  } finally {
    await database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('manual namespace confirmation preserves an internal key or applies a confirmed rename', async () => {
  const { database, directory } = await createNamespaceDatabase();
  const module = {
    namespace: 'mahou_shoujo_ni_akogarete',
    trigger: [{ effect: [{ code: 'return {{module_assetlist::mahou_shoujo_ni_akogarete}}' }] }],
  };
  try {
    await database.prepare(`
      INSERT INTO projects(
        id, original_json, draft_json, original_module_json, draft_module_json,
        source_format, status, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'mahou-shoujo', '{}', '{}', JSON.stringify(module), JSON.stringify(module),
      'risum', 'ready', '2026-09-03T00:00:00.000Z',
    );
    const confirmations = createNamespaceReviewService({
      database,
      createId: () => 'namespace-decision',
      clock: () => '2026-09-03T00:00:00.000Z',
    });

    await confirmations.ensureReviewItem('mahou-shoujo');
    await confirmations.ensureReviewItem('mahou-shoujo');
    const pending = await database.prepare('SELECT review_status AS status, final_text AS finalText, included FROM segments WHERE project_id = ?').all('mahou-shoujo');
    assert.deepEqual(pending, [{ status: 'pending', finalText: module.namespace, included: 0 }]);
    await confirmations.confirm('mahou-shoujo', module.namespace);
    const preserved = await database.prepare<{
      pathJson: string; reviewStatus: string; finalText: string | null; translatedText: string | null;
    }>(`
      SELECT path_json AS pathJson, review_status AS reviewStatus, final_text AS finalText,
        translated_text AS translatedText
      FROM segments WHERE id = ?
    `).get('namespace-decision');
    assert.deepEqual(JSON.parse(preserved?.pathJson ?? '[]'), ['$module', 'namespace']);
    assert.equal(preserved?.reviewStatus, 'approved');
    assert.equal(preserved?.finalText, module.namespace);
    assert.equal(preserved?.translatedText, module.namespace);

    const service = createExportService({
      database,
      clock: () => '2026-09-03T00:00:00.000Z',
      targetLanguage: () => 'zh-CN',
      review: {
        projectLanguageBehaviorIssue: async () => null,
        approvedSegmentProtectionIssue: async () => null,
        resolveMirroredModuleLorebookFailures: async () => {},
      },
    });
    const exportPayload = await service.exportProject('mahou-shoujo');
    assert.equal(exportPayload.contentType, 'application/json; charset=utf-8');

    await confirmations.confirm('mahou-shoujo', '憧憬魔法少女');
    const renamed = await database.prepare<{
      reviewStatus: string; finalText: string | null; translatedText: string | null;
    }>('SELECT review_status AS reviewStatus, final_text AS finalText, translated_text AS translatedText FROM segments WHERE id = ?')
      .get('namespace-decision');
    assert.equal(renamed?.reviewStatus, 'approved');
    assert.equal(renamed?.finalText, '憧憬魔法少女');
    assert.equal(renamed?.translatedText, '憧憬魔法少女');

    const renamedProject = await database.prepare<{ draftModule: string }>(`
      SELECT draft_module_json AS draftModule FROM projects WHERE id = ?
    `).get('mahou-shoujo');
    const renamedModule = JSON.parse(renamedProject?.draftModule ?? '{}') as typeof module;
    assert.equal(renamedModule.namespace, '憧憬魔法少女');
    assert.match(renamedModule.trigger[0].effect[0].code, /module_assetlist::憧憬魔法少女/u);
  } finally {
    await database.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test('approved manual foreign-language examples survive save and export while structure remains protected', async () => {
  const { database, directory } = await createNamespaceDatabase();
  try {
    await database.exec(`UPDATE projects SET target_language = 'zh-CN';
      ALTER TABLE projects ADD COLUMN language_behavior_mode TEXT DEFAULT 'preserve';`);
    const source = 'For a self-pointing 나 use its_me; ㅋㅋ이가 maps to female_tyrant_troubled.';
    const finalText = '指向自己的 나 使用 its_me；ㅋㅋ이가 对应 female_tyrant_troubled。';
    const original = JSON.stringify({ name: 'Test', description: source });
    await database.prepare(`INSERT INTO projects(id, original_json, draft_json, source_format, status, updated_at)
      VALUES ('manual-review', ?, ?, 'json', 'review', 'before')`).run(original, original);
    await database.prepare(`INSERT INTO segments(id, project_id, path_json, path_label, kind, source_text, final_text, review_status)
      VALUES ('manual', 'manual-review', '["description"]', 'description', 'field', ?, ?, 'pending')`).run(source, finalText);
    const review = createReviewService({ database, clock: () => 'now',
      publicSettings: () => ({ sourceLanguage: 'auto', fallbackLanguage: 'ko', targetLanguage: 'zh-CN' }),
      controlReferencesForProject: async () => [],
      cancelActiveJobItemsForManualReview: async () => {}, resolveFailedJobItems: async () => {},
    });
    // Automatic bulk approval still screens suspicious translations.
    assert.deepEqual(await review.approveValidatedSegments('manual-review', true), { approved: 0, skipped: 1 });
    const service = createExportService({ database, clock: () => 'now', targetLanguage: () => 'zh-CN', review });
    await service.applyProject('manual-review');
    let saved = await database.prepare('SELECT draft_json AS draft FROM projects WHERE id = ?').get('manual-review') as { draft: string };
    assert.equal(JSON.parse(saved.draft).description, source);
    // The single-item approval route stores this state after its structure checks.
    await database.prepare("UPDATE segments SET review_status = 'approved' WHERE id = 'manual'").run();
    await service.applyProject('manual-review');
    saved = await database.prepare('SELECT draft_json AS draft FROM projects WHERE id = ?').get('manual-review') as { draft: string };
    assert.equal(JSON.parse(saved.draft).description, finalText);
    const exported = await service.exportProject('manual-review');
    assert.equal(JSON.parse(String(exported.body)).description, finalText);
    // Broken protocol structure must still block both entry points.
    await database.prepare("UPDATE segments SET kind = 'protocol-field', protocol_delimiter = '|' , source_text = 'value', final_text = 'a|b' WHERE id = 'manual'").run();
    await assert.rejects(service.applyProject('manual-review'), ProjectWorkflowError);
    await assert.rejects(service.exportProject('manual-review'), ProjectWorkflowError);
    saved = await database.prepare('SELECT draft_json AS draft FROM projects WHERE id = ?').get('manual-review') as { draft: string };
    assert.equal(JSON.parse(saved.draft).description, finalText);
  } finally {
    await database.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test('save and export preserve stage-two aliases without generating additional names', async () => {
  const { database, directory } = await createNamespaceDatabase();
  try {
    const code = 'local roster = [==[[{"id":"cirno","aliases":["Cirno","琪露诺"],"sfw":["cirno_angry"]}]]==]\nlocal function thv2_detect_response_owners(text) return text end';
    const module = { trigger: [{ effect: [{ code }] }] };
    const card = { name: 'Test', character_book: { entries: [{ content: '<TouhouAssetIndexV2>\n- `cirno` = 冰之妖精 [SFW:G1]\n</TouhouAssetIndexV2>' }] } };
    await database.prepare(`INSERT INTO projects(id, original_json, draft_json, original_module_json, draft_module_json, source_format, status, updated_at)
      VALUES ('aliases', ?, ?, ?, ?, 'risum', 'review', 'before')`).run(JSON.stringify(card), JSON.stringify(card), JSON.stringify(module), JSON.stringify(module));
    const service = createExportService({ database, clock: () => 'now', targetLanguage: () => 'zh-CN', review: {
      projectLanguageBehaviorIssue: async () => null, approvedSegmentProtectionIssue: async () => null, resolveMirroredModuleLorebookFailures: async () => {},
    } });
    assert.equal((await service.applyProject('aliases')).runtimeAliasAdditions, 0);
    assert.equal((await service.applyProject('aliases')).runtimeAliasAdditions, 0);
    await service.exportProject('aliases');
    const saved = await database.prepare('SELECT draft_module_json AS module FROM projects WHERE id = ?').get('aliases') as { module: string };
    assert.deepEqual(JSON.parse(saved.module), module);
  } finally {
    await database.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test('preset export blocks unsupported injection while archive remains available and matches the UI report', async () => {
  const { database, directory } = await createNamespaceDatabase();
  try {
    const source = { name: 'Preset', prompts: [{ identifier: 'main', content: '正文', role: 'system', injection_position: 4 }] };
    await database.prepare(`INSERT INTO projects(id, name, original_json, draft_json, source_format, status, updated_at)
      VALUES ('preset', 'Preset', ?, ?, 'st-preset', 'review', 'before')`).run(JSON.stringify(source), JSON.stringify(source));
    const service = createExportService({ database, clock: () => 'now', targetLanguage: () => 'zh-CN', review: {
      projectLanguageBehaviorIssue: async () => null, approvedSegmentProtectionIssue: async () => null, resolveMirroredModuleLorebookFailures: async () => {},
    } });
    await assert.rejects(service.exportProject('preset'), (error: unknown) => error instanceof ProjectWorkflowError
      && error.statusCode === 409 && error.payload.code === 'PRESET_CONVERSION_UNSUPPORTED');
    const archive = await service.exportProject('preset', { presetBundle: true });
    assert.equal(archive.contentType, 'application/zip');
    const files = unzipSync(archive.body as Uint8Array);
    assert.equal(files['converted.risup'], undefined);
    assert.deepEqual(JSON.parse(strFromU8(files['original.st.json'])), source);
    assert.deepEqual(JSON.parse(strFromU8(files['conversion.report.json'])), buildPresetProjectView(source, source, null, 'Preset').report);
    const fixed = { ...source, prompts: [{ identifier: 'main', content: '可以运行的正文', role: 'system' }] };
    await database.prepare("UPDATE projects SET draft_json = ? WHERE id = 'preset'").run(JSON.stringify(fixed));
    const exported = await service.exportProject('preset');
    assert.equal(exported.contentType, 'application/octet-stream');
    const state = await database.prepare("SELECT original_json AS original, draft_json AS draft FROM projects WHERE id = 'preset'").get() as { original: string; draft: string };
    assert.deepEqual(JSON.parse(state.original), source);
    assert.deepEqual(JSON.parse(state.draft), fixed);
  } finally {
    await database.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test('regex diagnostics and exact waiver use the reviewed candidate after a failed apply', async () => {
  const { database, directory } = await createNamespaceDatabase();
  const pattern = 'name:[a-z]+';
  const originalCard = { data: { first_mes: Array(6).fill('name:alice').join(' ') } };
  const translated = 'name:alice name:bob 姓名:甲 姓名:乙 姓名:丙 姓名:丁';
  const module = { regex: [{ in: pattern, out: '$0' }] };
  const service = createExportService({
    database, clock: () => '2026-09-20T00:00:00.000Z', targetLanguage: () => 'zh-CN',
    review: {
      projectLanguageBehaviorIssue: async () => null,
      approvedSegmentProtectionIssue: async () => null,
      resolveMirroredModuleLorebookFailures: async () => {},
    },
  });
  try {
    await database.prepare(`INSERT INTO projects (id, original_json, draft_json, original_module_json,
      draft_module_json, source_format, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('regex-stale', JSON.stringify(originalCard), JSON.stringify(originalCard), JSON.stringify(module),
        JSON.stringify(module), 'json', 'ready', 'now');
    await database.prepare(`INSERT INTO segments (id, project_id, path_json, path_label, kind,
      source_text, translated_text, review_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('text', 'regex-stale', '["data","first_mes"]', 'data.first_mes', 'field',
        originalCard.data.first_mes, translated, 'approved');
    const candidate = await loadReviewedDraft(database, 'regex-stale');
    assert.equal(countRegexMatchesInStrings(candidate.draftCard, pattern), 2);
    const report = buildLuaManagementReport({ originalCard, originalModule: module, ...candidate });
    assert.equal(report.regexRules[0].originalMatches, 6);
    assert.equal(report.regexRules[0].draftMatches, 2);
    await assert.rejects(service.applyProject('regex-stale'), (error: unknown) => {
      assert.ok(error instanceof ProjectWorkflowError);
      assert.equal(error.payload.code, 'REGEX_MATCH_COUNT_CHANGED');
      assert.equal(error.payload.originalMatches, 6);
      assert.equal(error.payload.draftMatches, 2);
      return true;
    });
    const stored = await database.prepare('SELECT draft_json AS draft FROM projects WHERE id = ?')
      .get('regex-stale') as { draft: string };
    assert.deepEqual(JSON.parse(stored.draft), originalCard);
    const override = { '模块.regex.0.in': {
      pattern, originalMatchCount: 6, draftMatchCount: countRegexMatchesInStrings(candidate.draftCard, pattern), confirmedAt: 'now',
    } };
    await database.prepare('UPDATE projects SET regex_validation_overrides = ? WHERE id = ?')
      .run(JSON.stringify(override), 'regex-stale');
    assert.equal((await service.applyProject('regex-stale')).ok, true);
    // A later review revision must invalidate the exact acknowledgement.
    await database.prepare('UPDATE segments SET translated_text = ? WHERE id = ?').run('name:alice 姓名:乙', 'text');
    await assert.rejects(service.applyProject('regex-stale'), (error: unknown) => {
      assert.ok(error instanceof ProjectWorkflowError);
      assert.equal(error.payload.code, 'REGEX_MATCH_COUNT_CHANGED');
      return true;
    });
  } finally {
    await database.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test('reviewed regex candidate ignores pending translations and protected stored paths', () => {
  const original = { data: { first_mes: 'name:alice', viewScreen: 'none' } };
  const candidate = buildReviewedDraft(original, null, null, [
    { pathJson: '["data","first_mes"]', kind: 'field', sourceText: 'name:alice',
      translatedText: '姓名:甲', finalText: null, reviewStatus: 'pending', start: null, end: null },
    { pathJson: '["data","viewScreen"]', kind: 'field', sourceText: 'none',
      translatedText: '无', finalText: null, reviewStatus: 'approved', start: null, end: null },
  ], 'json');
  assert.deepEqual(candidate.draftCard, original);
  assert.equal(candidate.ignoredProtectedPaths.length, 1);
});
