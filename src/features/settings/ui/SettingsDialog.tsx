import { ProviderProfiles } from '@/features/localization/ProviderProfiles';
import { Button } from '@/shared/ui/button/Button';
import { LoaderCircle, RefreshCw, Save, X } from 'lucide-react';
import { useState } from 'react';
import type { Settings } from '@/shared/types';
import { api } from '@/shared/api/http';

export function SettingsDialog({ settings, onClose, onSave, onActivate }: { onActivate?: (value: Settings) => void; settings: Settings; onClose: () => void; onSave: (value: Settings) => Promise<void> }) {
  const [value, setValue] = useState({ ...settings, apiKey: '', imageApiKey: '' as string });
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState('');

  async function discoverModels() {
    setModelsLoading(true);
    setModelsError('');
    try {
      const result = await api<{ models: string[] }>('/api/models');
      setModels(result.models);
      if (!value.model && result.models[0]) setValue((current) => ({ ...current, model: result.models[0] }));
    } catch (error) {
      setModelsError(error instanceof Error ? error.message : '模型列表获取失败');
    } finally {
      setModelsLoading(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="dialog-header"><div><h2 id="settings-title">模型与调度</h2><span>{settings.apiKeyConfigured ? 'API Key 已配置' : 'API Key 未配置'}</span></div><Button variant="outline" size="icon" type="button" onClick={onClose} aria-label="关闭设置" title="关闭"><X size={18} /></Button></div>
        <div className="settings-grid">
          <ProviderProfiles onActivate={next => {setValue({...next,apiKey:'',imageApiKey:''});setModels([]);onActivate?.(next);}} />
          <div className="wide settings-section-label"><strong>文本模型</strong><small>使用 OpenAI 兼容的 Chat Completions 接口。模型列表探测失败时仍可直接手动输入模型名称。</small></div>
          <label><span>API Base URL / 完整接口</span><input value={value.apiBaseUrl} onChange={(event) => setValue({ ...value, apiBaseUrl: event.target.value })} placeholder="https://example.com/v1 或完整 /chat/completions 地址" /></label>
          <label><span>模型名称（可手动输入）</span><input value={value.model} onChange={(event) => setValue({ ...value, model: event.target.value })} placeholder="例如 gpt-4.1-mini" /></label>
          <div className="model-discovery wide"><Button variant="outline" className="compact-button" type="button" onClick={() => void discoverModels()} disabled={modelsLoading}><>{modelsLoading ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />}获取模型列表</></Button>{models.length > 0 && <select aria-label="选择已发现的模型" value={models.includes(value.model) ? value.model : ''} onChange={(event) => event.target.value && setValue({ ...value, model: event.target.value })}><option value="">从已发现模型中选择</option>{models.map((model) => <option value={model} key={model}>{model}</option>)}</select>}{modelsError && <small className="settings-inline-error">{modelsError}</small>}</div>
          <label className="settings-checkbox"><span>流式响应</span><span className="settings-checkbox-control"><input type="checkbox" checked={value.streamingEnabled} onChange={(event) => setValue({ ...value, streamingEnabled: event.target.checked })} />启用 SSE 流式响应</span><small>启用后主模型请求会边生成边接收，可降低长请求触发上游网关超时的概率；仍会等完整结果通过校验后才写入草稿。</small></label>
          <label className="wide"><span>API Key</span><input type="password" value={value.apiKey} onChange={(event) => setValue({ ...value, apiKey: event.target.value })} placeholder={settings.apiKeyConfigured ? '同源地址留空保留，切换来源需重新填写' : '输入模型 API Key'} /></label>
          <div className="wide settings-section-label"><strong>图片编辑模型</strong><small>用于资源页“AI 图片汉化”，采用 OpenAI 兼容的 multipart 图片编辑接口，与文本翻译配置相互独立。</small></div>
          <label><span>图片编辑 API 完整地址</span><input value={value.imageApiUrl} onChange={(event) => setValue({ ...value, imageApiUrl: event.target.value })} placeholder="https://api.openai.com/v1/images/edits" /></label>
          <label><span>图片编辑模型</span><input value={value.imageModel} onChange={(event) => setValue({ ...value, imageModel: event.target.value })} placeholder="例如 gpt-image-1" /></label>
          <label className="wide"><span>图片编辑 API Key</span><input type="password" value={value.imageApiKey} onChange={(event) => setValue({ ...value, imageApiKey: event.target.value })} placeholder={settings.imageApiKeyConfigured ? '同源地址留空保留，切换来源需重新填写' : '输入图片编辑 API Key'} /></label>
          <div className="wide settings-section-label"><strong>语言路由</strong><small>源语言和目标语言作为新导入项目的默认值；备用语言供新任务使用。已有项目保留自身语言，任务开始后语言配置固定，暂停、重试和阶段 2 均不随全局设置改变。</small></div>
          <label><span>源语言</span><input value={value.sourceLanguage} onChange={(event) => setValue({ ...value, sourceLanguage: event.target.value })} placeholder="auto" /></label>
          <label><span>备用语言</span><input value={value.fallbackLanguage} onChange={(event) => setValue({ ...value, fallbackLanguage: event.target.value })} placeholder="en" /></label>
          <label><span>目标语言</span><input value={value.targetLanguage} onChange={(event) => setValue({ ...value, targetLanguage: event.target.value })} placeholder="zh-CN" /></label>
          <label className="wide"><span>卡片语言设定</span><select value={value.languageBehaviorMode} onChange={(event) => setValue({ ...value, languageBehaviorMode: event.target.value as 'target' | 'preserve' })}><option value="target">跟随目标语言（推荐）</option><option value="preserve">保留卡片原设定</option></select><small>处理卡片中“使用韩语思考 / 用韩文交流 / written in Korean”等语言设定；代码、变量、正则、协议参数和触发关键词仍受保护。</small></label>
          <div className="wide settings-section-label"><strong>调度与可靠性</strong><small>并发、批次和超时作用于后续任务批次；正在运行的批次会继续使用开始时的配置快照。</small></div>
          <label><span>模型请求并发</span><input type="number" min="1" step="1" value={value.concurrency} onChange={(event) => setValue({ ...value, concurrency: Number(event.target.value) })} /><small>当前配置 {Math.max(1, Number(value.concurrency) || 1)} 路；正文翻译与阶段 2 共用同一模型请求通道，无固定上限。</small></label>
          <label><span>每批段落</span><input type="number" min="1" step="1" value={value.batchItems} onChange={(event) => setValue({ ...value, batchItems: Number(event.target.value) })} /></label>
          <label><span>每批字符</span><input type="number" min="1000" step="500" value={value.batchChars} onChange={(event) => setValue({ ...value, batchChars: Number(event.target.value) })} /></label>
          <label><span>模型请求超时（秒）</span><input type="number" min="1" max="86400" step="1" value={value.requestTimeoutSeconds} onChange={(event) => setValue({ ...value, requestTimeoutSeconds: Number(event.target.value) })} /><small>单次文本模型请求的最长等待时间，超时后按任务重试策略处理。</small></label>
        </div>
        <div className="dialog-actions"><Button variant="outline" onClick={onClose}>取消</Button><Button variant="default" onClick={() => void onSave(value)}><Save size={16} />保存设置</Button></div>
      </div>
    </div>
  );
}
