import { createHash } from 'node:crypto';

export interface ContextField { path_json: string; kind: string; source_text: string; protocol_delimiter?: string | null; start_pos?: number | null; end_pos?: number | null }
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Only source text and visible labels; never serialize arbitrary scripts or an entire card into a prompt. */
export function translationContext(card: unknown, module: unknown, field: ContextField) {
  const path = JSON.parse(field.path_json) as Array<string | number>;
  let node: unknown = path[0] === '$module' ? module : card;
  const labels: string[] = [];
  for (const part of path.slice(path[0] === '$module' ? 1 : 0, -1)) {
    const parent = record(node);
    for (const key of ['name', 'title', 'comment']) {
      if (typeof parent[key] === 'string' && parent[key] !== field.source_text) labels.push(String(parent[key]).slice(0, 180));
    }
    node = Array.isArray(node) && typeof part === 'number' ? node[part] : parent[part];
  }
  const owner = record(node);
  for (const key of ['name', 'title', 'comment']) {
    if (typeof owner[key] === 'string' && owner[key] !== field.source_text) labels.push(String(owner[key]).slice(0, 180));
  }
  // Full sibling visible prose participates in identity even though the prompt preview is bounded.
  const siblings = Object.entries(owner).filter(([key, value]) => key !== path.at(-1)
    && ['name', 'title', 'comment', 'content', 'description', 'personality', 'scenario'].includes(key) && typeof value === 'string');
  const identities = Object.entries(owner).filter(([key]) => ['id', 'uid', 'uuid', 'identifier'].includes(key));
  const wholeText = owner[String(path.at(-1))];
  const fragmentContext = typeof wholeText === 'string' && wholeText !== field.source_text ? wholeText : null;
  const identity = JSON.stringify([path.map(part => typeof part === 'number' ? '[]' : part), field.kind,
    field.protocol_delimiter ?? '', siblings.sort(([a], [b]) => a.localeCompare(b)), identities,
    fragmentContext, field.start_pos ?? null, field.end_pos ?? null]);
  return {
    path: path.join('.'), kind: field.kind, labels: [...new Set(labels)].slice(-4),
    nearby: siblings.filter(([key]) => !['name', 'title', 'comment'].includes(key)).slice(0, 2)
      .map(([key, value]) => ({ field: key, text: String(value).slice(0, 600) })),
    hash: createHash('sha256').update(identity).digest('hex'),
  };
}

export function textSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  if (Math.min(left.length, right.length) / Math.max(left.length, right.length, 1) < 0.5) return 0;
  const grams = (text: string) => {
    const chars = Array.from(text.normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu, ' ').slice(0, 12000));
    return new Set(chars.slice(0, -1).map((value, index) => value + chars[index + 1]));
  };
  const a = grams(left), b = grams(right);
  return 2 * [...a].filter(value => b.has(value)).length / Math.max(1, a.size + b.size);
}
