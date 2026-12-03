import type { ReactNode } from 'react';

function renderInline(line: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null = tokenRe.exec(line);
  let tokIdx = 0;

  while (match !== null) {
    if (match.index > lastIdx) {
      nodes.push(line.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      nodes.push(<strong key={`${keyPrefix}-b-${tokIdx}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      nodes.push(<em key={`${keyPrefix}-i-${tokIdx}`}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      nodes.push(
        <code key={`${keyPrefix}-c-${tokIdx}`} className="journal-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      nodes.push(token);
    }
    tokIdx += 1;
    lastIdx = match.index + token.length;
    match = tokenRe.exec(line);
  }

  if (lastIdx < line.length) {
    nodes.push(line.slice(lastIdx));
  }
  return nodes;
}

export function MarkdownLitePreview({ content }: { content: string }) {
  const cleaned = content.trim();
  if (!cleaned) {
    return <span className="muted-copy">No notes written yet.</span>;
  }

  const lines = content.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let bulletBuffer: string[] = [];

  const flushBullets = (idxKey: number) => {
    if (bulletBuffer.length === 0) return;
    const captured = [...bulletBuffer];
    bulletBuffer = [];
    blocks.push(
      <ul key={`ul-${idxKey}`} className="journal-md-list">
        {captured.map((item, bIdx) => (
          <li key={`li-${idxKey}-${bIdx}`}>{renderInline(item, `li-${idxKey}-${bIdx}`)}</li>
        ))}
      </ul>,
    );
  };

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trimEnd();
    if (/^\s*[-*]\s+/.test(line)) {
      bulletBuffer.push(line.replace(/^\s*[-*]\s+/, ''));
      return;
    }
    flushBullets(idx);
    if (!line.trim()) {
      blocks.push(<div key={`sp-${idx}`} className="journal-md-spacer" />);
      return;
    }
    if (line.startsWith('## ')) {
      blocks.push(
        <h4 key={`h2-${idx}`} className="journal-md-heading">
          {renderInline(line.slice(3), `h2-${idx}`)}
        </h4>,
      );
      return;
    }
    if (line.startsWith('# ')) {
      blocks.push(
        <h3 key={`h1-${idx}`} className="journal-md-heading">
          {renderInline(line.slice(2), `h1-${idx}`)}
        </h3>,
      );
      return;
    }
    blocks.push(
      <p key={`p-${idx}`} className="journal-md-para">
        {renderInline(line, `p-${idx}`)}
      </p>,
    );
  });
  flushBullets(lines.length);

  return <div className="journal-md-body">{blocks}</div>;
}
