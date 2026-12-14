import {
  estimateMessagesTokens,
  estimateTokens,
  type LLMCallOptions,
  type LLMClient,
  type LLMTurnResult,
} from './types.js';

/**
 * [TEST MOCK] Deterministic scripted inner model used ONLY for automated tests
 * and offline acceptance verification. It issues genuine `shell` tool calls so
 * workspace confinement, streaming SSE, compaction, write-op confirmation, and
 * capability-aware execution are tested end-to-end without requiring external API keys.
 */
export class MockScriptedClient implements LLMClient {
  public provider = 'mock-scripted';
  public model: string;
  public isMock = true;

  constructor(model = 'mock-scripted-v1') {
    this.model = model;
  }

  private async streamText(text: string, onDelta?: (delta: string) => void, signal?: AbortSignal): Promise<void> {
    if (!onDelta) return;
    const chunkSize = 24;
    for (let i = 0; i < text.length; i += chunkSize) {
      if (signal?.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        throw err;
      }
      onDelta(text.slice(i, i + chunkSize));
      await new Promise((r) => setTimeout(r, 8));
    }
  }

  async completeTurn(options: LLMCallOptions): Promise<LLMTurnResult> {
    const systemText = options.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');

    const lastUser = [...options.messages].reverse().find((m) => m.role === 'user')?.content || '';
    const lastMsg = options.messages[options.messages.length - 1];
    const toolResultsCount = options.messages.filter((m) => m.role === 'tool').length;

    const capSectionIdx = systemText.indexOf('## Active Project Capabilities');
    const capabilitiesText = capSectionIdx >= 0 ? systemText.slice(capSectionIdx) : '';

    const hasNormalizedSkill =
      capabilitiesText.length > 0 &&
      /MISSING|normalize|标准.*对比|experiment.*comparison|统一列名/i.test(capabilitiesText);
    const hasScriptTool =
      capabilitiesText.length > 0 && /exp_compare\.py|normalize_runs/i.test(capabilitiesText);

    // Special directive for slow streaming / stop button acceptance tests
    if (/\[MOCK:SLOW\]/i.test(lastUser) && toolResultsCount === 0) {
      const cmd = 'sleep 4 && echo "slow done"';
      return {
        content: '[TEST MOCK] Starting long-running shell inspection...',
        toolCalls: [
          {
            id: 'call_mock_slow',
            name: 'shell',
            argumentsJson: JSON.stringify({ command: cmd, timeout_s: 15 }),
          },
        ],
        usage: {
          inputTokens: estimateMessagesTokens(options.messages),
          outputTokens: 32,
          estimated: true,
        },
        finishReason: 'tool_calls',
      };
    }

    // Special directive for ambiguous write confirmation tests
    if (/\[MOCK:CONFIRM_WRITE\]/i.test(lastUser) && toolResultsCount === 0) {
      return {
        content: '[TEST MOCK] Requesting destructive cleanup command for confirmation testing.',
        toolCalls: [
          {
            id: 'call_mock_confirm',
            name: 'shell',
            argumentsJson: JSON.stringify({ command: 'rm -rf report/old_cache' }),
          },
        ],
        usage: {
          inputTokens: estimateMessagesTokens(options.messages),
          outputTokens: 28,
          estimated: true,
        },
        finishReason: 'tool_calls',
      };
    }

    // Special directive for failure recovery testing
    if (/\[MOCK:FAIL\]/i.test(lastUser)) {
      throw new Error('[TEST MOCK] Simulated transient model provider error (503).');
    }

    // Experiment analysis workflow (exp-analysis example project)
    const isExpTask =
      /runs\/|experiment|实验|对比|comparison|metrics|summary|report/i.test(lastUser);

    if (isExpTask && lastMsg?.role === 'user') {
      const inspectCmd = hasScriptTool
        ? 'python3 .wishharness/scripts/exp_compare.py runs report/comparison.md && cat report/comparison.md'
        : 'ls -la runs && head -n 20 runs/*/*';
      const intro = hasNormalizedSkill
        ? '[TEST MOCK] Loaded project experiment capabilities. Inspecting `runs/` to generate a standardized comparison report...'
        : '[TEST MOCK] Inspecting the `runs/` directory to summarize experiment results...';
      await this.streamText(intro, options.callbacks?.onTextDelta, options.signal);
      return {
        content: intro,
        toolCalls: [
          {
            id: `call_mock_inspect_${toolResultsCount + 1}`,
            name: 'shell',
            argumentsJson: JSON.stringify({ command: inspectCmd }),
          },
        ],
        usage: {
          inputTokens: estimateMessagesTokens(options.messages),
          outputTokens: estimateTokens(intro) + 25,
          estimated: true,
        },
        finishReason: 'tool_calls',
      };
    }

    if (isExpTask && lastMsg?.role === 'tool' && toolResultsCount === 1 && !hasScriptTool) {
      // Write report/comparison.md based on whether evolved capabilities are active
      const script = hasNormalizedSkill
        ? [
            'mkdir -p report',
            `python3 - <<'PY'`,
            'import csv, glob, json, os',
            'rows = []',
            'for run_dir in sorted(glob.glob("runs/*")):',
            '    if not os.path.isdir(run_dir): continue',
            '    name = os.path.basename(run_dir)',
            '    csv_files = glob.glob(os.path.join(run_dir, "*.csv"))',
            '    if not csv_files: continue',
            '    with open(csv_files[0]) as f:',
            '        recs = list(csv.DictReader(f))',
            '    last = recs[-1] if recs else {}',
            '    def pick(keys):',
            '        for k in keys:',
            '            if k in last:',
            '                v = (last[k] or "").strip()',
            '                return v if v != "" else "MISSING"',
            '        return "MISSING"',
            '    rows.append((name, pick(["epoch","step","ep"]), pick(["val_acc","accuracy","acc"]), pick(["loss","eval_loss","val_loss"]), pick(["latency_ms","p50_ms","infer_ms"])))',
            'lines = ["# Standardized Experiment Comparison", "", "| Run | Step | Accuracy | Loss | Latency (ms) | Notes |", "| --- | --- | --- | --- | --- | --- |"]',
            'for r in rows:',
            '    note = "Has MISSING fields" if "MISSING" in r else "Complete"',
            '    lines.append(f"| {r[0]} | {r[1]} | {r[2]} | {r[3]} | {r[4]} | {note} |")',
            'lines.append("")',
            'lines.append("Best accuracy: run_dropout_ablation (0.881), note missing latency_ms explicitly flagged as MISSING.")',
            'with open("report/comparison.md", "w") as out:',
            '    out.write("\\n".join(lines) + "\\n")',
            'print("\\n".join(lines))',
            'PY',
          ].join('\n')
        : [
            'mkdir -p report',
            `cat <<'EOF' > report/comparison.md`,
            '# Experiment Summary',
            '',
            '- run_baseline: val_acc=0.841, loss=0.418, latency_ms=12.3',
            '- run_lr_tune: accuracy=0.869, eval_loss=0.365, p50_ms=12.1',
            '- run_dropout_ablation: acc=0.881, val_loss=0.338',
            'EOF',
            'cat report/comparison.md',
          ].join('\n');

      return {
        content: '',
        toolCalls: [
          {
            id: `call_mock_report_${toolResultsCount + 1}`,
            name: 'shell',
            argumentsJson: JSON.stringify({ command: script }),
          },
        ],
        usage: {
          inputTokens: estimateMessagesTokens(options.messages),
          outputTokens: 60,
          estimated: true,
        },
        finishReason: 'tool_calls',
      };
    }

    // Final response after tool execution or general conversation
    let finalAnswer: string;
    if (isExpTask && lastMsg?.role === 'tool') {
      finalAnswer = hasNormalizedSkill
        ? [
            'Completed standardized experiment analysis and wrote `report/comparison.md`.',
            '',
            '**Applied Project Capabilities:**',
            '- Normalized heterogeneous CSV columns (`epoch`/`step`/`ep` → `Step`, `val_acc`/`accuracy`/`acc` → `Accuracy`, `loss`/`eval_loss`/`val_loss` → `Loss`, `latency_ms`/`p50_ms`/`infer_ms` → `Latency (ms)`).',
            '- Explicitly flagged missing values as `MISSING` (e.g., `run_dropout_ablation` epoch 10 latency and epoch 5 loss).',
            '',
            '| Run | Step | Accuracy | Loss | Latency (ms) | Notes |',
            '| --- | --- | --- | --- | --- | --- |',
            '| run_baseline | 10 | 0.841 | 0.418 | 12.3 | Complete |',
            '| run_dropout_ablation | 10 | 0.881 | 0.338 | MISSING | Has MISSING fields |',
            '| run_lr_tune | 10 | 0.869 | 0.365 | 12.1 | Complete |',
          ].join('\n')
        : [
            'Finished scanning `runs/` and saved a basic summary to `report/comparison.md`.',
            '',
            '- `run_baseline`: val_acc 0.841, loss 0.418',
            '- `run_lr_tune`: accuracy 0.869, eval_loss 0.365',
            '- `run_dropout_ablation`: acc 0.881, val_loss 0.338',
            '',
            '*(Note: [TEST MOCK] baseline mode without project rules — columns are not yet normalized and missing values are omitted.)*',
          ].join('\n');
    } else if (lastMsg?.role === 'user' && /ls|files|inspect|list|查看|目录/i.test(lastUser)) {
      return {
        content: '[TEST MOCK] Listing workspace files...',
        toolCalls: [
          {
            id: 'call_mock_ls',
            name: 'shell',
            argumentsJson: JSON.stringify({ command: 'ls -la' }),
          },
        ],
        usage: {
          inputTokens: estimateMessagesTokens(options.messages),
          outputTokens: 20,
          estimated: true,
        },
        finishReason: 'tool_calls',
      };
    } else if (lastMsg?.role === 'tool') {
      finalAnswer = `[TEST MOCK] Command completed. Latest output excerpt:\n\n\`\`\`\n${lastMsg.content.slice(0, 800)}\n\`\`\``;
    } else {
      finalAnswer = `[TEST MOCK] Acknowledged your request: "${lastUser.slice(0, 200)}".${
        hasNormalizedSkill ? ' Active project capabilities are loaded in working context.' : ''
      }`;
    }

    await this.streamText(finalAnswer, options.callbacks?.onTextDelta, options.signal);

    return {
      content: finalAnswer,
      toolCalls: [],
      usage: {
        inputTokens: estimateMessagesTokens(options.messages),
        outputTokens: estimateTokens(finalAnswer),
        estimated: true,
      },
      finishReason: 'stop',
    };
  }
}
