export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: ToolCall[];
}

export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
  estimated?: boolean;
}

export interface LLMTurnResult {
  content: string;
  toolCalls: ToolCall[];
  usage: LLMUsage;
  finishReason: string;
}

export interface LLMStreamCallbacks {
  onTextDelta?: (delta: string) => void;
}

export interface LLMCallOptions {
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  signal?: AbortSignal;
  callbacks?: LLMStreamCallbacks;
  maxTokens?: number;
  temperature?: number;
}

export interface LLMClient {
  provider: string;
  model: string;
  isMock: boolean;
  completeTurn(options: LLMCallOptions): Promise<LLMTurnResult>;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Reasonable cross-script estimate (~3.5 chars/token average for mixed English/CJK/code)
  return Math.max(1, Math.ceil(text.length / 3.5));
}

export function estimateMessagesTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += 6 + estimateTokens(m.content || '');
    if (m.toolCalls) {
      for (const tc of m.toolCalls) {
        total += 10 + estimateTokens(tc.name) + estimateTokens(tc.argumentsJson);
      }
    }
  }
  return total;
}

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const m = model.toLowerCase();
  let inPerM = 1.0;
  let outPerM = 3.0;
  if (m.includes('mock')) {
    return 0;
  } else if (m.includes('gpt-4o-mini') || m.includes('haiku') || m.includes('deepseek')) {
    inPerM = 0.25;
    outPerM = 1.0;
  } else if (m.includes('gpt-4o') || m.includes('sonnet')) {
    inPerM = 3.0;
    outPerM = 15.0;
  } else if (m.includes('opus')) {
    inPerM = 15.0;
    outPerM = 75.0;
  }
  return Number(((inputTokens * inPerM + outputTokens * outPerM) / 1_000_000).toFixed(6));
}
