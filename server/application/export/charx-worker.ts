import { parentPort, workerData } from 'node:worker_threads';
const { charxTasks }: typeof import('./charx-tasks.js') = import.meta.url.endsWith('.ts')
  ? await (await import('tsx/esm/api')).tsImport('./charx-tasks.ts', import.meta.url)
  : await import('./charx-tasks.js');
const { kind, args } = workerData;
const execute = charxTasks[kind as keyof typeof charxTasks] as (...args: unknown[]) => unknown;
const result = execute(...args);
const bytes = result instanceof Uint8Array ? result : (result as { output?: Uint8Array })?.output;
const transfers = bytes && bytes.byteLength === bytes.buffer.byteLength ? [bytes.buffer as ArrayBuffer] : [];
parentPort!.postMessage(result, transfers);
