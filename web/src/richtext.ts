/**
 * 便笺的富文本层：所见即所得（contenteditable），不涉及任何 Markdown 语法。
 * 这里的职责是：白名单清洗、格式命令、附件插入、图片压缩。
 */

type AttachmentUrl = string;

const DROP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'LINK',
  'META',
  'NOSCRIPT',
  'TEMPLATE',
  'FORM',
  'INPUT',
  'BUTTON',
  'TEXTAREA',
  'SELECT',
  'SVG',
  'MATH',
]);

/** 允许保留的标签 → 允许保留的属性 */
const ALLOWED: Record<string, string[]> = {
  B: [],
  STRONG: [],
  I: [],
  EM: [],
  U: [],
  S: [],
  STRIKE: [],
  DEL: [],
  BR: [],
  DIV: [],
  P: [],
  SPAN: [],
  UL: [],
  OL: [],
  LI: [],
  BLOCKQUOTE: [],
  PRE: [],
  CODE: [],
  H1: [],
  H2: [],
  H3: [],
  HR: [],
  TABLE: [],
  THEAD: [],
  TBODY: [],
  TR: [],
  TD: [],
  TH: [],
  IMG: [],
  VIDEO: [],
  AUDIO: [],
  A: ['href', 'target', 'rel', 'class', 'download', 'title'],
};

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function attachmentUrl(value: string | null): AttachmentUrl | null {
  if (!value) return null;
  const trimmed = value.trim();
  return /^\/api\/attachments\/[0-9a-f-]{36}$/i.test(trimmed) ? trimmed : null;
}

function safeImageSrc(value: string | null): string | null {
  const local = attachmentUrl(value);
  if (local) return local;
  const trimmed = value?.trim() ?? '';
  return /^data:image\/(png|jpeg|webp|gif|avif);base64,/i.test(trimmed) ? trimmed : null;
}

function safeLinkHref(value: string | null): string | null {
  const local = attachmentUrl(value);
  if (local) return local;
  const trimmed = value?.trim() ?? '';
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
  return null;
}

/** 允许设置 text-align 的块级标签 */
const ALIGN_TAGS = new Set(['DIV', 'P', 'H1', 'H2', 'H3', 'H4', 'BLOCKQUOTE', 'LI', 'TD', 'TH']);
const ALIGN_PATTERN = /^(left|center|right|justify)$/;
const SIZE_PATTERN = /^\d{1,4}(\.\d+)?(px|%)$/;

function readAlign(element: HTMLElement): string | null {
  const inline = element.style?.textAlign;
  if (inline && ALIGN_PATTERN.test(inline)) return inline;
  const attr = element.getAttribute('align');
  return attr && ALIGN_PATTERN.test(attr) ? attr : null;
}

/** 表格单元格的宽/高（拖拽调列宽、行高后要能存下来） */
function readBoxSize(element: HTMLElement, property: 'width' | 'height'): string | null {
  const inline = element.style?.[property];
  return inline && SIZE_PATTERN.test(inline) ? inline : null;
}

function copyNodes(from: Node, to: Node): void {
  for (const child of Array.from(from.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      to.appendChild(document.createTextNode(child.nodeValue ?? ''));
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;

    const el = child as HTMLElement;
    const tag = el.tagName.toUpperCase();
    if (DROP_TAGS.has(tag)) continue;

    if (tag === 'IMG') {
      const src = safeImageSrc(el.getAttribute('src'));
      if (!src) continue;
      const img = document.createElement('img');
      img.setAttribute('src', src);
      img.setAttribute('alt', el.getAttribute('alt') ?? '');
      img.setAttribute('loading', 'lazy');
      to.appendChild(img);
      continue;
    }

    if (tag === 'VIDEO' || tag === 'AUDIO') {
      const src = attachmentUrl(el.getAttribute('src'));
      if (!src) continue;
      const media = document.createElement(tag.toLowerCase()) as HTMLMediaElement;
      media.setAttribute('src', src);
      media.controls = true;
      media.preload = 'metadata';
      if (tag === 'VIDEO') media.setAttribute('playsinline', '');
      to.appendChild(media);
      continue;
    }

    if (!(tag in ALLOWED)) {
      // 未知标签：剥壳留内容（例如 <h4>、<font>）
      copyNodes(el, to);
      continue;
    }

    const clean = document.createElement(tag.toLowerCase());
    for (const attr of ALLOWED[tag] ?? []) {
      const value = el.getAttribute(attr);
      if (value !== null) clean.setAttribute(attr, value);
    }

    // 只保留 text-align（以及表格单元格的宽高），杜绝其它内联样式
    if (ALIGN_TAGS.has(tag)) {
      const styles: string[] = [];
      const align = readAlign(el);
      if (align) styles.push(`text-align: ${align}`);
      if (tag === 'TD' || tag === 'TH') {
        const width = readBoxSize(el, 'width');
        if (width) styles.push(`width: ${width}`);
        const height = readBoxSize(el, 'height');
        if (height) styles.push(`height: ${height}`);
      }
      if (styles.length > 0) clean.setAttribute('style', styles.join('; '));
    }

    if (tag === 'A') {
      const href = safeLinkHref(clean.getAttribute('href'));
      if (!href) {
        copyNodes(el, to);
        continue;
      }
      clean.setAttribute('href', href);
      if (/^https?:/i.test(href)) {
        clean.setAttribute('target', '_blank');
        clean.setAttribute('rel', 'noopener noreferrer');
      }
      const className = clean.getAttribute('class');
      if (className !== 'file-chip') clean.removeAttribute('class');
    }

    copyNodes(el, clean);
    to.appendChild(clean);
  }
}

/** 白名单清洗：用于粘贴、载入、保存前 */
export function sanitizeHtml(html: string): string {
  if (!html) return '';
  const parsed = new DOMParser().parseFromString(`<div id="rt-root">${html}</div>`, 'text/html');
  const source = parsed.getElementById('rt-root');
  const out = document.createElement('div');
  if (source) copyNodes(source, out);
  return out.innerHTML;
}

export function textContentOf(html: string): string {
  if (!html) return '';
  const holder = document.createElement('div');
  holder.innerHTML = html;
  return (holder.textContent ?? '').replace(/\u00a0/g, ' ');
}

/** 只有空白 / 空标签时视为空便笺，保存成空字符串以便显示占位符 */
export function isEmptyContent(html: string): boolean {
  if (!html) return true;
  const holder = document.createElement('div');
  holder.innerHTML = html;
  if (holder.querySelector('img, video, audio')) return false;
  return textContentOf(html).trim() === '';
}

/* --------------------------------- 格式命令 -------------------------------- */

export function execFormat(command: string, value?: string): void {
  document.execCommand(command, false, value);
}

export function isFormatActive(command: string): boolean {
  try {
    return document.queryCommandState(command);
  } catch {
    return false;
  }
}

/** 在光标处插入一段 HTML，并在后面留一行可继续输入的位置 */
export function insertBlock(html: string): void {
  const appended = `${html}<div><br></div>`;
  const ok = document.execCommand('insertHTML', false, appended);
  if (ok) return;

  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range) return;
  range.deleteContents();
  range.insertNode(range.createContextualFragment(appended));
  selection?.collapseToEnd();
}

/* ---------------------------------- 附件 ---------------------------------- */

export type FileKind = 'image' | 'video' | 'audio' | 'file';

export function fileKind(mime: string): FileKind {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'file';
}

function formatFileSize(bytes: number | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return ` · ${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return ` · ${Math.round(bytes / 1024)} KB`;
  return ` · ${bytes} B`;
}

export function buildEmbedHtml(attachment: {
  url: string;
  mime: string;
  name: string;
  size?: number;
}): string {
  const kind = fileKind(attachment.mime);
  const name = escapeHtml(attachment.name);
  if (kind === 'image') {
    return `<img src="${attachment.url}" alt="${name}">`;
  }
  if (kind === 'video') {
    return `<video src="${attachment.url}" controls preload="metadata" playsinline></video>`;
  }
  if (kind === 'audio') {
    return `<audio src="${attachment.url}" controls preload="metadata"></audio>`;
  }
  // 其它任意文件（exe / 压缩包 / 私有格式…）都以文件卡片展示，点击即下载
  return `<a class="file-chip" href="${attachment.url}" target="_blank" rel="noopener" download title="点击下载">${name}${formatFileSize(attachment.size)}</a>`;
}

/**
 * 图片上传前压缩：长边 ≤ 1600，转 WebP，体积通常降到原来的 1/5。
 * 视频与其它文件原样上传。
 */
export async function compressImage(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.type === 'image/svg+xml') {
    return file;
  }
  if (file.size < 250 * 1024) return file;

  try {
    const bitmap = await createImageBitmap(file);
    const maxSide = 1600;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.82));
    if (!blob || blob.size >= file.size) return file;
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
    return new File([blob], `${baseName}.webp`, { type: 'image/webp' });
  } catch {
    return file;
  }
}



/* ------------------------------ 表格支持 ------------------------------ */

export function escapeTableCell(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 生成一个 rows × cols 的空表格（首行为表头） */
export function buildTableHtml(rows: number, cols: number): string {
  const r = Math.max(1, Math.min(rows, 30));
  const c = Math.max(1, Math.min(cols, 12));
  const head = `<tr>${Array.from({ length: c }, (_, i) => `<th>列 ${i + 1}</th>`).join('')}</tr>`;
  const body = Array.from(
    { length: Math.max(0, r - 1) },
    () => `<tr>${Array.from({ length: c }, () => '<td><br></td>').join('')}</tr>`,
  ).join('');
  return `<table><tbody>${head}${body}</tbody></table>`;
}

/**
 * 把 Markdown 表格文本转成 HTML 表格；不是表格就返回 null。
 * 例：
 *   | 姓名 | 年龄 |
 *   | --- | --- |
 *   | 张三 | 18 |
 */
export function markdownTableToHtml(text: string): string | null {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line.includes('|'));

  if (lines.length < 2) return null;

  const isSeparator = (line: string): boolean => /^\|?[\s:-]*-[\s:|-]*$/.test(line) && /-/.test(line);
  const splitRow = (line: string): string[] =>
    line
      .replace(/^\s*\|/, '')
      .replace(/\|\s*$/, '')
      .split('|')
      .map((cell) => cell.trim());

  const headRow = splitRow(lines[0] ?? '');
  if (headRow.length < 2) return null;

  // 必须带分隔行（|---|）才认，避免把普通含竖线的文本误判成表格
  if (!isSeparator(lines[1] ?? '')) return null;

  const rows = lines.slice(2).map(splitRow);
  const cols = Math.max(headRow.length, ...rows.map((row) => row.length));

  const head = `<tr>${Array.from({ length: cols }, (_, i) => `<th>${escapeTableCell(headRow[i] ?? '')}</th>`).join('')}</tr>`;
  const body = rows
    .map(
      (row) =>
        `<tr>${Array.from({ length: cols }, (_, i) => `<td>${escapeTableCell(row[i] ?? '')}</td>`).join('')}</tr>`,
    )
    .join('');

  return `<table><tbody>${head}${body}</tbody></table>`;
}


