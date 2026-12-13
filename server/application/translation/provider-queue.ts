import { AsyncLocalStorage } from 'node:async_hooks';

let activeCalls = 0;
type ProviderWaiter = {
  jobKey: string;
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  signal?: AbortSignal;
  started: boolean;
  cancel?: () => void;
};
const providerQueues = new Map<string, ProviderWaiter[]>();
const providerQueueOrder: string[] = [];
let providerDrainScheduled = false;
let providerConcurrencyLimit = 1;

export function providerBusy() {
  return activeCalls > 0 || providerQueues.size > 0;
}

export async function withProviderSlot<T>(concurrency: number, jobKey: string, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  providerConcurrencyLimit = Math.max(1, concurrency);
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('模型请求已取消。', 'AbortError'));
      return;
    }
    const waiter: ProviderWaiter = {
      jobKey,
      run: AsyncLocalStorage.bind(run) as () => Promise<unknown>,
      resolve: resolve as (value: unknown) => void,
      reject,
      signal,
      started: false,
    };
    const cancel = () => {
      if (waiter.started) return;
      const queued = providerQueues.get(jobKey);
      const index = queued?.indexOf(waiter);
      if (index == null || index < 0) return;
      queued?.splice(index, 1);
      waiter.cancel = undefined;
      reject(signal?.reason ?? new DOMException('模型请求已取消。', 'AbortError'));
      if (!queued?.length) providerQueues.delete(jobKey);
      scheduleProviderDrain();
    };
    waiter.cancel = cancel;
    signal?.addEventListener('abort', cancel, { once: true });
    const queue = providerQueues.get(jobKey) ?? [];
    queue.push(waiter);
    if (!providerQueues.has(jobKey)) {
      providerQueues.set(jobKey, queue);
      providerQueueOrder.push(jobKey);
    }
    scheduleProviderDrain();
  });
}

function scheduleProviderDrain(): void {
  if (providerDrainScheduled) return;
  providerDrainScheduled = true;
  setImmediate(() => {
    providerDrainScheduled = false;
    drainProviderQueue();
  });
}

function drainProviderQueue(): void {
  while (activeCalls < providerConcurrencyLimit && providerQueueOrder.length) {
    const jobKey = providerQueueOrder.shift()!;
    const queue = providerQueues.get(jobKey);
    const waiter = queue?.shift();
    if (queue?.length) providerQueueOrder.push(jobKey);
    else providerQueues.delete(jobKey);
    if (!waiter || waiter.started) continue;
    if (waiter.signal?.aborted) {
      waiter.reject(waiter.signal.reason ?? new DOMException('模型请求已取消。', 'AbortError'));
      continue;
    }
    waiter.started = true;
    if (waiter.cancel) waiter.signal?.removeEventListener('abort', waiter.cancel);
    waiter.cancel = undefined;

    activeCalls += 1;
    void waiter.run()
      .then(waiter.resolve, waiter.reject)
      .finally(() => {
        activeCalls -= 1;
        scheduleProviderDrain();
      });
  }
}
