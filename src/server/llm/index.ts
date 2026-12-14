import type { InnerModelConfig } from '../../shared/types.js';
import { AnthropicClient } from './anthropic.js';
import { MockScriptedClient } from './mock.js';
import { OpenAICompatibleClient } from './openai.js';
import type { LLMClient } from './types.js';

export * from './types.js';
export { OpenAICompatibleClient } from './openai.js';
export { AnthropicClient } from './anthropic.js';
export { MockScriptedClient } from './mock.js';

export function createInnerLLMClient(config: InnerModelConfig): LLMClient {
  if (config.provider === 'mock-scripted') {
    return new MockScriptedClient(config.model);
  }
  if (config.provider === 'anthropic') {
    return new AnthropicClient(config);
  }
  return new OpenAICompatibleClient(config);
}
