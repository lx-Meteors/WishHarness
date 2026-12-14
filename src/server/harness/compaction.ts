import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../config.js';
import { estimateMessagesTokens, type ChatMessage } from '../llm/types.js';

export interface CompactionResult {
  compacted: boolean;
  beforeTokens: number;
  afterTokens: number;
  archivePath: string | null;
  messages: ChatMessage[];
  summaryText: string | null;
}

export function archiveRawWorkingContext(conversationId: string, messages: ChatMessage[]): string {
  const archiveDir = path.join(getDataDir(), 'archives', conversationId);
  fs.mkdirSync(archiveDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(archiveDir, `transcript-${stamp}.json`);
  fs.writeFileSync(
    filePath,
    JSON.stringify(
      {
        conversationId,
        archivedAt: new Date().toISOString(),
        messageCount: messages.length,
        estimatedTokens: estimateMessagesTokens(messages),
        messages,
      },
      null,
      2
    ),
    'utf8'
  );
  return filePath;
}

function summarizeDroppedMessages(dropped: ChatMessage[]): string {
  const userRequests: string[] = [];
  const toolCommands: string[] = [];
  const assistantFindings: string[] = [];

  for (const m of dropped) {
    if (m.role === 'user' && m.content.trim()) {
      userRequests.push(m.content.trim().slice(0, 300));
    } else if (m.role === 'assistant') {
      if (m.toolCalls && m.toolCalls.length > 0) {
        for (const tc of m.toolCalls) {
          toolCommands.push(`${tc.name}(${tc.argumentsJson.slice(0, 140)})`);
        }
      }
      if (m.content.trim()) {
        assistantFindings.push(m.content.trim().slice(0, 260));
      }
    }
  }

  const lines: string[] = [
    '[COMPACTED WORKING CONTEXT — RAW TRANSCRIPT ARCHIVED]',
    `Compacted ${dropped.length} earlier working-context turns. Raw immutable UI messages remain intact in SQLite.`,
  ];

  if (userRequests.length > 0) {
    lines.push('', 'Original user requests & constraints:');
    for (const req of userRequests.slice(0, 5)) {
      lines.push(`- ${req.replace(/\n+/g, ' ')}`);
    }
  }

  if (toolCommands.length > 0) {
    lines.push('', 'Key commands / file operations executed:');
    for (const cmd of toolCommands.slice(-8)) {
      lines.push(`- ${cmd.replace(/\n+/g, ' ')}`);
    }
  }

  if (assistantFindings.length > 0) {
    lines.push('', 'Key prior findings & state:');
    for (const f of assistantFindings.slice(-5)) {
      lines.push(`- ${f.replace(/\n+/g, ' ')}`);
    }
  }

  return lines.join('\n');
}

export function compactWorkingContextIfNeeded(
  conversationId: string,
  messages: ChatMessage[],
  thresholdTokens: number,
  force = false
): CompactionResult {
  const beforeTokens = estimateMessagesTokens(messages);
  if (!force && beforeTokens < thresholdTokens) {
    return {
      compacted: false,
      beforeTokens,
      afterTokens: beforeTokens,
      archivePath: null,
      messages,
      summaryText: null,
    };
  }

  // Always archive full raw working context before replacement (Freehand safety invariant)
  const archivePath = archiveRawWorkingContext(conversationId, messages);

  // Keep the most recent turns (at least last 4 non-system messages, never splitting an assistant tool_call from its tool result)
  const nonSystem = messages.filter((m) => m.role !== 'system');
  if (nonSystem.length <= 4) {
    return {
      compacted: false,
      beforeTokens,
      afterTokens: beforeTokens,
      archivePath,
      messages,
      summaryText: null,
    };
  }

  let keepStart = Math.max(1, nonSystem.length - 4);
  // Avoid starting kept slice on a 'tool' message whose preceding assistant tool_call was dropped
  while (keepStart > 0 && nonSystem[keepStart]?.role === 'tool') {
    keepStart -= 1;
  }

  const dropped = nonSystem.slice(0, keepStart);
  const kept = nonSystem.slice(keepStart);

  const summaryText = summarizeDroppedMessages(dropped);
  const compactedMessages: ChatMessage[] = [
    {
      role: 'user',
      content: `${summaryText}\n\nArchive file: ${archivePath}`,
    },
    ...kept,
  ];

  const afterTokens = estimateMessagesTokens(compactedMessages);
  return {
    compacted: true,
    beforeTokens,
    afterTokens,
    archivePath,
    messages: compactedMessages,
    summaryText,
  };
}
