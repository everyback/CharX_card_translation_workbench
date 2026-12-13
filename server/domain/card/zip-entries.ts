import { inflateRawSync } from 'node:zlib';
import { zipSync, type Zippable } from 'fflate';

interface Entry {
  local: Buffer;
  directory: Buffer;
  payload: Buffer;
  size: number;
  method: number;
}

// Fast path for single-disk ZIP32. Names and expansion limits have already been
// checked by the CHARX reader. Fall back to the general codec for other layouts.
export function indexZip(bytes: Uint8Array, names: Iterable<string>): Map<string, Entry> | null {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = zip.length - 22;
  if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50 || zip.readUInt32LE(end + 4) !== 0) return null;
  let position = zip.readUInt32LE(end + 16);
  const start = position;
  const entries = new Map<string, Entry>();
  for (const name of names) {
    if (position + 46 > end || zip.readUInt32LE(position) !== 0x02014b50) return null;
    const offset = zip.readUInt32LE(position + 42);
    const flags = zip.readUInt16LE(position + 8);
    const method = zip.readUInt16LE(position + 10);
    const length = zip.readUInt32LE(position + 20);
    const size = zip.readUInt32LE(position + 24);
    const nameLength = zip.readUInt16LE(position + 28);
    const next =
      position + 46 + nameLength + zip.readUInt16LE(position + 30) + zip.readUInt16LE(position + 32);
    if (
      next > end ||
      flags & 9 ||
      (method !== 0 && method !== 8) ||
      size === 0xffffffff ||
      offset + 30 > start ||
      zip.readUInt32LE(offset) !== 0x04034b50 ||
      zip.readUInt16LE(offset + 26) !== nameLength ||
      zip.readUInt16LE(offset + 8) !== method ||
      zip.readUInt16LE(offset + 6) !== flags ||
      zip.readUInt32LE(offset + 18) !== length ||
      zip.readUInt32LE(offset + 22) !== size ||
      (method === 0 && size !== length)
    )
      return null;
    const filename = zip.subarray(position + 46, position + 46 + nameLength);
    if (
      !filename.equals(zip.subarray(offset + 30, offset + 30 + nameLength)) ||
      filename.toString('utf8') !== name
    )
      return null;
    const data = offset + 30 + nameLength + zip.readUInt16LE(offset + 28);
    if (data + length > start) return null;
    entries.set(name, {
      local: zip.subarray(offset, data + length),
      directory: zip.subarray(position, next),
      payload: zip.subarray(data, data + length),
      size,
      method,
    });
    position = next;
  }
  if (position !== end || entries.size !== zip.readUInt16LE(end + 10)) return null;
  return entries;
}

export function entryBytes(entry: Entry) {
  if (!entry.method) return entry.payload;
  const value = inflateRawSync(entry.payload, { maxOutputLength: Math.max(1, entry.size) });
  if (value.length !== entry.size) throw new Error('CHARX 文件展开大小与目录不一致。');
  return value;
}

// Re-encode only changed entries. Copy untouched compressed records directly
// into the final buffer, then patch their relative offsets in the directory.
export function patchZip(
  prefix: Uint8Array,
  entries: Map<string, Entry>,
  updates: Record<string, Uint8Array>,
) {
  const changed: Zippable = Object.create(null);
  for (const [name, bytes] of Object.entries(updates)) {
    if (entries.has(name)) changed[name] = [bytes, { level: name === 'card.json' ? 6 : 0 }];
  }
  const replacements = indexZip(zipSync(changed), Object.keys(changed));
  if (!replacements) throw new Error('CHARX 更新条目无法编码。');
  for (const [name, entry] of replacements) entries.set(name, entry);
  let payloadSize = 0,
    directorySize = 0;
  for (const entry of entries.values()) {
    payloadSize += entry.local.length;
    directorySize += entry.directory.length;
  }
  const output = Buffer.allocUnsafe(prefix.length + payloadSize + directorySize + 22);
  output.set(prefix);
  let data = prefix.length,
    directory = data + payloadSize;
  for (const entry of entries.values()) {
    output.set(entry.local, data);
    output.set(entry.directory, directory);
    output.writeUInt32LE(data - prefix.length, directory + 42);
    data += entry.local.length;
    directory += entry.directory.length;
  }
  output.fill(0, directory);
  output.writeUInt32LE(0x06054b50, directory);
  output.writeUInt16LE(entries.size, directory + 8);
  output.writeUInt16LE(entries.size, directory + 10);
  output.writeUInt32LE(directorySize, directory + 12);
  output.writeUInt32LE(payloadSize, directory + 16);
  return output;
}
