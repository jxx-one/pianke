import type { Env, NoteRow } from './types';
import { verifyPassword, createPasswordRecord } from './auth';
import { randomToken } from './seal';
import { toNote } from './db';
import type { Note } from './types';

/** 分享链接：公开访问、可选口令、可设有效期 */

export interface ShareRow {
  id: string;
  token: string;
  note_id: string;
  password_salt: string | null;
  password_hash: string | null;
  expires_at: number | null;
  revoked: number;
  views: number;
  created_at: number;
  last_viewed_at: number | null;
}

export interface ShareInfo {
  id: string;
  token: string;
  noteId: string;
  noteTitle: string;
  hasPassword: boolean;
  expiresAt: number | null;
  revoked: boolean;
  views: number;
  createdAt: number;
  lastViewedAt: number | null;
}

function toInfo(row: ShareRow, noteTitle: string): ShareInfo {
  return {
    id: row.id,
    token: row.token,
    noteId: row.note_id,
    noteTitle,
    hasPassword: Boolean(row.password_hash),
    expiresAt: row.expires_at,
    revoked: row.revoked === 1,
    views: row.views,
    createdAt: row.created_at,
    lastViewedAt: row.last_viewed_at,
  };
}

export async function createShare(
  env: Env,
  noteId: string,
  options: { password?: string; expiresInDays?: number } = {},
): Promise<ShareInfo | null> {
  const note = await env.DB.prepare('SELECT * FROM notes WHERE id = ?').bind(noteId).first<NoteRow>();
  if (!note) return null;

  const id = crypto.randomUUID();
  const token = randomToken(18);
  const now = Date.now();
  const days = options.expiresInDays ?? 0;
  const expiresAt = days > 0 ? now + days * 86_400_000 : null;

  let salt: string | null = null;
  let hash: string | null = null;
  if (options.password && options.password.length > 0) {
    const record = await createPasswordRecord(options.password, env.SESSION_SECRET);
    salt = record.salt;
    hash = record.hash;
  }

  await env.DB.prepare(
    `INSERT INTO shares (id, token, note_id, password_salt, password_hash, expires_at, revoked, views, created_at, last_viewed_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, NULL)`,
  )
    .bind(id, token, noteId, salt, hash, expiresAt, now)
    .run();

  return {
    id,
    token,
    noteId,
    noteTitle: note.title,
    hasPassword: Boolean(hash),
    expiresAt,
    revoked: false,
    views: 0,
    createdAt: now,
    lastViewedAt: null,
  };
}

export async function listShares(env: Env): Promise<ShareInfo[]> {
  const rows = await env.DB.prepare(
    'SELECT shares.*, notes.title AS note_title FROM shares LEFT JOIN notes ON notes.id = shares.note_id ORDER BY shares.created_at DESC',
  ).all<ShareRow & { note_title: string | null }>();
  return rows.results.map((row) => toInfo(row, row.note_title ?? '（便笺已删除）'));
}

export async function revokeShare(env: Env, id: string): Promise<boolean> {
  const result = await env.DB.prepare('UPDATE shares SET revoked = 1 WHERE id = ?').bind(id).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function deleteShare(env: Env, id: string): Promise<boolean> {
  const result = await env.DB.prepare('DELETE FROM shares WHERE id = ?').bind(id).run();
  return (result.meta.changes ?? 0) > 0;
}

export type OpenShareStatus =
  | 'ok'
  | 'not_found'
  | 'expired'
  | 'revoked'
  | 'password_required'
  | 'invalid_password';

export interface OpenShareResult {
  status: OpenShareStatus;
  note?: Note;
  share?: ShareRow;
}

/** 公开访问：校验状态、口令，成功时返回便笺并累加浏览量 */
export async function openShare(
  env: Env,
  token: string,
  password?: string,
): Promise<OpenShareResult> {
  const share = await env.DB.prepare('SELECT * FROM shares WHERE token = ?').bind(token).first<ShareRow>();
  if (!share) return { status: 'not_found' };
  if (share.revoked === 1) return { status: 'revoked' };
  if (share.expires_at && share.expires_at <= Date.now()) return { status: 'expired' };

  const noteRow = await env.DB.prepare('SELECT * FROM notes WHERE id = ?').bind(share.note_id).first<NoteRow>();
  if (!noteRow) return { status: 'not_found' };

  if (share.password_hash && share.password_salt) {
    if (!password) return { status: 'password_required' };
    const ok = await verifyPassword(
      password,
      { salt: share.password_salt, hash: share.password_hash },
      env.SESSION_SECRET,
    );
    if (!ok) return { status: 'invalid_password' };
  }

  await env.DB.prepare('UPDATE shares SET views = views + 1, last_viewed_at = ? WHERE id = ?')
    .bind(Date.now(), share.id)
    .run();

  return { status: 'ok', note: toNote(noteRow), share };
}
