import type { AttachmentRow, Env } from './types';

/**
 * 附件存储：
 * - 优先 R2（env.MEDIA）：图片 / 视频 / 任意文件，单文件上限 100MB（Workers 免费版请求体上限）
 * - 未绑定 R2 时降级到 D1（attachment_blobs）：单文件 ≤ 2MB，够存压缩后的照片，视频请启用 R2
 *
 * 元数据统一存 D1 的 attachments 表，storage 字段记录本体落在哪。
 */

export type StorageBackend = 'r2' | 'd1';

export interface AttachmentMeta {
  id: string;
  noteId: string | null;
  name: string;
  mime: string;
  size: number;
  storage: StorageBackend;
  createdAt: number;
}

export const R2_MAX_BYTES = 100 * 1024 * 1024;
export const D1_MAX_BYTES = 2 * 1024 * 1024;

/**
 * 只拦截「能在本站执行或渲染」的类型，其余一律放行：
 * exe、dmg、zip、7z、apk、psd、fcpxml、以及各种私有格式（MIME 未知 → octet-stream）都能存。
 *
 * 安全性由另外两层保证：
 * 1. 所有非媒体类型强制 `Content-Disposition: attachment`（浏览器只会下载，不会打开执行）
 * 2. 响应带 `X-Content-Type-Options: nosniff`，不会按内容嗅探成 HTML
 */
const BLOCKED_MIME_PATTERNS: RegExp[] = [
  /^text\/html$/,
  /^application\/xhtml(\+xml)?$/,
  /^image\/svg\+xml$/,
  /^application\/(x-)?javascript$/,
  /^text\/javascript$/,
  /^(application|text)\/xml$/,
  /^application\/x-shockwave-flash$/,
  /^application\/x-httpd-php$/,
];

export function isBlockedMime(mime: string): boolean {
  const normalized = normalizeMime(mime);
  return BLOCKED_MIME_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isAllowedMime(mime: string): boolean {
  return !isBlockedMime(mime);
}

export function normalizeMime(mime: string | null | undefined): string {
  const value = (mime ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return value || 'application/octet-stream';
}

export function backendOf(env: Env): StorageBackend {
  return env.MEDIA ? 'r2' : 'd1';
}

export function maxUploadBytes(env: Env): number {
  return backendOf(env) === 'r2' ? R2_MAX_BYTES : D1_MAX_BYTES;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function sanitizeFileName(name: string | null | undefined): string {
  const base = (name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return base || 'file';
}

function objectKey(id: string): string {
  return `attachments/${id}`;
}

export function toAttachmentMeta(row: AttachmentRow): AttachmentMeta {
  return {
    id: row.id,
    noteId: row.note_id,
    name: row.name,
    mime: row.mime,
    size: row.size,
    storage: row.storage === 'r2' ? 'r2' : 'd1',
    createdAt: row.created_at,
  };
}

/* ---------------------------------- 写入 ---------------------------------- */

export async function saveAttachment(
  env: Env,
  input: {
    noteId: string | null;
    name: string;
    mime: string;
    size: number;
    body: ReadableStream | ArrayBuffer;
  },
): Promise<AttachmentMeta> {
  const id = crypto.randomUUID();
  const storage = backendOf(env);
  const mime = normalizeMime(input.mime);
  const name = sanitizeFileName(input.name);
  const now = Date.now();

  if (storage === 'r2') {
    const bucket = env.MEDIA;
    if (!bucket) throw new Error('R2 未绑定');
    await bucket.put(objectKey(id), input.body instanceof ArrayBuffer ? new Uint8Array(input.body) : input.body, {
      httpMetadata: { contentType: mime },
    });
  } else {
    const buffer =
      input.body instanceof ArrayBuffer ? input.body : await new Response(input.body).arrayBuffer();
    await env.DB.prepare('INSERT INTO attachment_blobs (id, data) VALUES (?, ?)')
      .bind(id, new Uint8Array(buffer))
      .run();
  }

  await env.DB.prepare(
    'INSERT INTO attachments (id, note_id, name, mime, size, storage, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, input.noteId, name, mime, input.size, storage, now)
    .run();

  return { id, noteId: input.noteId, name, mime, size: input.size, storage, createdAt: now };
}

/* ---------------------------------- 读取 ---------------------------------- */

function parseRange(header: string | null): R2Range | undefined {
  if (!header) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return undefined;
  const startText = match[1] ?? '';
  const endText = match[2] ?? '';
  if (startText === '' && endText === '') return undefined;
  if (startText === '') return { suffix: Number(endText) };
  const offset = Number(startText);
  if (!Number.isFinite(offset)) return undefined;
  if (endText === '') return { offset };
  const end = Number(endText);
  if (!Number.isFinite(end) || end < offset) return undefined;
  return { offset, length: end - offset + 1 };
}

function contentDisposition(mime: string, name: string): string {
  const inline = /^(image|video|audio)\//.test(mime) || mime === 'application/pdf';
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encoded}`;
}

export async function getAttachmentRow(env: Env, id: string): Promise<AttachmentRow | null> {
  return env.DB.prepare('SELECT * FROM attachments WHERE id = ?').bind(id).first<AttachmentRow>();
}

/** D1 返回的 BLOB 在不同运行时可能是 ArrayBuffer / 视图 / number[]，统一成字节数组 */
function toBytes(value: unknown): Uint8Array | null {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  return null;
}

export async function attachmentResponse(env: Env, id: string, rangeHeader: string | null): Promise<Response> {
  const row = await getAttachmentRow(env, id);
  if (!row) return new Response('Not Found', { status: 404 });

  const headers = new Headers({
    'Content-Type': row.mime,
    'Cache-Control': 'private, max-age=604800',
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
    'Content-Disposition': contentDisposition(row.mime, row.name),
  });

  if (row.storage === 'r2') {
    const bucket = env.MEDIA;
    if (!bucket) return new Response('R2 未绑定', { status: 503 });
    const range = parseRange(rangeHeader);
    const object = await bucket.get(objectKey(row.id), range ? { range } : undefined);
    if (!object) return new Response('Not Found', { status: 404 });

    if (object.range) {
      const size = object.size;
      const offset = 'offset' in object.range && object.range.offset !== undefined
        ? object.range.offset
        : size - ('suffix' in object.range ? object.range.suffix : 0);
      const length = 'length' in object.range && object.range.length !== undefined
        ? object.range.length
        : size - offset;
      headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${size}`);
      headers.set('Content-Length', String(length));
      return new Response(object.body, { status: 206, headers });
    }

    headers.set('Content-Length', String(object.size));
    headers.set('ETag', object.httpEtag);
    return new Response(object.body, { headers });
  }

  const blob = await env.DB.prepare('SELECT data FROM attachment_blobs WHERE id = ?')
    .bind(id)
    .first<{ data: unknown }>();
  const bytes = blob ? toBytes(blob.data) : null;
  if (!bytes) return new Response('Not Found', { status: 404 });
  headers.set('Content-Length', String(bytes.byteLength));
  return new Response(bytes, { headers });
}

/* ---------------------------------- 删除 ---------------------------------- */

export async function deleteAttachment(env: Env, id: string): Promise<void> {
  const row = await getAttachmentRow(env, id);
  if (!row) return;
  if (row.storage === 'r2' && env.MEDIA) {
    await env.MEDIA.delete(objectKey(row.id));
  } else {
    await env.DB.prepare('DELETE FROM attachment_blobs WHERE id = ?').bind(row.id).run();
  }
  await env.DB.prepare('DELETE FROM attachments WHERE id = ?').bind(row.id).run();
}

export async function deleteAttachmentsOfNote(env: Env, noteId: string): Promise<number> {
  const rows = await env.DB.prepare('SELECT * FROM attachments WHERE note_id = ?')
    .bind(noteId)
    .all<AttachmentRow>();
  for (const row of rows.results) {
    await deleteAttachment(env, row.id);
  }
  return rows.results.length;
}

/** 从富文本 HTML 里提取被引用的附件 id */
export function extractAttachmentIds(html: string): Set<string> {
  const ids = new Set<string>();
  const pattern = /\/api\/attachments\/([0-9a-fA-F-]{36})/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    if (match[1]) ids.add(match[1]);
  }
  return ids;
}

/**
 * 清理「已从正文删掉」的附件。给 10 分钟宽限期，避免撤销/回退误删。
 */
export async function pruneUnreferencedAttachments(env: Env, noteId: string, html: string): Promise<number> {
  const referenced = extractAttachmentIds(html);
  const rows = await env.DB.prepare('SELECT * FROM attachments WHERE note_id = ?')
    .bind(noteId)
    .all<AttachmentRow>();
  const cutoff = Date.now() - 10 * 60_000;
  let removed = 0;
  for (const row of rows.results) {
    if (referenced.has(row.id) || row.created_at > cutoff) continue;
    await deleteAttachment(env, row.id);
    removed += 1;
  }
  return removed;
}

/** 全库清理：扫描所有便笺正文，删掉没被任何便笺引用的附件（默认只删 1 小时前的） */
export async function pruneOrphanAttachments(env: Env, graceMinutes = 60): Promise<number> {
  const notes = await env.DB.prepare('SELECT content FROM notes').all<{ content: string }>();
  const referenced = new Set<string>();
  for (const row of notes.results) {
    for (const id of extractAttachmentIds(row.content)) referenced.add(id);
  }

  const rows = await env.DB.prepare('SELECT * FROM attachments').all<AttachmentRow>();
  const cutoff = Date.now() - graceMinutes * 60_000;
  let removed = 0;
  for (const row of rows.results) {
    if (referenced.has(row.id) || row.created_at > cutoff) continue;
    await deleteAttachment(env, row.id);
    removed += 1;
  }
  return removed;
}
