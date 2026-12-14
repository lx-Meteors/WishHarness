import React, { useState } from 'react';
import { X, Code2, Eye, Table } from 'lucide-react';
import { MarkdownView } from './MarkdownView.js';

interface Props {
  file: { path: string; content: string; truncated: boolean };
  onClose: () => void;
}

function parseSimpleCsv(content: string): string[][] {
  return content
    .replace(/\r\n/g, '\n')
    .trim()
    .split('\n')
    .map((line) => line.split(',').map((c) => c.trim()));
}

export const ArtifactPreviewModal: React.FC<Props> = ({ file, onClose }) => {
  const isMd = file.path.toLowerCase().endsWith('.md');
  const isCsv = file.path.toLowerCase().endsWith('.csv');
  const [rawMode, setRawMode] = useState(!isMd && !isCsv);

  const csvRows = isCsv ? parseSimpleCsv(file.content) : [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[1px] p-6">
      <div
        className="w-full max-w-4xl max-h-[85vh] rounded-xl border shadow-xl flex flex-col overflow-hidden"
        style={{ background: 'var(--wh-card)', borderColor: 'var(--wh-border)' }}
      >
        <div
          className="flex items-center justify-between px-4 py-3 border-b"
          style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-surface)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-mono-code font-medium truncate">{file.path}</span>
            {file.truncated && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/5">truncated</span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {(isMd || isCsv) && (
              <button
                onClick={() => setRawMode((v) => !v)}
                className="flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] bg-white hover:bg-black/5"
                style={{ borderColor: 'var(--wh-border)' }}
              >
                {rawMode ? (
                  <>
                    {isCsv ? <Table className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    Formatted
                  </>
                ) : (
                  <>
                    <Code2 className="w-3 h-3" />
                    Raw
                  </>
                )}
              </button>
            )}
            <button onClick={onClose} className="p-1 rounded hover:bg-black/5">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-5">
          {!rawMode && isMd ? (
            <MarkdownView content={file.content} />
          ) : !rawMode && isCsv && csvRows.length > 0 ? (
            <div className="overflow-x-auto rounded-lg border" style={{ borderColor: 'var(--wh-border)' }}>
              <table className="w-full text-xs border-collapse font-mono-code">
                <thead>
                  <tr style={{ background: 'var(--wh-surface)' }}>
                    {csvRows[0].map((h, i) => (
                      <th
                        key={i}
                        className="text-left px-3 py-2 font-semibold border-b"
                        style={{ borderColor: 'var(--wh-border)' }}
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {csvRows.slice(1).map((row, ri) => (
                    <tr key={ri} className="border-b last:border-b-0" style={{ borderColor: 'var(--wh-border)' }}>
                      {row.map((cell, ci) => (
                        <td
                          key={ci}
                          className="px-3 py-1.5"
                          style={{
                            background: cell === '' ? 'var(--wh-amber-soft)' : 'transparent',
                            color: cell === '' ? 'var(--wh-amber)' : 'inherit',
                          }}
                        >
                          {cell === '' ? '(empty)' : cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <pre className="text-xs font-mono-code leading-relaxed whitespace-pre-wrap">
              {file.content}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
};
