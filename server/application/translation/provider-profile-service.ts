import { WORKBENCH_DEFAULTS } from '../../../config/workbench.js';
import { createHash, randomUUID } from 'node:crypto';
import type { AsyncDatabase } from '../../async-db.js';

export interface ProviderProfile {
  id: string;
  name: string;
  apiBaseUrl: string;
  model: string;
  apiKey: string;
  streamingEnabled: boolean;
}
interface Store {
  activeId: string;
  profiles: ProviderProfile[];
}
export const PROFILE_KEY = 'provider_profiles_v1';
export function readProfiles(read: (key: string) => string | undefined): Store {
  const raw = read(PROFILE_KEY);
  if (raw) return JSON.parse(raw) as Store;
  return {
    activeId: 'default',
    profiles: [
      {
        id: 'default',
        name: '默认接口',
        apiBaseUrl: read('api_base_url') || 'https://api.openai.com/v1',
        model: read('model') || '',
        apiKey: read('api_key') || '',
        streamingEnabled:
          read('streaming_enabled') == null
            ? WORKBENCH_DEFAULTS.translation.streamingEnabled
            : ['1', 'true'].includes(read('streaming_enabled')!),
      },
    ],
  };
}
export function selectedProvider(read: (key: string) => string | undefined) {
  const store = readProfiles(read);
  return store.profiles.find((p) => p.id === store.activeId)!;
}
export function resolveEndpointKey(previousUrl: string, url: string, previousKey: string, input: unknown, clear: boolean) {
  if (clear || !url) return '';
  const supplied = typeof input === 'string' ? input.trim() : '';
  if (supplied) return supplied;
  if (!URL.canParse(previousUrl) || !URL.canParse(url)) return '';
  const origin = new URL(url).origin;
  return origin !== 'null' && new URL(previousUrl).origin === origin ? previousKey : '';
}

export function providerIdentity(profile: Pick<ProviderProfile, 'apiBaseUrl' | 'model' | 'apiKey'>) {
  return createHash('sha256')
    .update(JSON.stringify([profile.apiBaseUrl.replace(/\/+$/, ''), profile.model, profile.apiKey]))
    .digest('hex');
}
const problem = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export function createProviderProfileService(deps: {
  database: AsyncDatabase;
  read: (key: string) => string | undefined;
  write: (key: string, value: string) => Promise<void>;
  busy: () => boolean;
}) {
  const { database, read, write } = deps;
  function list() {
    const store = readProfiles(read);
    return {
      activeId: store.activeId,
      profiles: store.profiles.map(({ apiKey, ...p }) => ({ ...p, apiKeyConfigured: Boolean(apiKey) })),
    };
  }
  async function idle() {
    if (
      deps.busy() ||
      (await database
        .prepare("SELECT id FROM jobs WHERE status IN ('queued','running','paused') LIMIT 1")
        .get()) ||
      (await database.prepare("SELECT id FROM batch_runs WHERE status IN ('running','paused') LIMIT 1").get())
    ) {
      throw problem('请先完成或取消翻译任务及批量队列，再切换或修改正在使用的接口。', 409);
    }
  }
  async function mutate(action: 'save' | 'select' | 'delete', input: Record<string, unknown>) {
    return database.transaction(async () => {
      const store = readProfiles(read);
      if (input.expectedActiveId !== undefined && input.expectedActiveId !== store.activeId)
        throw problem('当前接口已在其他窗口切换，请重新打开设置后保存。', 409);
      const id = typeof input.id === 'string' ? input.id : randomUUID();
      const index = store.profiles.findIndex((p) => p.id === id);
      if (action === 'select') {
        if (index < 0) throw problem('接口配置不存在。', 404);
        if (id !== store.activeId) await idle();
        store.activeId = id;
      } else if (action === 'delete') {
        if (id === store.activeId) throw problem('请先切换到其他接口，再删除此配置。', 409);
        if (index < 0) throw problem('接口配置不存在。', 404);
        store.profiles.splice(index, 1);
      } else {
        const previous = store.profiles[index];
        if (input.id && !previous) throw problem('接口配置不存在。', 404);
        const profile: ProviderProfile = {
          id,
          name: String(input.name ?? previous?.name ?? '').trim(),
          apiBaseUrl: String(input.apiBaseUrl ?? previous?.apiBaseUrl ?? '')
            .trim()
            .replace(/\/+$/, ''),
          model: String(input.model ?? previous?.model ?? '').trim(),
          apiKey: input.clearApiKey === true ? '' : String(input.apiKey || '').trim(),
          streamingEnabled:
            typeof input.streamingEnabled === 'boolean'
              ? input.streamingEnabled
              : (previous?.streamingEnabled ?? false),
        };
        let url: URL;
        try {
          url = new URL(profile.apiBaseUrl);
        } catch {
          throw problem('请输入有效的接口地址。');
        }
        if (
          !['https:', 'http:'].includes(url.protocol) ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          throw problem('接口地址只能使用 HTTP(S)，不能包含账号、查询参数或片段。');
        profile.apiKey = resolveEndpointKey(previous?.apiBaseUrl ?? '', profile.apiBaseUrl,
          previous?.apiKey ?? '', profile.apiKey, input.clearApiKey === true);
        if (!profile.name || profile.name.length > 100 || profile.model.length > 300)
          throw problem('请输入接口名称（最多 100 字）和有效模型名。');
        if (id === store.activeId && previous && providerIdentity(profile) !== providerIdentity(previous))
          await idle();
        if (previous) store.profiles[index] = profile;
        else store.profiles.push(profile);
      }
      await write(PROFILE_KEY, JSON.stringify(store));
      return list();
    });
  }
  return { list, mutate, idle };
}
