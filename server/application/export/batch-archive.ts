import { createReadStream } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Zip, ZipPassThrough } from 'fflate';

export class ArchiveWriteError extends Error {}

// Finish the ZIP before sending headers so size errors can still return HTTP 413.
// Only the current card and a small output window need to be resident.
export async function createBatchArchive(
  build: (add: (name: string, bytes: Uint8Array) => Promise<void>) => Promise<void>,
) {
  const path = join(tmpdir(), `ctw-export-${randomUUID()}.zip`);
  const file = await open(path, 'wx', 0o600);
  const cleanup = () => rm(path, { force: true });
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  async function flush() {
    for (const chunk of chunks) await file.writeFile(chunk);
    chunks.length = 0;
  }
  try {
    await build(async (name, bytes) => {
      try {
        const entry = new ZipPassThrough(name);
        zip.add(entry);
        const step = 256 * 1024;
        for (let start = 0; start < bytes.length; start += step) {
          entry.push(bytes.subarray(start, start + step), false);
          await flush();
        }
        entry.push(new Uint8Array(), true);
        await flush();
      } catch (cause) {
        throw new ArchiveWriteError('批量归档写入失败。', { cause });
      }
    });
    zip.end();
    await flush();
    await file.close();
    const stream = createReadStream(path);
    stream.once('close', () => void cleanup().catch(() => {}));
    return stream;
  } catch (error) {
    zip.terminate();
    await file.close().catch(() => {});
    await cleanup();
    throw error;
  }
}
