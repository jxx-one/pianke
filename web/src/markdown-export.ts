/**
 * 便笺导出 Markdown：把富文本 HTML 转成 GFM 风格 Markdown。
 * 只做笔记常用的那些标签，够用且没有依赖。
 */

const BLOCK_TAGS = new Set([
  'DIV',
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'UL',
  'OL',
  'LI',
  'BLOCKQUOTE',
  'PRE',
  'TABLE',
  'HR',
]);

function inlineChildren(element: HTMLElement): string {
  return Array.from(element.childNodes)
    .map((child) => inline(child))
    .join('');
}

function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? '').replace(/\u00a0/g, ' ');
  if (!(node instanceof HTMLElement)) return '';

  const tag = node.tagName;
  const inner = inlineChildren(node);

  switch (tag) {
    case 'B':
    case 'STRONG':
      return inner.trim() ? `**${inner}**` : inner;
    case 'I':
    case 'EM':
      return inner.trim() ? `*${inner}*` : inner;
    case 'U':
      return inner.trim() ? `<u>${inner}</u>` : inner;
    case 'S':
    case 'STRIKE':
    case 'DEL':
      return inner.trim() ? `~~${inner}~~` : inner;
    case 'CODE':
      return `\`${inner}\``;
    case 'A': {
      const href = node.getAttribute('href') ?? '';
      if (!href) return inner;
      return `[${inner || href}](${href})`;
    }
    case 'IMG': {
      const src = node.getAttribute('src') ?? '';
      const alt = node.getAttribute('alt') ?? '图片';
      return src ? `![${alt}](${src})` : '';
    }
    case 'VIDEO': {
      const src = node.getAttribute('src') ?? '';
      return src ? `[视频](${src})` : '';
    }
    case 'AUDIO': {
      const src = node.getAttribute('src') ?? '';
      return src ? `[音频](${src})` : '';
    }
    case 'BR':
      return '  \n';
    default:
      return BLOCK_TAGS.has(tag) ? `${inner}\n\n` : inner;
  }
}

function tableToMarkdown(table: HTMLElement): string {
  const rows = Array.from(table.querySelectorAll('tr'));
  if (rows.length === 0) return '';

  const cells = rows.map((row) =>
    Array.from(row.children).map((cell) =>
      inlineChildren(cell as HTMLElement).replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim(),
    ),
  );

  const columns = Math.max(...cells.map((row) => row.length));
  const pad = (row: string[]): string[] => [...row, ...Array(Math.max(0, columns - row.length)).fill('')];

  const header = pad(cells[0] ?? []);
  const separator = Array(columns).fill('---');
  const body = cells.slice(1).map(pad);

  return [header, separator, ...body].map((row) => `| ${row.join(' | ')} |`).join('\n');
}

function block(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? '').replace(/\u00a0/g, ' ');
  if (!(node instanceof HTMLElement)) return '';

  const tag = node.tagName;
  switch (tag) {
    case 'DIV':
    case 'P':
      return `${inlineChildren(node)}\n\n`;
    case 'H1':
      return `# ${inlineChildren(node)}\n\n`;
    case 'H2':
      return `## ${inlineChildren(node)}\n\n`;
    case 'H3':
    case 'H4':
    case 'H5':
    case 'H6':
      return `### ${inlineChildren(node)}\n\n`;
    case 'UL':
    case 'OL': {
      const ordered = tag === 'OL';
      const items = Array.from(node.children).filter((child) => child.tagName === 'LI');
      const lines = items.map((item, index) => {
        const text = inlineChildren(item as HTMLElement).replace(/\n+/g, ' ').trim();
        return `${ordered ? `${index + 1}.` : '-'} ${text}`;
      });
      return `${lines.join('\n')}\n\n`;
    }
    case 'BLOCKQUOTE': {
      const text = (node.textContent ?? '').trim();
      if (!text) return '';
      return `${text
        .split('\n')
        .map((line) => `> ${line.trim()}`)
        .join('\n')}\n\n`;
    }
    case 'PRE': {
      const code = node.textContent ?? '';
      return `\`\`\`\n${code.replace(/\n$/, '')}\n\`\`\`\n\n`;
    }
    case 'HR':
      return '---\n\n';
    case 'TABLE':
      return `${tableToMarkdown(node)}\n\n`;
    case 'IMG':
    case 'VIDEO':
    case 'AUDIO':
    case 'A':
      return `${inline(node)}\n\n`;
    default:
      return Array.from(node.childNodes).map((child) => block(child)).join('');
  }
}

function tidy(markdown: string): string {
  return markdown
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function htmlToMarkdown(html: string): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(`<div id="md-root">${html}</div>`, 'text/html');
  const root = doc.getElementById('md-root');
  if (!root) return '';
  return tidy(Array.from(root.childNodes).map((child) => block(child)).join(''));
}

/** 单篇便笺 → Markdown（正文首行等于标题时不再重复） */
export function noteToMarkdown(note: { title: string; content: string }): string {
  let body = htmlToMarkdown(note.content);
  const title = (note.title ?? '').trim();
  if (title) {
    const firstLine = body.split('\n')[0]?.trim() ?? '';
    if (firstLine === title) body = body.slice(firstLine.length).replace(/^\n+/, '');
  }
  const head = title ? `# ${title}\n\n` : '';
  return `${head}${body}`.trim() + '\n';
}

export function downloadText(filename: string, text: string, mime = 'text/markdown;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function safeFileName(input: string, fallback = 'note'): string {
  const name = (input || '')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return name || fallback;
}
