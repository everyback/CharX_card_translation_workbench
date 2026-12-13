import test from 'node:test';
import assert from 'node:assert/strict';
import { presetRequestPreview } from '../server/domain/card/preset-request-preview.js';
test('request preview retains template order, optional gates and unresolved runtime macros', () => {
  const preview = presetRequestPreview({ promptTemplate: [
    { type: 'plain', role: 'system', text: 'Hello {{char}}' },
    { type: 'chat' },
    { type: 'plain', role: 'bot', text: '{{#when::{{getglobalvar::toggle_fixture}}}}Optional {{user}}{{/when}}' },
  ] });
  assert.deepEqual(preview.map(item => item.type), ['plain', 'chat', 'plain']);
  assert.deepEqual(preview[0].unresolved, ['{{char}}']);
  assert.equal(preview[2].toggleKey, 'toggle_fixture');
  assert.equal(preview[2].text, 'Optional {{user}}');
  assert.equal(preview[1].role, 'runtime');
});
