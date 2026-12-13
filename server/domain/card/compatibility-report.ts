import { createHash } from 'node:crypto';
import { parseCharx, visitCharxEntries, readCharxCarrier } from './charx.js';
import { parseCardPng } from './png.js';
import { parseRisuModule } from './risum.js';
import type { ExportPayload } from '../../application/export/export-service.js';

export const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => `${JSON.stringify(key)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
export function inspectExport(payload: ExportPayload, format: string) {
  const bytes = typeof payload.body === 'string' ? Buffer.from(payload.body) : payload.body;
  let card: Record<string, unknown> = {}, module: Record<string, unknown> | null = null, assets = 0;
  let contentHash = sha256(bytes);
  if (format === 'charx') {
    ({ card, module, assetCount: assets } = parseCharx(bytes));
    const files: [string,string][]=[];
    visitCharxEntries(bytes,()=>true,(name,value)=>files.push([name,sha256(value)]));
    contentHash = sha256(canonical({ carrier: sha256(readCharxCarrier(bytes)), files: files.sort(([a], [b]) => a.localeCompare(b)) }));
  } else if (format === 'png') card = parseCardPng(bytes).card;
  else if (format === 'risum') ({ module, assetCount: assets } = parseRisuModule(bytes));
  else if (format === 'json') card = JSON.parse(Buffer.from(bytes).toString('utf8'));
  else throw new Error('此报告面向角色卡或模块；预设请使用转换报告。');
  return { card, module, assets, contentHash, artifactHash: sha256(bytes), bytes: bytes.length };
}

export function coverageInventory(card: unknown, module: unknown, segments: Array<{ path_json: string; review_status: string; in_scope: number; included: number }>) {
  const scanned = new Map<string, typeof segments>();
  for (const segment of segments) scanned.set(segment.path_json, [...(scanned.get(segment.path_json) || []), segment]);
  const counts = { scanned: 0, protected: 0, unclassified: 0 };
  const unknownPaths: string[] = [];
  let originalKeywords = 0;
  const walk = (value: unknown, path: Array<string | number>) => {
    if (typeof value === 'string' && value.trim()) {
      if (scanned.has(JSON.stringify(path))) counts.scanned++;
      else if (path.some(part => typeof part === 'string' && /^(keys?|keywords|secondkey|secondary_?keys|id|uid|uuid|url|uri|namespace|assets?|filename|file|path|spec|spec_version)$/iu.test(part))) counts.protected++;
      else { counts.unclassified++; if (unknownPaths.length < 200) unknownPaths.push(path.join('.')); }
      if (path.some(part => typeof part === 'string' && /^(keys?|keywords|secondkey|secondary_?keys)$/iu.test(part))) originalKeywords++;
    } else if (Array.isArray(value)) value.forEach((child, i) => walk(child, [...path, i]));
    else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) walk(child, [...path, key]);
  };
  walk(card, []); if (module) walk(module, ['$module']);
  return { counts, unknownPaths, originalKeywords, segments: {
    total: segments.length, approved: segments.filter(s => s.review_status === 'approved' && s.in_scope && s.included).length,
    retained: segments.filter(s => s.review_status !== 'approved' || !s.in_scope || !s.included).length,
  } };
}

export function keywordPreservation(original: unknown, draft: unknown) {
  const missing: string[] = []; let additions = 0;
  const walk = (a: unknown, b: unknown, path: string[]) => {
    if (!a || typeof a !== 'object') return;
    for (const [key, value] of Object.entries(a)) {
      const next = b && typeof b === 'object' ? (b as Record<string, unknown>)[key] : undefined;
      if (/^(keys?|keywords|secondkey|secondary_?keys)$/iu.test(key) && (typeof value === 'string' || Array.isArray(value))) {
        // Risu lorebook keys are comma-separated strings; approved aliases append.
        if (typeof value === 'string' && typeof next === 'string') {
          if (next !== value && !next.startsWith(value + ',')) missing.push([...path, key].join('.'));
          else if (next !== value) additions += next.slice(value.length + 1).split(',').filter(s => s.trim()).length;
          continue;
        }
        const before = Array.isArray(value) ? value : [value], after = Array.isArray(next) ? next : [next];
        if (before.some(item => !after.includes(item))) missing.push([...path, key].join('.'));
        additions += after.filter(item => typeof item === 'string' && !before.includes(item)).length;
      } else walk(value, next, [...path, key]);
    }
  };
  walk(original, draft, []);
  return { missing, additions };
}
