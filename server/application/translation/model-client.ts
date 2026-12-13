import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  providerUsage,
  RequestBudgetError,
  type createRequestUsageService,
} from './request-usage-service.js';
import { readModelContent } from '../../domain/provider/model-response.js';

export const modelTaskContext = new AsyncLocalStorage<string>();
export const maxModelAttempts = 3;
export class ProviderConnectionError extends Error {}

export class ProviderHttpError extends Error {
  constructor(
    readonly status: number,
    readonly contextLimit = status === 413,
  ) {
    super(
      `模型接口 ${status}：${contextLimit ? 'context length exceeded' : status === 429 ? '请求限流' : status === 401 || status === 403 ? '请检查模型授权配置' : '请求未成功，请检查接口配置或稍后重试'}`,
    );
  }
}
// Inspect a bounded error body for classification only. Never retain or expose it.
async function isContextLimit(response: Response): Promise<boolean> {
  if (response.status === 413) {
    await response.body?.cancel();
    return true;
  }
  if (response.status !== 400) {
    await response.body?.cancel();
    return false;
  }
  const reader = response.body?.getReader();
  if (!reader) return false;
  const decoder = new TextDecoder();
  let body = '',
    size = 0;
  try {
    while (size < 16384) {
      const chunk = await reader.read();
      if (chunk.done) break;
      body += decoder.decode(chunk.value.subarray(0, 16384 - size), { stream: true });
      size += chunk.value.length;
    }
    return /context[_\s-]*(?:length|window)|maximum context|too many tokens|token[_\s-]*limit|prompt.*too long/iu.test(
      body,
    );
  } catch {
    return false;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export function retryAfterMilliseconds(value: string | null, now = Date.now()) {
  if (!value) return 1000;
  const seconds = Number(value);
  return Math.max(0, Number.isFinite(seconds) ? seconds * 1000 : (Date.parse(value) || now + 1000) - now);
}
export function createModelClient(
  usage: ReturnType<typeof createRequestUsageService>,
  fetcher: typeof fetch = fetch,
) {
  const requests = new WeakMap<Response, { id: string; start: number }>();
  const cooldown = new Map<string, number>();
  async function request(url: string, options: RequestInit, translationAttempt?: number): Promise<Response> {
    const payload = JSON.parse(String(options.body || '{}')) as Record<string, unknown>;
    const provider = new URL(url).origin;
    const jobId = modelTaskContext.getStore();
    for (let attempt = 0; ; attempt++) {
      while ((cooldown.get(provider) || 0) > Date.now()) {
        await sleep(Math.min(2147483647, (cooldown.get(provider) || 0) - Date.now()), undefined, {
          signal: options.signal || undefined,
        });
      }
      options.signal?.throwIfAborted();
      let id: string;
      try {
        id = await usage.begin(
          jobId,
          provider,
          String(payload.model || ''),
          attempt || (translationAttempt ?? 1) > 1 ? 'retry' : 'model',
        );
      } catch (error) {
        if (jobId && error instanceof RequestBudgetError) await usage.pause(jobId);
        throw error;
      }
      const start = Date.now();
      let response: Response;
      try {
        response = await fetcher(url, options);
      } catch (error) {
        await usage.finish(id, options.signal?.aborted ? 'cancelled' : 'failed', Date.now() - start, null);
        if (options.signal?.aborted) throw options.signal.reason;
        if (error instanceof Error && error.name === 'TimeoutError') throw error;
        throw new ProviderConnectionError('模型网络请求失败，请检查连接后重试。');
      }
      if (!response.ok) {
        const contextLimit = await isContextLimit(response);
        await usage.finish(
          id,
          response.status === 429 ? 'rate-limited' : 'failed',
          Date.now() - start,
          response.status,
        );
        if (response.status === 429 || response.status === 503) {
          cooldown.set(
            provider,
            Math.max(
              cooldown.get(provider) || 0,
              Date.now() + retryAfterMilliseconds(response.headers.get('retry-after')),
            ),
          );
          // Text batches also retry malformed or incomplete responses. Their caller owns the shared attempt limit.
          if (translationAttempt === undefined && attempt + 1 < maxModelAttempts) continue;
        }
        throw new ProviderHttpError(response.status, contextLimit);
      }
      requests.set(response, { id, start });
      return response;
    }
  }
  async function content(response: Response, streaming: boolean) {
    const tracked = requests.get(response);
    let used = providerUsage(null);
    try {
      const value = await readModelContent(response, streaming, (raw) => {
        used = providerUsage(raw);
      });
      if (tracked)
        await usage.finish(tracked.id, 'completed', Date.now() - tracked.start, response.status, used);
      return value;
    } catch (error) {
      if (tracked)
        await usage.finish(tracked.id, 'failed', Date.now() - tracked.start, response.status, used);
      throw error;
    } finally {
      requests.delete(response);
    }
  }
  return { request, content };
}
