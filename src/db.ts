import type { Note, NoteRow, NoteSummary, PasswordRecordRow } from './types';

/* ------------------------------ HTML → 纯文本 ------------------------------ */

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&amp;/g, '&');
}

/** 富文本 HTML 转纯文本：块级标签换算行，其余标签剥掉 */
export function htmlToText(html: string): string {
  if (!html) return '';
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(div|p|li|h[1-6]|blockquote|pre|tr|td)>/gi, '\n')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** 便笺没有独立标题：取正文第一行作为列表里的标题 */
export function deriveTitle(html: string): string {
  const firstLine = htmlToText(html).split('\n').map((line) => line.trim()).find(Boolean) ?? '';
  return firstLine.slice(0, 120);
}

/* --------------------------------- 行 → 对象 -------------------------------- */

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((t): t is string => typeof t === 'string' && t.length > 0).slice(0, 20);
    }
  } catch {
    /* 兼容历史脏数据：按分隔符兜底 */
    return raw
      .split(/[,，\s]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 20);
  }
  return [];
}

/** 规范化前端传入的标签：去空、去重、限长 */
export function normalizeTags(input: unknown): string[] {
  const source = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[,，\s]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of source) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().replace(/^#/, '').slice(0, 32);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

function makeExcerpt(content: string): string {
  const text = htmlToText(content).trim();
  if (!text) return '';
  // 便笺没有独立标题：第一行当标题，摘要只放后面的内容，避免列表里重复
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const rest = lines.slice(1).join(' ').trim();
  return rest.length > 160 ? `${rest.slice(0, 160)}…` : rest;
}

export function toNote(row: NoteRow): Note {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    tags: parseTags(row.tags),
    color: row.color || 'gray',
    titleMode: row.title_mode === 'custom' ? 'custom' : 'auto',
    pinned: row.pinned === 1,
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toSummary(row: NoteRow): NoteSummary {
  return {
    id: row.id,
    title: row.title,
    excerpt: makeExcerpt(row.content),
    tags: parseTags(row.tags),
    color: row.color || 'gray',
    titleMode: row.title_mode === 'custom' ? 'custom' : 'auto',
    pinned: row.pinned === 1,
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/* ---------------------------------- 设置 ---------------------------------- */

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function setSetting(db: D1Database, key: string, value: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, value, Date.now())
    .run();
}

export async function loadPasswordRecord(db: D1Database): Promise<{ salt: string; hash: string } | null> {
  const rows = await db
    .prepare("SELECT key, value FROM settings WHERE key IN ('password_salt', 'password_hash')")
    .all<PasswordRecordRow>();
  const map = new Map(rows.results.map((r) => [r.key, r.value]));
  const salt = map.get('password_salt');
  const hash = map.get('password_hash');
  return salt && hash ? { salt, hash } : null;
}

export async function savePasswordRecord(db: D1Database, record: { salt: string; hash: string }): Promise<void> {
  await setSetting(db, 'password_salt', record.salt);
  await setSetting(db, 'password_hash', record.hash);
}

export async function hasPassword(db: D1Database): Promise<boolean> {
  const hash = await getSetting(db, 'password_hash');
  return Boolean(hash);
}

export async function getUsername(db: D1Database): Promise<string | null> {
  return getSetting(db, 'username');
}

/* ---------------------------------- 笔记 ---------------------------------- */

export interface ListOptions {
  query?: string;
  archived?: boolean;
  limit?: number;
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (m) => `\\${m}`);
}

export async function listNotes(db: D1Database, options: ListOptions = {}): Promise<NoteSummary[]> {
  const where: string[] = ['archived = ?'];
  const bindings: unknown[] = [options.archived ? 1 : 0];

  const query = options.query?.trim();
  if (query) {
    where.push("(title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')");
    const pattern = `%${escapeLike(query)}%`;
    bindings.push(pattern, pattern);
  }

  const limit = Math.min(Math.max(options.limit ?? 300, 1), 500);
  const sql = `SELECT * FROM notes WHERE ${where.join(' AND ')}
               ORDER BY pinned DESC, updated_at DESC LIMIT ?`;
  const rows = await db
    .prepare(sql)
    .bind(...bindings, limit)
    .all<NoteRow>();
  return rows.results.map(toSummary);
}

export async function getNote(db: D1Database, id: string): Promise<Note | null> {
  const row = await db.prepare('SELECT * FROM notes WHERE id = ?').bind(id).first<NoteRow>();
  return row ? toNote(row) : null;
}

export interface NotePatch {
  title?: string;
  titleMode?: 'auto' | 'custom';
  content?: string;
  tags?: string[];
  color?: string;
  pinned?: boolean;
  archived?: boolean;
}

export async function createNote(db: D1Database, patch: NotePatch = {}): Promise<Note> {
  const now = Date.now();
  const id = crypto.randomUUID();
  const content = patch.content ?? '';
  const note: NoteRow = {
    id,
    title: (patch.title ?? deriveTitle(content)).slice(0, 300),
    content,
    tags: JSON.stringify(normalizeTags(patch.tags)),
    color: patch.color ?? 'gray',
    title_mode: patch.titleMode === 'custom' ? 'custom' : 'auto',
    pinned: patch.pinned ? 1 : 0,
    archived: patch.archived ? 1 : 0,
    created_at: now,
    updated_at: now,
  };
  await db
    .prepare(
      `INSERT INTO notes (id, title, content, tags, color, title_mode, pinned, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      note.id,
      note.title,
      note.content,
      note.tags,
      note.color,
      note.title_mode ?? 'auto',
      note.pinned,
      note.archived,
      note.created_at,
      note.updated_at,
    )
    .run();
  return toNote(note);
}

export async function updateNote(db: D1Database, id: string, patch: NotePatch): Promise<Note | null> {
  const sets: string[] = [];
  const bindings: unknown[] = [];

  if (patch.title !== undefined) {
    sets.push('title = ?');
    bindings.push(patch.title.slice(0, 300));
  }
  if (patch.titleMode !== undefined) {
    sets.push('title_mode = ?');
    bindings.push(patch.titleMode);
  }
  if (patch.content !== undefined) {
    sets.push('content = ?');
    bindings.push(patch.content);
  }
  if (patch.tags !== undefined) {
    sets.push('tags = ?');
    bindings.push(JSON.stringify(normalizeTags(patch.tags)));
  }
  if (patch.color !== undefined) {
    sets.push('color = ?');
    bindings.push(patch.color);
  }
  if (patch.pinned !== undefined) {
    sets.push('pinned = ?');
    bindings.push(patch.pinned ? 1 : 0);
  }
  if (patch.archived !== undefined) {
    sets.push('archived = ?');
    bindings.push(patch.archived ? 1 : 0);
  }

  sets.push('updated_at = ?');
  bindings.push(Date.now());

  await db
    .prepare(`UPDATE notes SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...bindings, id)
    .run();

  return getNote(db, id);
}

/**
 * 把全部便笺（含归档）统一换成同一个颜色，返回真正被改动的条数。
 * 只动 color：不改 updated_at，列表仍按原来的编辑时间排序，内容与版本历史都不受影响。
 */
export async function setAllNoteColors(db: D1Database, color: string): Promise<number> {
  const result = await db
    .prepare('UPDATE notes SET color = ? WHERE color IS NULL OR color <> ?')
    .bind(color, color)
    .run();
  return result.meta.changes ?? 0;
}

export async function deleteNote(db: D1Database, id: string): Promise<boolean> {
  const result = await db.prepare('DELETE FROM notes WHERE id = ?').bind(id).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function exportAllNotes(db: D1Database): Promise<Note[]> {
  const rows = await db.prepare('SELECT * FROM notes ORDER BY updated_at DESC').all<NoteRow>();
  return rows.results.map(toNote);
}

/* ---------------------------------- 限流 ---------------------------------- */

export async function recentFailedAttempts(db: D1Database, ip: string, windowMs = 15 * 60_000): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?')
    .bind(ip, Date.now() - windowMs)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function recordFailedAttempt(db: D1Database, ip: string): Promise<void> {
  const now = Date.now();
  await db.batch([
    db.prepare('INSERT INTO login_attempts (ip, at) VALUES (?, ?)').bind(ip, now),
    db.prepare('DELETE FROM login_attempts WHERE at < ?').bind(now - 24 * 60 * 60_000),
  ]);
}

export async function clearFailedAttempts(db: D1Database, ip: string): Promise<void> {
  await db.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
}
