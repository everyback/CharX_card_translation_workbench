function chatContentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(chatContentText).join('');
  if (value && typeof value === 'object') {
    const text = (value as Record<string, unknown>).text;
    return typeof text === 'string' ? text : '';
  }
  return '';
}

/** Consume an OpenAI-compatible SSE body without exposing partial translations. */
export async function readStreamingMessageContent(body: ReadableStream<Uint8Array> | null, onUsage: (value: unknown) => void = () => {}): Promise<string> {
  if (!body) throw new Error('模型接口没有返回可读取的文本。');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';

  const processEvent = (event: string) => {
    const data = event.split(/\r?\n/u)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /u, ''))
      .join('\n')
      .trim();
    if (!data || data === '[DONE]') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      throw new Error('模型接口流式响应格式无效。');
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if ((parsed as Record<string, unknown>).usage) onUsage((parsed as Record<string, unknown>).usage);
      const error = (parsed as Record<string, unknown>).error;
      if (error) throw new Error('模型接口流式错误，请检查服务状态。');
      const choices = (parsed as Record<string, unknown>).choices;
      if (Array.isArray(choices)) {
        for (const choice of choices) {
          if (!choice || typeof choice !== 'object') continue;
          const row = choice as Record<string, unknown>;
          const delta = row.delta && typeof row.delta === 'object' ? row.delta as Record<string, unknown> : undefined;
          const message = row.message && typeof row.message === 'object'
            ? row.message as Record<string, unknown>
            : undefined;
          content += chatContentText(delta?.content ?? message?.content);
        }
      }
    }
  };

  const consumeEvents = () => {
    while (true) {
      const boundary = /\r?\n\r?\n/u.exec(buffer);
      if (!boundary || boundary.index == null) return;
      processEvent(buffer.slice(0, boundary.index));
      buffer = buffer.slice(boundary.index + boundary[0].length);
    }
  };

  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      consumeEvents();
    }
    buffer += decoder.decode();
    if (buffer.trim()) processEvent(buffer);
  } finally {
    reader.releaseLock();
  }
  if (!content) throw new Error('模型接口没有返回可读取的文本。');
  return content;
}

export async function readModelContent(response: Response, streamingEnabled: boolean, onUsage: (value: unknown) => void = () => {}): Promise<string> {
  const contentType = response.headers.get('content-type') || '';
  if (streamingEnabled && /text\/event-stream/i.test(contentType)) return readStreamingMessageContent(response.body, onUsage);
  const raw = await response.text();
  if (streamingEnabled && /^data:\s*/m.test(raw)) {
    const encoder = new TextEncoder();
    return readStreamingMessageContent(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(raw));
        controller.close();
      },
    }), onUsage);
  }
  let result: Record<string, unknown>;
  try {
    result = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error('模型接口响应格式无效。');
  }
  if (result.usage) onUsage(result.usage);
  return extractMessageContent(result);
}

function extractMessageContent(result: Record<string, unknown>): string {
  const choices = Array.isArray(result.choices) ? result.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const message = first?.message as Record<string, unknown> | undefined;
  const messageContent = chatContentText(message?.content);
  if (messageContent) return messageContent;
  const resultContent = chatContentText(result.content);
  if (resultContent) return resultContent;
  throw new Error('模型接口没有返回可读取的文本。');
}
