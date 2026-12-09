import type { Env, NoteRow } from './types';
import { verifyPassword, createPasswordRecord, timingSafeEqualString } from './auth';
import { loadSettings } from './settings';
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

/** 短码字符集：去掉容易看混的 0/O/o、1/l/I */
const TOKEN_CHARSET = 'abcdefghijkmnpqrstuvwxyz23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function randomShareToken(length: number): string {
  const size = Math.min(Math.max(length, 3), 15);
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  let token = '';
  for (let i = 0; i < size; i += 1) token += TOKEN_CHARSET[(bytes[i] as number) % TOKEN_CHARSET.length];
  return token;
}

export async function createShare(
  env: Env,
  noteId: string,
  options: { password?: string; expiresInDays?: number; tokenLength?: number } = {},
): Promise<ShareInfo | null> {
  const note = await env.DB.prepare('SELECT * FROM notes WHERE id = ?').bind(noteId).first<NoteRow>();
  if (!note) return null;

  const settings = await loadSettings(env);
  const tokenLength = options.tokenLength ?? settings.shareTokenLength;
  const id = crypto.randomUUID();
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

  // 短码可能撞车（尤其 3–5 位），冲突就换一个重试
  let token = '';
  let inserted = false;
  for (let attempt = 0; attempt < 8 && !inserted; attempt += 1) {
    token = randomShareToken(tokenLength);
    try {
      await env.DB.prepare(
        `INSERT INTO shares (id, token, note_id, password_salt, password_hash, expires_at, revoked, views, created_at, last_viewed_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, NULL)`,
      )
        .bind(crypto.randomUUID(), token, noteId, salt, hash, expiresAt, now)
        .run();
      inserted = true;
    } catch (error) {
      if (!/UNIQUE|constraint/i.test(String(error))) throw error;
    }
  }

  if (!inserted) throw new Error('生成分享短码失败，请重试或把短码长度调大');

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
  options: { skipPasswordCheck?: boolean } = {},
): Promise<OpenShareResult> {
  const share = await env.DB.prepare('SELECT * FROM shares WHERE token = ?').bind(token).first<ShareRow>();
  if (!share) return { status: 'not_found' };
  if (share.revoked === 1) return { status: 'revoked' };
  if (share.expires_at && share.expires_at <= Date.now()) return { status: 'expired' };

  const noteRow = await env.DB.prepare('SELECT * FROM notes WHERE id = ?').bind(share.note_id).first<NoteRow>();
  if (!noteRow) return { status: 'not_found' };

  if (share.password_hash && share.password_salt && !options.skipPasswordCheck) {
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

/* ------------------------- 分享页的附件访问凭证 ------------------------- */
/**
 * 口令分享解锁成功后发一枚短期 Cookie，只作用于该分享的路径，
 * 这样分享页里的图片/视频/附件（走 /api/public/shares/:token/attachments/:id）
 * 就能像登录态一样被读取，而不需要把附件接口整体放开。
 */
const SHARE_COOKIE_TTL_SECONDS = 2 * 60 * 60;
const shareEncoder = new TextEncoder();

function toBase64UrlBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] as number);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmacText(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    shareEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, shareEncoder.encode(message));
  return toBase64UrlBytes(new Uint8Array(signature));
}

async function tokenDigest(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', shareEncoder.encode(token));
  return [...new Uint8Array(digest)].slice(0, 4).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function shareGateCookieName(token: string): Promise<string> {
  return `share_${await tokenDigest(token)}`;
}

export async function issueShareGate(env: Env, token: string): Promise<{ name: string; header: string; maxAge: number }> {
  const expiresAt = Math.floor(Date.now() / 1000) + SHARE_COOKIE_TTL_SECONDS;
  const signature = await hmacText(env.SESSION_SECRET, `share:${token}:${expiresAt}`);
  const name = await shareGateCookieName(token);
  const header = `${name}=${expiresAt}.${signature}; Path=/api/public/shares/${token}; HttpOnly; SameSite=Lax; Max-Age=${SHARE_COOKIE_TTL_SECONDS}`;
  return { name, header, maxAge: SHARE_COOKIE_TTL_SECONDS };
}

export async function verifyShareGate(env: Env, token: string, cookieValue: string | null): Promise<boolean> {
  if (!cookieValue) return false;
  const [expText, signature] = cookieValue.split('.');
  const expiresAt = Number(expText);
  if (!Number.isFinite(expiresAt) || expiresAt * 1000 < Date.now()) return false;
  const expected = await hmacText(env.SESSION_SECRET, `share:${token}:${expiresAt}`);
  return timingSafeEqualString(signature ?? '', expected);
}

/** 按 token 取一行分享记录（不做状态判断，调用方自己判断） */
export async function getShareByToken(env: Env, token: string): Promise<ShareRow | null> {
  return env.DB.prepare('SELECT * FROM shares WHERE token = ?').bind(token).first<ShareRow>();
}



