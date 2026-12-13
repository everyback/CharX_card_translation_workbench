import { createHash } from 'node:crypto';
import { parseCharx, visitCharxEntries, writeCardCharx } from '../../domain/card/charx.js';
import {
  applyIdentifierRepair,
  identifierRepairDiagnostics,
  planIdentifierRepair,
} from '../../domain/card/identifier-repair.js';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function inspect(originalBytes: Uint8Array, translatedBytes: Uint8Array) {
  const original = parseCharx(originalBytes);
  const translated = parseCharx(translatedBytes);
  const plan = planIdentifierRepair(original.card, original.module, translated.card, translated.module);
  const originalHash = hash(originalBytes),
    translatedHash = hash(translatedBytes);
  return {
    translated,
    plan,
    originalHash,
    translatedHash,
    planId: hash(Buffer.from(`${originalHash}:${translatedHash}`)),
  };
}

export function previewIdentifierRepair(originalBytes: Uint8Array, translatedBytes: Uint8Array) {
  const { translated, plan, originalHash, translatedHash, planId } = inspect(originalBytes, translatedBytes);
  return {
    ...plan,
    planId,
    originalHash,
    translatedHash,
    diagnostics: identifierRepairDiagnostics(translated.module),
    assets: translated.assetCount,
    method: '同一规则输入及类型唯一匹配、完整 HTML 元素和属性布局对齐；仅使用原件中的属性值，需逐项审核。',
  };
}

export function exportIdentifierRepair(
  originalBytes: Uint8Array,
  translatedBytes: Uint8Array,
  approval: { planId: string; approvedIds: string[] },
) {
  const { translated, plan, planId } = inspect(originalBytes, translatedBytes);
  if (approval.planId !== planId) throw new Error('上传文件已变化，请重新生成并审核修复清单。');
  const repaired = applyIdentifierRepair(translated.card, translated.module, plan, approval.approvedIds);
  const output = writeCardCharx(translatedBytes, repaired.card, repaired.module);
  // Re-read the actual archive and verify every unrelated entry byte-for-byte.
  function signatures(source: Uint8Array) {
    const hashes = new Map<string, string>();
    visitCharxEntries(
      source,
      (name) => name !== 'card.json',
      (name, bytes) => {
        const start =
          name === 'module.risum'
            ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(2, true) + 6
            : 0;
        hashes.set(name, hash(bytes.subarray(start)));
      },
    );
    return hashes;
  }
  const before = signatures(translatedBytes);
  const after = signatures(output);
  if (before.size !== after.size) throw new Error('修复导出的归档文件清单发生变化。');
  for (const [name, digest] of before) {
    if (digest !== after.get(name)) throw new Error('修复导出的资源发生变化。');
  }
  const roundTrip = parseCharx(output);
  if (
    JSON.stringify(roundTrip.card) !== JSON.stringify(repaired.card) ||
    JSON.stringify(roundTrip.module) !== JSON.stringify(repaired.module)
  )
    throw new Error('CHARX 回读内容与已审核修复不一致。');
  return {
    output,
    repairedCount: approval.approvedIds.length,
    diagnostics: identifierRepairDiagnostics(roundTrip.module),
    outputHash: hash(output),
  };
}
