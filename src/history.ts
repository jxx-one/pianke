import type { Env, Note, NoteRow } from './types';
import { htmlToText, toNote } from './db';
import { loadSettings } from './settings';

/** 笔记版本历史：自动存档 + 手动快照 + 恢复 */

export interface VersionMeta {
  id: string;
  noteId: string;
  title: string;
  preview: string;
  reason: string;
  createdAt: number;
}

export interface Version extends VersionMeta {
  content: string;
  color: string;
}

interface VersionRow {
  id: string;
  note_id: string;
  title: string;
  content: string;
  color: string;
  reason: string;
  created_at: number;
}

function toMeta(row: VersionRow): VersionMeta {
  const text = htmlToText(row.content).replace(/\s+/g, ' ').trim();
  return {
    id: row.id,
    noteId: row.note_id,
    title: row.title,
    preview: text.length > 120 ? `${text.slice(0, 120)}…` : text,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

export async function createSnapshot(env: Env, note: Note, reason = 'auto'): Promise<VersionMeta> {
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    'INSERT INTO note_versions (id, note_id, title, content, color, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, note.id, note.title, note.content, note.color, reason, now)
    .run();
  await pruneVersions(env, note.id);
  return {
    id,
    noteId: note.id,
    title: note.title,
    preview: htmlToText(note.content).slice(0, 120),
    reason,
    createdAt: now,
  };
}

/** 按设置的间隔自动存档：只在距上次快照超过间隔且内容有变化时写入 */
export async function maybeSnapshot(env: Env, note: Note): Promise<boolean> {
  const settings = await loadSettings(env);
  const intervalMs = settings.historyIntervalMinutes * 60_000;

  const latest = await env.DB.prepare(
    'SELECT id, content, created_at FROM note_versions WHERE note_id = ? ORDER BY created_at DESC LIMIT 1',
  )
    .bind(note.id)
    .first<{ id: string; content: string; created_at: number }>();

  if (latest) {
    if (latest.content === note.content) return false;
    if (intervalMs > 0 && Date.now() - latest.created_at < intervalMs) return false;
  }

  await createSnapshot(env, note, 'auto');
  return true;
}

export async function listVersions(env: Env, noteId: string, limit = 100): Promise<VersionMeta[]> {
  const rows = await env.DB.prepare(
    'SELECT * FROM note_versions WHERE note_id = ? ORDER BY created_at DESC LIMIT ?',
  )
    .bind(noteId, Math.min(Math.max(limit, 1), 200))
    .all<VersionRow>();
  return rows.results.map(toMeta);
}

export async function getVersion(env: Env, id: string): Promise<Version | null> {
  const row = await env.DB.prepare('SELECT * FROM note_versions WHERE id = ?').bind(id).first<VersionRow>();
  if (!row) return null;
  return { ...toMeta(row), content: row.content, color: row.color };
}

export async function pruneVersions(env: Env, noteId: string): Promise<number> {
  const settings = await loadSettings(env);
  const keep = settings.historyRetention;
  const result = await env.DB.prepare(
    `DELETE FROM note_versions
     WHERE note_id = ? AND id NOT IN (
       SELECT id FROM note_versions WHERE note_id = ? ORDER BY created_at DESC LIMIT ?
     )`,
  )
    .bind(noteId, noteId, keep)
    .run();
  return result.meta.changes ?? 0;
}

export async function deleteVersion(env: Env, id: string): Promise<boolean> {
  const result = await env.DB.prepare('DELETE FROM note_versions WHERE id = ?').bind(id).run();
  return (result.meta.changes ?? 0) > 0;
}

/** 恢复到某个版本：先给当前内容存档，再覆盖正文 */
export async function restoreVersion(env: Env, note: Note, versionId: string): Promise<Note | null> {
  const version = await getVersion(env, versionId);
  if (!version || version.noteId !== note.id) return null;

  await createSnapshot(env, note, 'before-restore');

  await env.DB.prepare('UPDATE notes SET title = ?, content = ?, color = ?, updated_at = ? WHERE id = ?')
    .bind(version.title, version.content, version.color, Date.now(), note.id)
    .run();

  const row = await env.DB.prepare('SELECT * FROM notes WHERE id = ?').bind(note.id).first<NoteRow>();
  return row ? toNote(row) : null;
}
