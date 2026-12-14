import type { InnerModelConfig } from '../../shared/types.js';
import {
  estimateMessagesTokens,
  estimateTokens,
  type ChatMessage,
  type LLMCallOptions,
  type LLMClient,
  type LLMTurnResult,
  type ToolCall,
} from './types.js';

function mapMessagesToAnthropic(messages: ChatMessage[]): {
  system: string;
  anthropicMessages: Record<string, unknown>[];
} {
  const systemParts: string[] = [];
  const out: Record<string, unknown>[] = [];

  for (const m of messages) {
    if (m.role === 'system') {
      systemParts.push(m.content);
      continue;
    }
    if (m.role === 'tool') {
      const toolResultBlock = {
        type: 'tool_result',
        tool_use_id: m.toolCallId || 'tool_unknown',
        content: m.content,
      };
      // Anthropic expects consecutive tool_result blocks grouped in a single user turn
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        (prev.content as unknown[]).push(toolResultBlock);
      } else {
        out.push({ role: 'user', content: [toolResultBlock] });
      }
      continue;
    }
    if (m.role === 'assistant') {
      const blocks: Record<string, unknown>[] = [];
      if (m.content) {
        blocks.push({ type: 'text', text: m.content });
      }
      if (m.toolCalls) {
        for (const tc of m.toolCalls) {
          let input: unknown = {};
          try {
            input = JSON.parse(tc.argumentsJson || '{}');
          } catch {
            input = { raw: tc.argumentsJson };
          }
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input,
          });
        }
      }
      out.push({ role: 'assistant', content: blocks.length > 0 ? blocks : [{ type: 'text', text: '' }] });
      continue;
    }
    out.push({ role: 'user', content: m.content });
  }

  return { system: systemParts.join('\n\n'), anthropicMessages: out };
}

export class AnthropicClient implements LLMClient {
  public provider = 'anthropic';
  public model: string;
  public isMock = false;
  private baseUrl: string;
  private apiKey: string;

  constructor(config: Pick<InnerModelConfig, 'model' | 'baseUrl' | 'apiKey'>) {
    this.model = config.model;
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.apiKey = config.apiKey;
  }

  async completeTurn(options: LLMCallOptions): Promise<LLMTurnResult> {
    if (!this.apiKey) {
      throw new Error(
        'Anthropic API key is not configured. Open Settings (or set ANTHROPIC_API_KEY / WISHHARNESS_INNER_API_KEY).'
      );
    }

    const endpoint = this.baseUrl.endsWith('/v1/messages')
      ? this.baseUrl
      : `${this.baseUrl}/v1/messages`;

    const { system, anthropicMessages } = mapMessagesToAnthropic(options.messages);
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: options.maxTokens ?? 4096,
      messages: anthropicMessages,
      stream: true,
      temperature: options.temperature ?? 0.2,
    };
    if (system) body.system = system;
    if (options.tools && options.tools.length > 0) {
      body.tools = options.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: options.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 400)}`);
    }

    if (!res.body) {
      throw new Error('Anthropic API returned an empty response body.');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let finishReason = 'end_turn';
    let inputTokens = 0;
    let outputTokens = 0;

    const activeBlocks = new Map<number, { type: string; id?: string; name?: string; json: string }>();
    const toolCalls: ToolCall[] = [];

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        try {
          const evt = JSON.parse(payload) as Record<string, unknown>;
          const type = String(evt.type || '');
          if (type === 'message_start') {
            const msg = evt.message as Record<string, unknown> | undefined;
            const usage = msg?.usage as Record<string, number> | undefined;
            if (usage?.input_tokens) inputTokens = usage.input_tokens;
          } else if (type === 'content_block_start') {
            const idx = Number(evt.index ?? 0);
            const cb = evt.content_block as Record<string, unknown> | undefined;
            if (cb?.type === 'tool_use') {
              activeBlocks.set(idx, {
                type: 'tool_use',
                id: String(cb.id || `tool_${idx}`),
                name: String(cb.name || ''),
                json: '',
              });
            } else {
              activeBlocks.set(idx, { type: 'text', json: '' });
            }
          } else if (type === 'content_block_delta') {
            const idx = Number(evt.index ?? 0);
            const delta = evt.delta as Record<string, unknown> | undefined;
            if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
              content += delta.text;
              options.callbacks?.onTextDelta?.(delta.text);
            } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
              const block = activeBlocks.get(idx);
              if (block) block.json += delta.partial_json;
            }
          } else if (type === 'content_block_stop') {
            const idx = Number(evt.index ?? 0);
            const block = activeBlocks.get(idx);
            if (block && block.type === 'tool_use') {
              toolCalls.push({
                id: block.id || `tool_${idx}`,
                name: block.name || 'shell',
                argumentsJson: block.json || '{}',
              });
            }
          } else if (type === 'message_delta') {
            const delta = evt.delta as Record<string, unknown> | undefined;
            if (delta?.stop_reason) finishReason = String(delta.stop_reason);
            const usage = evt.usage as Record<string, number> | undefined;
            if (usage?.output_tokens) outputTokens = usage.output_tokens;
          }
        } catch {
          // Ignore malformed JSON event
        }
      }
    }

    const estimated = inputTokens === 0;
    return {
      content,
      toolCalls,
      usage: {
        inputTokens: inputTokens || estimateMessagesTokens(options.messages),
        outputTokens:
          outputTokens ||
          estimateTokens(content + toolCalls.map((t) => t.name + t.argumentsJson).join('')),
        estimated,
      },
      finishReason,
    };
  }
}
