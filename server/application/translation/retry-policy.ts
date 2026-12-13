import { ProviderConnectionError, ProviderHttpError } from './model-client.js';
import { RequestBudgetError } from './request-usage-service.js';

export function canRetryTranslation(error: unknown) {
  if (error instanceof RequestBudgetError) return false;
  if (error instanceof ProviderHttpError) return error.status === 429 || error.status >= 500;
  return true;
}

// Track exhausted batches per execution. A resumed job starts with a fresh signal.
const failures = new WeakMap<AbortSignal, number>();
export function providerRecovered(signal: AbortSignal) {
  failures.delete(signal);
}
export function providerStopReason(signal: AbortSignal, error: unknown) {
  if (error instanceof ProviderHttpError && [401,403].includes(error.status)) return 'failed';
  const unavailable = error instanceof ProviderConnectionError ||
    (error instanceof ProviderHttpError && (error.status === 429 || error.status >= 500)) ||
    (error instanceof Error && error.name === 'TimeoutError');
  if (!unavailable) {
    providerRecovered(signal);
    return;
  }
  const count = (failures.get(signal) ?? 0) + 1;
  failures.set(signal, count);
  if (count >= 3) return 'paused';
}
