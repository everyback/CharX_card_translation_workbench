import type { SegmentKind } from './card.js';

export function decodeRuntimeLiteral(value: string): string {
  let output = '';
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== '\\' || index + 1 >= value.length) {
      output += value[index];
      continue;
    }
    const escaped = value[++index];
    const simple: Record<string, string> = {
      n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0',
      '\\': '\\', '"': '"', "'": "'",
    };
    if (Object.hasOwn(simple, escaped)) {
      output += simple[escaped];
      continue;
    }
    if ((escaped === 'u' || escaped === 'x')) {
      const length = escaped === 'u' ? 4 : 2;
      const digits = value.slice(index + 1, index + 1 + length);
      if (new RegExp(`^[0-9a-fA-F]{${length}}$`).test(digits)) {
        output += String.fromCharCode(Number.parseInt(digits, 16));
        index += length;
        continue;
      }
    }
    if (escaped !== '\n' && escaped !== '\r') output += escaped;
  }
  return output;
}

export function isEncodedLiteralSegment(kind: SegmentKind | undefined): boolean {
  return kind === 'runtime-message'
    || kind === 'lua-string'
    || kind === 'lua-formatted'
    || kind === 'lua-language'
    || kind === 'lua-button'
    || kind === 'lua-attribute'
    || kind === 'lua-text-node';
}

export function requiresQuotedLiteralContext(kind: SegmentKind | undefined): boolean {
  return kind === 'runtime-message'
    || kind === 'lua-string'
    || kind === 'lua-formatted'
    || kind === 'lua-language';
}

export function enclosingQuote(source: string, start: number): string {
  const lineStart = source.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  let quote = '';
  let escaped = false;
  for (let index = lineStart; index < start; index += 1) {
    const char = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    }
  }
  return quote;
}

export function encodeRuntimeLiteral(value: string, quote: string): string {
  if (quote !== '"' && quote !== "'") return value;
  let output = value
    .replaceAll('\\', '\\\\')
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')
    .replaceAll('\t', '\\t')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
  if (quote === '"' || quote === "'") output = output.replaceAll(quote, `\\${quote}`);
  return output;
}

export function encodeLuaLongString(value: string, preferredEquals = ''): string {
  let equals = preferredEquals;
  // A value ending with the delimiter prefix would close the long string one
  // character early after concatenation, e.g. JSON `}]` + `]]` => `}]]]`.
  while (value.includes(`]${equals}]`) || value.endsWith(`]${equals}`)) equals += '=';
  return `[${equals}[${value}]${equals}]`;
}

// Scan even syntactically broken Lua: stale translated ranges must never land
// inside identifiers. Embedded HTML may live in long strings, not just quotes.
export function luaLiteralRanges(source: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let index = 0;
  while (index < source.length) {
    const comment = source.startsWith('--', index);
    const open = index + (comment ? 2 : 0);
    const long = source.slice(open, open + 100).match(/^\[(=*)\[/u);
    if (long) {
      const close = `]${long[1]}]`;
      const closeAt = source.indexOf(close, open + long[0].length);
      const end = closeAt < 0 ? source.length : closeAt + close.length;
      if (!comment) ranges.push({ start: open, end });
      index = end;
    } else if (comment) {
      const end = source.indexOf('\n', index);
      index = end < 0 ? source.length : end + 1;
    } else if (source[index] === '"' || source[index] === "'") {
      const quote = source[index++];
      const start = index;
      while (index < source.length && source[index] !== quote) {
        index += source[index] === '\\' ? 2 : 1;
      }
      ranges.push({ start, end: Math.min(index, source.length) });
      index++;
    } else index++;
  }
  return ranges;
}
