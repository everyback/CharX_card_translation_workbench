import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import { inspectExport, keywordPreservation } from '../server/domain/card/compatibility-report.js';
import { createRisuModule } from '../server/domain/card/risum.js';
import { writeCardPng } from '../server/domain/card/png.js';
import { scanRisuModule, applyApprovedSegments } from '../server/domain/card/card.js';

const card = { name: 'Fixture', description: 'Hello {{user}}', character_book: { entries: [{ keys: ['forest', '森林'], content: '森林故事' }] } };
const inspect = (body: Buffer, format: string) => inspectExport({ body, filename: `fixture.${format}`, contentType: 'application/octet-stream' }, format);
test('compatibility inspection covers PNG metadata, RISUM assets and JPEG+CHARX containers', () => {
  const pixel = readFileSync(new URL('../node_modules/png-chunks-extract/test.png', import.meta.url));
  assert.deepEqual(inspect(writeCardPng(pixel, card, ['chara']), 'png').card, card);
  const module = { name: 'Module', lorebook: [{ key: 'forest,森林', content: '森林故事' }] };
  const risum = inspect(createRisuModule(module, [pixel]), 'risum');
  assert.deepEqual(risum.module, module); assert.equal(risum.assets, 1);
  const archive = Buffer.from(zipSync({ 'card.json': strToU8(JSON.stringify(card)), 'asset.png': pixel }));
  const hybrid = Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xd9]), archive]);
  assert.deepEqual(inspect(hybrid, 'charx').card, card);
  assert.notEqual(inspect(archive, 'charx').contentHash, inspect(hybrid, 'charx').contentHash, 'the visible JPEG carrier participates in client evidence');
  assert.equal(keywordPreservation({ keys: ['forest'] }, { keys: ['forest', '森林'] }).additions, 1);
  assert.deepEqual(keywordPreservation({ keys: ['forest'] }, { keys: ['森林'] }).missing, ['keys']);
  assert.deepEqual(keywordPreservation({ key: 'forest,river' }, { key: 'forest,river,森林' }), { missing: [], additions: 1 });
});

test('RISUM aliases append to comma-separated primary and secondary triggers only after approval', () => {
  const module = { lorebook: [
    { key: 'forest, river', secondkey: 'school', content: 'Story' },
    { key: '/forest/i', useRegex: true }, { key: 'constant', alwaysActive: true }, { key: '{{getvar::flag}}' },
  ] };
  const aliases = scanRisuModule(module, 'all', [], 'en').filter(s => s.kind === 'lorebook-key-alias');
  assert.deepEqual(aliases.map(s => s.sourceText), ['forest','river','school']);
  const segments = aliases.map(s => ({ pathJson: JSON.stringify(s.path.slice(1)), kind: s.kind, sourceText: s.sourceText, start: s.start, end: s.end, finalText: ({ forest: '森林', river: '河流', school: '学校' } as Record<string, string>)[s.sourceText], reviewStatus: 'approved' }));
  const draft = applyApprovedSegments(module, segments) as typeof module;
  assert.equal(draft.lorebook[0].key, 'forest, river, 森林, 河流');
  assert.equal(draft.lorebook[0].secondkey, 'school, 学校');
  assert.deepEqual(applyApprovedSegments(module, segments.map(s => ({ ...s, reviewStatus: 'pending' }))), module);
  assert.deepEqual(applyApprovedSegments(draft, segments), draft, 'aliases are idempotent');
});
