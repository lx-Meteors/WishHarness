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

function mapMessagesToOpenAI(messages: ChatMessage[]): Record<string, unknown>[] {
  return messages.map((m) => {
    if (m.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: m.toolCallId || 'call_unknown',
        content: m.content,
      };
    }
    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: tc.argumentsJson,
          },
        })),
      };
    }
    return {
      role: m.role,
      content: m.content,
    };
  });
}

export class OpenAICompatibleClient implements LLMClient {
  public provider = 'openai';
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
    if (!this.apiKey && !this.baseUrl.includes('localhost') && !this.baseUrl.includes('127.0.0.1')) {
      throw new Error(
        'OpenAI-compatible API key is not configured. Open Settings (or set OPENAI_API_KEY / WISHHARNESS_INNER_API_KEY).'
      );
    }

    const endpoint = this.baseUrl.endsWith('/chat/completions')
      ? this.baseUrl
      : `${this.baseUrl}/chat/completions`;

    const body: Record<string, unknown> = {
      model: this.model,
      messages: mapMessagesToOpenAI(options.messages),
      stream: true,
      stream_options: { include_usage: true },
      temperature: options.temperature ?? 0.2,
    };

    if (options.maxTokens) {
      body.max_tokens = options.maxTokens;
    }

    if (options.tools && options.tools.length > 0) {
      body.tools = options.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      body.tool_choice = 'auto';
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: options.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenAI-compatible API error (${res.status}): ${errText.slice(0, 400)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/event-stream') || !res.body) {
      // Non-streaming JSON fallback for proxies that ignore stream: true
      const data = (await res.json()) as Record<string, unknown>;
      const choice = ((data.choices as Record<string, unknown>[]) || [])[0] || {};
      const msg = (choice.message as Record<string, unknown>) || {};
      const content = typeof msg.content === 'string' ? msg.content : '';
      if (content) options.callbacks?.onTextDelta?.(content);
      const rawCalls = (msg.tool_calls as Record<string, unknown>[]) || [];
      const toolCalls: ToolCall[] = rawCalls.map((tc, idx) => {
        const fn = (tc.function as Record<string, unknown>) || {};
        return {
          id: String(tc.id || `call_${idx}`),
          name: String(fn.name || ''),
          argumentsJson: String(fn.arguments || '{}'),
        };
      });
      const usageRaw = (data.usage as Record<string, number>) || {};
      return {
        content,
        toolCalls,
        usage: {
          inputTokens: usageRaw.prompt_tokens ?? estimateMessagesTokens(options.messages),
          outputTokens: usageRaw.completion_tokens ?? estimateTokens(content),
          estimated: !usageRaw.prompt_tokens,
        },
        finishReason: String(choice.finish_reason || 'stop'),
      };
    }

    // Parse SSE stream
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let finishReason = 'stop';
    let promptTokens = 0;
    let completionTokens = 0;

    const toolCallAcc = new Map<number, { id: string; name: string; argumentsJson: string }>();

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
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload) as Record<string, unknown>;
          const usageObj = parsed.usage as Record<string, number> | undefined;
          if (usageObj) {
            if (typeof usageObj.prompt_tokens === 'number') promptTokens = usageObj.prompt_tokens;
            if (typeof usageObj.completion_tokens === 'number') completionTokens = usageObj.completion_tokens;
          }
          const choices = parsed.choices as Record<string, unknown>[] | undefined;
          if (!choices || choices.length === 0) continue;
          const choice = choices[0];
          if (choice.finish_reason) finishReason = String(choice.finish_reason);
          const delta = (choice.delta as Record<string, unknown>) || {};
          if (typeof delta.content === 'string' && delta.content.length > 0) {
            content += delta.content;
            options.callbacks?.onTextDelta?.(delta.content);
          }
          const deltaCalls = delta.tool_calls as Record<string, unknown>[] | undefined;
          if (deltaCalls) {
            for (const dc of deltaCalls) {
              const index = Number(dc.index ?? 0);
              const existing = toolCallAcc.get(index) || {
                id: String(dc.id || `call_${index}`),
                name: '',
                argumentsJson: '',
              };
              if (dc.id) existing.id = String(dc.id);
              const fn = dc.function as Record<string, unknown> | undefined;
              if (fn?.name) existing.name += String(fn.name);
              if (fn?.arguments) existing.argumentsJson += String(fn.arguments);
              toolCallAcc.set(index, existing);
            }
          }
        } catch {
          // Ignore malformed chunk lines
        }
      }
    }

    const toolCalls = Array.from(toolCallAcc.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, tc]) => tc);

    const estimated = promptTokens === 0;
    return {
      content,
      toolCalls,
      usage: {
        inputTokens: promptTokens || estimateMessagesTokens(options.messages),
        outputTokens:
          completionTokens ||
          estimateTokens(content + toolCalls.map((t) => t.name + t.argumentsJson).join('')),
        estimated,
      },
      finishReason,
    };
  }
}
