import { Worker } from 'node:worker_threads';
import { charxTasks } from './charx-tasks.js';
import { charxExpandedSize } from '../../domain/card/charx.js';

const workerThreshold = 8 * 1024 * 1024;
type Tasks = typeof charxTasks;
const waiting: Array<() => void> = [];
let available = 2;

async function inWorker<T>(kind: keyof Tasks, args: unknown[]) {
  if (available) available--;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    return await new Promise<T>((resolve, reject) => {
      const worker = new Worker(new URL(`./charx-worker.${extension}`, import.meta.url), {
        workerData: { kind, args },
      });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error(`CHARX 处理线程提前退出（${code}）。`)));
    });
  } finally {
    const next = waiting.shift();
    if (next) next();
    else available++;
  }
}

function asBuffer(bytes: Uint8Array) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export async function runCharx<K extends keyof Tasks>(
  kind: K,
  ...args: Parameters<Tasks[K]>
): Promise<ReturnType<Tasks[K]>> {
  const source = args[0];
  const heavy =
    kind === 'repair' ||
    kind === 'preview' ||
    source.length >= workerThreshold ||
    charxExpandedSize(source) >= workerThreshold;
  const execute = charxTasks[kind] as unknown as (...values: Parameters<Tasks[K]>) => ReturnType<Tasks[K]>;
  if (!heavy) return execute(...args);
  const value = await inWorker<ReturnType<Tasks[K]>>(kind, args);
  // Worker structured cloning turns Buffers into Uint8Arrays.
  if (value instanceof Uint8Array) return asBuffer(value) as ReturnType<Tasks[K]>;
  if (value && 'output' in value) value.output = asBuffer(value.output);
  if (value && 'bytes' in value && value.bytes instanceof Uint8Array) value.bytes = asBuffer(value.bytes);
  return value;
}

export const parseProjectCharx = (source: Uint8Array) => runCharx('parse', source);
export const writeProjectCharx = (...args: Parameters<Tasks['write']>) => runCharx('write', ...args);
