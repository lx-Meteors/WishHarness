import React from 'react';

function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let k = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const tok = match[0];
    if (tok.startsWith('`')) {
      const code = tok.slice(1, -1);
      parts.push(
        <code
          key={k++}
          className="font-mono-code text-[0.86em] px-1.5 py-0.5 rounded"
          style={{
            background: code === 'MISSING' ? 'var(--wh-amber-soft)' : 'var(--wh-surface)',
            color: code === 'MISSING' ? 'var(--wh-amber)' : 'var(--wh-ink)',
          }}
        >
          {code}
        </code>
      );
    } else if (tok.startsWith('**')) {
      parts.push(
        <strong key={k++} className="font-semibold">
          {tok.slice(2, -2)}
        </strong>
      );
    } else {
      parts.push(
        <em key={k++} className="italic">
          {tok.slice(1, -1)}
        </em>
      );
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

export const MarkdownView: React.FC<{ content: string }> = ({ content }) => {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // consume closing ```
      blocks.push(
        <pre
          key={key++}
          className="my-2.5 p-3 rounded-lg border text-xs font-mono-code overflow-x-auto leading-relaxed"
          style={{ background: 'var(--wh-surface)', borderColor: 'var(--wh-border)' }}
        >
          {codeLines.join('\n')}
        </pre>
      );
      continue;
    }

    // Markdown table
    if (
      line.trim().startsWith('|') &&
      i + 1 < lines.length &&
      /^\s*\|[\s-:|]+\|\s*$/.test(lines[i + 1])
    ) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headers = parseRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        bodyRows.push(parseRow(lines[i]));
        i++;
      }

      blocks.push(
        <div
          key={key++}
          className="my-3 overflow-x-auto rounded-lg border"
          style={{ borderColor: 'var(--wh-border)' }}
        >
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr style={{ background: 'var(--wh-surface)' }}>
                {headers.map((h, hi) => (
                  <th
                    key={hi}
                    className="text-left px-3 py-2 font-semibold border-b"
                    style={{ borderColor: 'var(--wh-border)' }}
                  >
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri} className="border-b last:border-b-0" style={{ borderColor: 'var(--wh-border)' }}>
                  {row.map((cell, ci) => {
                    const isMissing = cell === 'MISSING';
                    return (
                      <td
                        key={ci}
                        className="px-3 py-1.5 font-mono-code text-[11px]"
                        style={{
                          background: isMissing ? 'var(--wh-amber-soft)' : 'transparent',
                          color: isMissing ? 'var(--wh-amber)' : 'inherit',
                          fontWeight: isMissing ? 600 : 400,
                        }}
                      >
                        {renderInline(cell)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,3})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const cls =
        level === 1
          ? 'text-base font-semibold mt-3 mb-1.5'
          : level === 2
            ? 'text-sm font-semibold mt-2.5 mb-1'
            : 'text-xs font-semibold mt-2 mb-1';
      blocks.push(
        <div key={key++} className={cls}>
          {renderInline(headingMatch[2])}
        </div>
      );
      i++;
      continue;
    }

    // Bullet list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={key++} className="my-1.5 pl-4 list-disc space-y-1">
          {items.map((it, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInline(it)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Paragraph
    blocks.push(
      <p key={key++} className="my-1.5 leading-relaxed">
        {renderInline(line)}
      </p>
    );
    i++;
  }

  return <div className="text-sm">{blocks}</div>;
};
