import { Hono } from 'hono';
import type { Context } from 'hono';
import * as auth from './auth';
import * as db from './db';
import * as history from './history';
import * as shares from './shares';
import {
  attachmentResponse,
  deleteAttachment,
  deleteAttachmentsOfNote,
  formatBytes,
  isAllowedMime,
  maxUploadBytes,
  normalizeMime,
  pruneOrphanAttachments,
  pruneUnreferencedAttachments,
  saveAttachment,
  extractAttachmentIds,
  getAttachmentRow,
} from './attachments';
import { loadSettings, normalizeNoteColor, saveSettings, type SettingsPatch } from './settings';
import {
  MAX_BACKGROUND_BYTES,
  backgroundInfo,
  backgroundResponse,
  isAllowedBackgroundMime,
  isBackgroundTarget,
  normalizeImageMime,
  removeBackground,
  saveBackground,
} from './backgrounds';
import { handleScheduled, runBackup } from './backup';
import { exportPayload, importNotes } from './import-export';
import type { Env } from './types';

export const APP_VERSION = '0.1.0';
export const MAX_CONTENT_LENGTH = 500_000;
export const NOTE_COLORS = ['yellow', 'green', 'pink', 'purple', 'blue', 'gray'] as const;

const api = new Hono<{ Bindings: Env }>();

/* --------------------------------- 小工具 --------------------------------- */

function clientIp(c: Context<{ Bindings: Env }>): string {
  return c.req.header('CF-Connecting-IP') ?? c.req.header('X-Real-IP') ?? 'unknown';
}

function isHttps(c: Context<{ Bindings: Env }>): boolean {
  return new URL(c.req.url).protocol === 'https:';
}

async function readJson(c: Context<{ Bindings: Env }>): Promise<Record<string, unknown> | null> {
  try {
    const body = (await c.req.json()) as unknown;
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readString(body: Record<string, unknown> | null, key: string): string {
  const value = body?.[key];
  return typeof value === 'string' ? value : '';
}

function readNumber(body: Record<string, unknown> | null, key: string): number | undefined {
  const value = body?.[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

/** 账号统一按去空格 + 小写比较，允许中文 */
export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

const USERNAME_PATTERN = /^[\p{L}\p{N}_.\-@]{2,32}$/u;

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** 颜色可以是 6 个预设色名，也可以是自定义 #rrggbb */
function readColor(body: Record<string, unknown> | null): string | undefined {
  const value = body?.color;
  if (typeof value !== 'string') return undefined;
  if ((NOTE_COLORS as readonly string[]).includes(value)) return value;
  return HEX_COLOR.test(value) ? value.toLowerCase() : undefined;
}

const PROTECTED_PREFIXES = ['/export', '/import', '/password', '/notes', '/attachments', '/settings', '/shares', '/backup'];

function isProtectedPath(path: string): boolean {
  const p = path.replace(/^\/api(?=\/|$)/, '');
  return PROTECTED_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 登录保持时长（秒）：由设置里的 sessionDays 决定，默认 7 天 */
async function sessionTtlSeconds(env: Env): Promise<number> {
  const settings = await loadSettings(env);
  const days = Math.min(Math.max(settings.sessionDays || 7, 1), 365);
  return days * 86_400;
}

/** 签发会话并写 Cookie（保持天数取自设置） */
async function startSession(c: Context<{ Bindings: Env }>): Promise<void> {
  const ttl = await sessionTtlSeconds(c.env);
  const token = await auth.issueSessionToken(c.env, ttl);
  c.header('Set-Cookie', auth.buildSessionCookie(token, isHttps(c), ttl));
}

/* --------------------------------- 中间件 --------------------------------- */

api.use('*', async (c, next) => {
  const isAttachmentGet =
    c.req.method === 'GET' &&
    /^\/api\/(?:public\/shares\/[^/]+\/)?attachments\/[0-9a-fA-F-]{36}$/.test(c.req.path);
  if (!isAttachmentGet) c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  await next();
});

api.use('*', async (c, next) => {
  if (!isProtectedPath(c.req.path)) return next();
  if (!(await auth.isAuthenticated(c.req.raw, c.env))) {
    return c.json({ error: 'unauthorized', message: '请先登录' }, 401);
  }
  return next();
});

/* ---------------------------------- 状态 ---------------------------------- */

api.get('/health', (c) => c.json({ ok: true, version: APP_VERSION, time: Date.now() }));

/** 登录页也要知道站点名字与背景图，所以放在公开接口 */
api.get('/config', async (c) => {
  const settings = await loadSettings(c.env);
  const backgrounds = await backgroundInfo(c.env);
  return c.json({
    siteName: settings.siteName,
    siteDescription: settings.siteDescription,
    backgrounds: {
      login: backgrounds.login ? settings.backgrounds.login : 0,
      app: backgrounds.app ? settings.backgrounds.app : 0,
      overlay: settings.backgrounds.overlay,
    },
    version: APP_VERSION,
  });
});

api.get('/session', async (c) => {
  const [configured, authenticated] = await Promise.all([
    db.hasPassword(c.env.DB),
    auth.isAuthenticated(c.req.raw, c.env),
  ]);
  const username = authenticated ? await db.getUsername(c.env.DB) : null;
  return c.json({
    setupRequired: !configured,
    authenticated,
    username,
    mediaStorage: c.env.MEDIA ? 'r2' : 'd1',
    maxUploadBytes: maxUploadBytes(c.env),
    version: APP_VERSION,
  });
});

/* ---------------------------------- 账户 ---------------------------------- */

api.post('/setup', async (c) => {
  const body = await readJson(c);
  const username = readString(body, 'username').trim();
  const password = readString(body, 'password');

  if (!USERNAME_PATTERN.test(username)) {
    return c.json({ error: 'invalid_username', message: '账号需 2–32 位，支持中英文、数字和 _ . - @' }, 400);
  }
  if (password.length < auth.PASSWORD_MIN_LENGTH || password.length > auth.PASSWORD_MAX_LENGTH) {
    return c.json({ error: 'invalid_password', message: `密码长度需为 ${auth.PASSWORD_MIN_LENGTH}–${auth.PASSWORD_MAX_LENGTH} 位` }, 400);
  }
  if (await db.hasPassword(c.env.DB)) {
    return c.json({ error: 'already_configured', message: '账号已设置，请直接登录' }, 409);
  }

  await db.setSetting(c.env.DB, 'username', username);
  await db.savePasswordRecord(c.env.DB, await auth.createPasswordRecord(password, c.env.SESSION_SECRET));

  await startSession(c);
  return c.json({ ok: true, username });
});

api.post('/login', async (c) => {
  const body = await readJson(c);
  const username = readString(body, 'username');
  const password = readString(body, 'password');
  const ip = clientIp(c);

  if ((await db.recentFailedAttempts(c.env.DB, ip)) >= 5) {
    return c.json({ error: 'too_many_attempts', message: '尝试次数过多，请 15 分钟后再试' }, 429);
  }

  const storedUsername = await db.getUsername(c.env.DB);
  const record = await db.loadPasswordRecord(c.env.DB);
  if (!storedUsername || !record) {
    return c.json({ error: 'not_configured', message: '尚未创建账号，请先初始化' }, 409);
  }

  const usernameOk = !!username && auth.timingSafeEqualString(normalizeUsername(username), normalizeUsername(storedUsername));
  const passwordOk = !!password && (await auth.verifyPassword(password, record, c.env.SESSION_SECRET));

  if (!usernameOk || !passwordOk) {
    await db.recordFailedAttempt(c.env.DB, ip);
    return c.json({ error: 'invalid_credentials', message: '账号或密码不正确' }, 401);
  }

  await db.clearFailedAttempts(c.env.DB, ip);
  await startSession(c);
  return c.json({ ok: true, username: storedUsername });
});

api.post('/logout', (c) => {
  c.header('Set-Cookie', auth.buildClearSessionCookie(isHttps(c)));
  return c.json({ ok: true });
});

api.post('/password', async (c) => {
  const body = await readJson(c);
  const current = readString(body, 'currentPassword');
  const next = readString(body, 'password');
  if (next.length < auth.PASSWORD_MIN_LENGTH || next.length > auth.PASSWORD_MAX_LENGTH) {
    return c.json({ error: 'invalid_password', message: '新密码长度不符合要求' }, 400);
  }
  const record = await db.loadPasswordRecord(c.env.DB);
  if (!record || !(await auth.verifyPassword(current, record, c.env.SESSION_SECRET))) {
    return c.json({ error: 'invalid_credentials', message: '当前密码不正确' }, 401);
  }
  await db.savePasswordRecord(c.env.DB, await auth.createPasswordRecord(next, c.env.SESSION_SECRET));
  return c.json({ ok: true });
});

/* ---------------------------------- 设置 ---------------------------------- */

api.get('/settings', async (c) => {
  const settings = await loadSettings(c.env);
  return c.json({ settings });
});

api.put('/settings', async (c) => {
  const body = await readJson(c);
  if (!body) return c.json({ error: 'invalid_body', message: '设置格式不正确' }, 400);

  const patch: SettingsPatch = {};
  if (typeof body.siteName === 'string') patch.siteName = body.siteName;
  if (typeof body.siteDescription === 'string') patch.siteDescription = body.siteDescription;
  if (typeof body.defaultNoteColor === 'string') {
    patch.defaultNoteColor = normalizeNoteColor(body.defaultNoteColor);
  }
  if (readNumber(body, 'editorFontSize') !== undefined) patch.editorFontSize = readNumber(body, 'editorFontSize');
  if (readNumber(body, 'editorLineHeight') !== undefined) patch.editorLineHeight = readNumber(body, 'editorLineHeight');
  if (body.editorFontFamily === 'sans' || body.editorFontFamily === 'serif') patch.editorFontFamily = body.editorFontFamily;
  if (readNumber(body, 'autosaveDelayMs') !== undefined) patch.autosaveDelayMs = readNumber(body, 'autosaveDelayMs');
  if (readNumber(body, 'syncIntervalSeconds') !== undefined) patch.syncIntervalSeconds = readNumber(body, 'syncIntervalSeconds');
  if (readNumber(body, 'historyIntervalMinutes') !== undefined) patch.historyIntervalMinutes = readNumber(body, 'historyIntervalMinutes');
  if (readNumber(body, 'historyRetention') !== undefined) patch.historyRetention = readNumber(body, 'historyRetention');
  if (readNumber(body, 'shareDefaultExpiryDays') !== undefined) patch.shareDefaultExpiryDays = readNumber(body, 'shareDefaultExpiryDays');
  if (readNumber(body, 'sessionDays') !== undefined) patch.sessionDays = readNumber(body, 'sessionDays');
  if (readNumber(body, 'shareTokenLength') !== undefined) patch.shareTokenLength = readNumber(body, 'shareTokenLength');
  if (typeof body.sharePathPrefix === 'string') {
    const raw = body.sharePathPrefix.trim().toLowerCase().replace(/^\/+|\/+$/g, '');
    if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(raw)) {
      return c.json({ error: 'invalid_prefix', message: '链接前缀只能是小写字母、数字、连字符，1–24 位' }, 400);
    }
    patch.sharePathPrefix = raw;
  }

  if (body.webdav && typeof body.webdav === 'object') {
    const dav = body.webdav as Record<string, unknown>;
    patch.webdav = {};
    if (typeof dav.enabled === 'boolean') patch.webdav.enabled = dav.enabled;
    if (typeof dav.url === 'string') patch.webdav.url = dav.url;
    if (typeof dav.username === 'string') patch.webdav.username = dav.username;
    if (typeof dav.path === 'string') patch.webdav.path = dav.path;
    if (readNumber(dav, 'intervalHours') !== undefined) patch.webdav.intervalHours = readNumber(dav, 'intervalHours');
    if (readNumber(dav, 'retention') !== undefined) patch.webdav.retention = readNumber(dav, 'retention');
    if (typeof dav.password === 'string' && dav.password.length > 0) patch.webdav.password = dav.password;
    if (dav.clearPassword === true) patch.webdav.clearPassword = true;
  }

  if (body.backgrounds && typeof body.backgrounds === 'object') {
    const bg = body.backgrounds as Record<string, unknown>;
    if (readNumber(bg, 'overlay') !== undefined) {
      patch.backgrounds = { overlay: readNumber(bg, 'overlay') };
    }
  }

  const settings = await saveSettings(c.env, patch);
  return c.json({ settings });
});

/* ------------------------------- 页面背景图 ------------------------------- */

api.post('/settings/background', async (c) => {
  const target = c.req.query('target') ?? '';
  if (!isBackgroundTarget(target)) {
    return c.json({ error: 'invalid_target', message: '背景图目标不正确' }, 400);
  }
  const mime = normalizeImageMime(c.req.header('Content-Type'));
  if (!isAllowedBackgroundMime(mime)) {
    return c.json({ error: 'unsupported_type', message: '背景图只支持 PNG / JPEG / WebP / AVIF' }, 415);
  }
  const size = Number(c.req.header('Content-Length') ?? '');
  if (!Number.isFinite(size) || size <= 0) {
    return c.json({ error: 'invalid_size', message: '无法确定文件大小' }, 411);
  }
  if (size > MAX_BACKGROUND_BYTES) {
    return c.json(
      { error: 'payload_too_large', message: `背景图不能超过 ${formatBytes(MAX_BACKGROUND_BYTES)}` },
      413,
    );
  }
  const body = c.req.raw.body;
  if (!body) return c.json({ error: 'empty_body', message: '文件内容为空' }, 400);

  const updatedAt = await saveBackground(c.env, target, mime, size, body);
  const settings = await saveSettings(c.env, { backgrounds: { [target]: updatedAt } });
  return c.json({ ok: true, settings, url: `/api/public/background/${target}?v=${updatedAt}` });
});

api.delete('/settings/background/:target', async (c) => {
  const target = c.req.param('target');
  if (!isBackgroundTarget(target)) {
    return c.json({ error: 'invalid_target', message: '背景图目标不正确' }, 400);
  }
  await removeBackground(c.env, target);
  const settings = await saveSettings(c.env, { backgrounds: { [target]: 0 } });
  return c.json({ ok: true, settings });
});

/** 公开读取背景图（登录页也要用） */
api.get('/public/background/:target', async (c) => {
  const target = c.req.param('target');
  if (!isBackgroundTarget(target)) return new Response('Not Found', { status: 404 });
  const response = await backgroundResponse(c.env, target);
  response.headers.set('Cache-Control', 'public, max-age=86400');
  return response;
});

/* ---------------------------------- 笔记 ---------------------------------- */

api.get('/notes', async (c) => {
  const query = c.req.query('q') ?? '';
  const archived = c.req.query('archived') === '1';
  const notes = await db.listNotes(c.env.DB, { query, archived });
  return c.json({ notes, query });
});

api.post('/notes', async (c) => {
  const body = (await readJson(c)) ?? {};
  const content = readString(body, 'content');
  if (content.length > MAX_CONTENT_LENGTH) {
    return c.json({ error: 'payload_too_large', message: '便笺内容超出长度限制' }, 413);
  }
  // 没显式指定颜色时，用设置里的默认便笺颜色
  const settings = await loadSettings(c.env);
  const note = await db.createNote(c.env.DB, {
    content,
    title: db.deriveTitle(content),
    tags: db.normalizeTags(body.tags),
    color: readColor(body) ?? normalizeNoteColor(settings.defaultNoteColor),
    pinned: body.pinned === true,
    archived: body.archived === true,
  });
  return c.json({ note }, 201);
});

/** 全局应用颜色：把全部便笺（含归档）统一换成指定颜色，之后每篇仍可在色盘里单独改 */
api.post('/notes/color', async (c) => {
  const body = await readJson(c);
  const color = readColor(body);
  if (!color) return c.json({ error: 'invalid_color', message: '颜色格式不正确' }, 400);
  const updated = await db.setAllNoteColors(c.env.DB, color);
  return c.json({ ok: true, color, updated });
});

api.get('/notes/:id', async (c) => {
  const note = await db.getNote(c.env.DB, c.req.param('id'));
  if (!note) return c.json({ error: 'not_found', message: '便笺不存在' }, 404);
  return c.json({ note });
});

api.patch('/notes/:id', async (c) => {
  const body = (await readJson(c)) ?? {};
  const noteId = c.req.param('id');
  const patch: db.NotePatch = {};

  const current = await db.getNote(c.env.DB, noteId);
  if (!current) return c.json({ error: 'not_found', message: '便笺不存在' }, 404);

  if (body.content !== undefined) {
    if (typeof body.content !== 'string') {
      return c.json({ error: 'invalid_content', message: '内容格式不正确' }, 400);
    }
    if (body.content.length > MAX_CONTENT_LENGTH) {
      return c.json({ error: 'payload_too_large', message: '便笺内容超出长度限制' }, 413);
    }
    patch.content = body.content;
    // 只有「自动标题」才跟着正文第一行走；右键重命名过的保持用户设定
    if (current.titleMode === 'auto') patch.title = db.deriveTitle(body.content);
  }

  // 右键菜单里的重命名
  if (typeof body.title === 'string') {
    const title = body.title.trim().slice(0, 300);
    patch.title = title;
    patch.titleMode = title ? 'custom' : 'auto';
    if (!title) patch.title = db.deriveTitle(patch.content ?? current.content);
  } else if (body.titleMode === 'auto') {
    patch.titleMode = 'auto';
    patch.title = db.deriveTitle(patch.content ?? current.content);
  }

  if (body.tags !== undefined) patch.tags = db.normalizeTags(body.tags);
  const color = readColor(body);
  if (color) patch.color = color;
  if (typeof body.pinned === 'boolean') patch.pinned = body.pinned;
  if (typeof body.archived === 'boolean') patch.archived = body.archived;

  const note = await db.updateNote(c.env.DB, noteId, patch);
  if (!note) return c.json({ error: 'not_found', message: '便笺不存在' }, 404);

  if (patch.content !== undefined) {
    await pruneUnreferencedAttachments(c.env, note.id, patch.content);
    await history.maybeSnapshot(c.env, note);
  }
  return c.json({ note });
});

api.delete('/notes/:id', async (c) => {
  const id = c.req.param('id');
  await deleteAttachmentsOfNote(c.env, id);
  await c.env.DB.prepare('DELETE FROM note_versions WHERE note_id = ?').bind(id).run();
  await c.env.DB.prepare('DELETE FROM shares WHERE note_id = ?').bind(id).run();
  const removed = await db.deleteNote(c.env.DB, id);
  if (!removed) return c.json({ error: 'not_found', message: '便笺不存在' }, 404);
  return c.json({ ok: true });
});

/* -------------------------------- 版本历史 -------------------------------- */

api.get('/notes/:id/versions', async (c) => {
  const versions = await history.listVersions(c.env, c.req.param('id'));
  return c.json({ versions });
});

api.post('/notes/:id/versions', async (c) => {
  const note = await db.getNote(c.env.DB, c.req.param('id'));
  if (!note) return c.json({ error: 'not_found', message: '便笺不存在' }, 404);
  const version = await history.createSnapshot(c.env, note, 'manual');
  return c.json({ version }, 201);
});

api.get('/notes/:id/versions/:versionId', async (c) => {
  const version = await history.getVersion(c.env, c.req.param('versionId'));
  if (!version || version.noteId !== c.req.param('id')) {
    return c.json({ error: 'not_found', message: '版本不存在' }, 404);
  }
  return c.json({ version });
});

api.post('/notes/:id/versions/:versionId/restore', async (c) => {
  const note = await db.getNote(c.env.DB, c.req.param('id'));
  if (!note) return c.json({ error: 'not_found', message: '便笺不存在' }, 404);
  const restored = await history.restoreVersion(c.env, note, c.req.param('versionId'));
  if (!restored) return c.json({ error: 'not_found', message: '版本不存在' }, 404);
  return c.json({ note: restored });
});

api.delete('/notes/:id/versions/:versionId', async (c) => {
  const removed = await history.deleteVersion(c.env, c.req.param('versionId'));
  if (!removed) return c.json({ error: 'not_found', message: '版本不存在' }, 404);
  return c.json({ ok: true });
});

/* ---------------------------------- 分享 ---------------------------------- */

api.get('/shares', async (c) => c.json({ shares: await shares.listShares(c.env) }));

api.post('/shares', async (c) => {
  const body = await readJson(c);
  const noteId = readString(body, 'noteId');
  if (!noteId) return c.json({ error: 'invalid_note', message: '请选择要分享的便笺' }, 400);

  const password = readString(body, 'password');
  if (password && (password.length < auth.PASSWORD_MIN_LENGTH || password.length > auth.PASSWORD_MAX_LENGTH)) {
    return c.json({ error: 'invalid_password', message: `访问口令需 ${auth.PASSWORD_MIN_LENGTH}–${auth.PASSWORD_MAX_LENGTH} 位` }, 400);
  }
  const days = readNumber(body, 'expiresInDays');
  const settings = await loadSettings(c.env);
  const expiresInDays = days === undefined ? settings.shareDefaultExpiryDays : Math.max(0, Math.min(365, days));

  const share = await shares.createShare(c.env, noteId, { password: password || undefined, expiresInDays });
  if (!share) return c.json({ error: 'not_found', message: '便笺不存在' }, 404);
  return c.json({ share }, 201);
});

api.post('/shares/:id/revoke', async (c) => {
  const ok = await shares.revokeShare(c.env, c.req.param('id'));
  if (!ok) return c.json({ error: 'not_found', message: '分享不存在' }, 404);
  return c.json({ ok: true });
});

api.delete('/shares/:id', async (c) => {
  const ok = await shares.deleteShare(c.env, c.req.param('id'));
  if (!ok) return c.json({ error: 'not_found', message: '分享不存在' }, 404);
  return c.json({ ok: true });
});

/** 公开访问（无需登录）：先看元信息，再凭口令取内容 */
api.get('/public/shares/:token', async (c) => {
  const token = c.req.param('token');
  const share = await shares.getShareByToken(c.env, token);
  const settings = await loadSettings(c.env);

  if (!share) return c.json({ status: 'not_found', siteName: settings.siteName }, 404);

  // 口令分享：如果浏览器还持有解锁 Cookie，就当作已解锁，直接返回内容
  const hasPassword = Boolean(share.password_hash);
  // 口令分享：浏览器还持有解锁 Cookie 时直接放行（刷新页面不用再输一次）
  const gateOk =
    hasPassword &&
    (await shares.verifyShareGate(
      c.env,
      token,
      auth.readCookie(c.req.header('Cookie') ?? null, await shares.shareGateCookieName(token)),
    ));

  const result = await shares.openShare(c.env, token, undefined, { skipPasswordCheck: gateOk });

  if (result.status === 'password_required') {
    return c.json({
      status: 'password_required',
      siteName: settings.siteName,
      title: '',
    });
  }
  if (result.status !== 'ok' || !result.note) {
    return c.json({ status: result.status, siteName: settings.siteName }, 404);
  }
  return c.json({
    status: 'ok',
    siteName: settings.siteName,
    note: {
      title: result.note.title,
      content: result.note.content,
      updatedAt: result.note.updatedAt,
      color: result.note.color,
    },
  });
});

api.post('/public/shares/:token', async (c) => {
  const token = c.req.param('token');
  const body = await readJson(c);
  const password = readString(body, 'password');
  const result = await shares.openShare(c.env, token, password || undefined);
  const settings = await loadSettings(c.env);

  if (result.status === 'invalid_password') {
    return c.json({ status: 'invalid_password', message: '访问口令不正确' }, 401);
  }
  if (result.status === 'password_required') {
    return c.json({ status: 'password_required', message: '该分享需要访问口令' }, 401);
  }
  if (result.status !== 'ok' || !result.note) {
    return c.json({ status: result.status, siteName: settings.siteName }, 404);
  }

  // 解锁成功后发一枚短期 Cookie，让分享页里的图片/视频/附件也能取到
  const gate = await shares.issueShareGate(c.env, token);
  c.header('Set-Cookie', gate.header);

  return c.json({
    status: 'ok',
    siteName: settings.siteName,
    note: {
      title: result.note.title,
      content: result.note.content,
      updatedAt: result.note.updatedAt,
      color: result.note.color,
    },
  });
});

/** 公开附件：随分享令牌访问，图片/视频/文件都能看/下载（只放行该便笺用到的附件） */
api.get('/public/shares/:token/attachments/:id', async (c) => {
  const token = c.req.param('token');
  const id = c.req.param('id');

  const share = await shares.getShareByToken(c.env, token);
  if (!share || share.revoked === 1) return new Response('Not Found', { status: 404 });
  if (share.expires_at && share.expires_at <= Date.now()) {
    return new Response('Expired', { status: 410 });
  }

  if (share.password_hash) {
    const cookieName = await shares.shareGateCookieName(token);
    const unlocked = await shares.verifyShareGate(c.env, token, auth.readCookie(c.req.header('Cookie') ?? null, cookieName));
    if (!unlocked) return new Response('Forbidden', { status: 403 });
  }

  const noteRow = await c.env.DB.prepare('SELECT content FROM notes WHERE id = ?')
    .bind(share.note_id)
    .first<{ content: string }>();
  if (!noteRow) return new Response('Not Found', { status: 404 });

  const attachment = await getAttachmentRow(c.env, id);
  if (!attachment) return new Response('Not Found', { status: 404 });

  // 只允许该便笺自己的、或正文里引用到的附件，避免遍历 id 抓到别的文件
  const allowed =
    attachment.note_id === share.note_id || extractAttachmentIds(noteRow.content).has(attachment.id);
  if (!allowed) return new Response('Not Found', { status: 404 });

  return attachmentResponse(c.env, id, c.req.header('Range') ?? null);
});

/* ---------------------------------- 附件 ---------------------------------- */

api.post('/attachments', async (c) => {
  const noteId = c.req.query('noteId') || null;
  const mime = normalizeMime(c.req.header('Content-Type'));
  const name = safeDecode(c.req.header('X-File-Name') ?? 'file');
  const size = Number(c.req.header('Content-Length') ?? '');

  if (!isAllowedMime(mime)) {
    return c.json(
      {
        error: 'unsupported_type',
        message: `出于安全考虑，不能直接上传会被浏览器执行/渲染的类型（${mime}）。请压缩成 .zip 后再上传。`,
      },
      415,
    );
  }
  if (!Number.isFinite(size) || size <= 0) {
    return c.json({ error: 'invalid_size', message: '无法确定文件大小' }, 411);
  }
  const limit = maxUploadBytes(c.env);
  if (size > limit) {
    const message = c.env.MEDIA
      ? `文件过大（上限 ${formatBytes(limit)}）`
      : `文件超过 ${formatBytes(limit)}，请先在 Cloudflare 绑定 R2 存储再上传大文件`;
    return c.json({ error: 'payload_too_large', message }, 413);
  }
  if (noteId && !(await db.getNote(c.env.DB, noteId))) {
    return c.json({ error: 'not_found', message: '便笺不存在' }, 404);
  }
  const body = c.req.raw.body;
  if (!body) return c.json({ error: 'empty_body', message: '文件内容为空' }, 400);

  const meta = await saveAttachment(c.env, { noteId, name, mime, size, body });
  return c.json({ attachment: { ...meta, url: `/api/attachments/${meta.id}` } }, 201);
});

api.get('/attachments/:id', (c) => attachmentResponse(c.env, c.req.param('id'), c.req.header('Range') ?? null));

api.delete('/attachments/:id', async (c) => {
  await deleteAttachment(c.env, c.req.param('id'));
  return c.json({ ok: true });
});

api.post('/attachments/prune', async (c) => {
  const removed = await pruneOrphanAttachments(c.env, 60);
  return c.json({ removed });
});

/* ------------------------------- 导入 / 导出 ------------------------------- */

api.get('/export', async (c) => {
  const payload = await exportPayload(c.env);
  const stamp = new Date().toISOString().slice(0, 10);
  return c.body(payload, 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="notes-${stamp}.json"`,
  });
});

api.post('/import', async (c) => {
  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json', message: '文件不是合法的 JSON' }, 400);
  }
  const mode = (c.req.query('mode') === 'replace' ? 'replace' : 'merge') as 'merge' | 'replace';
  try {
    const result = await importNotes(c.env, payload, mode);
    return c.json({ ok: true, ...result });
  } catch (error) {
    return c.json({ error: 'invalid_format', message: error instanceof Error ? error.message : '导入失败' }, 400);
  }
});

/* ---------------------------------- 备份 ---------------------------------- */

api.post('/backup/selftest', async (c) => {
  // 直接走一遍定时任务的代码路径（不依赖 Cloudflare Cron），用来区分「代码问题」和「Cron 没触发」
  await handleScheduled(c.env);
  const settings = await loadSettings(c.env);
  return c.json({ ok: true, webdav: settings.webdav });
});

api.post('/backup/run', async (c) => {
  const result = await runBackup(c.env, { force: true });
  const settings = await loadSettings(c.env);
  return c.json({ ...result, webdav: settings.webdav });
});

api.notFound((c) => c.json({ error: 'not_found', message: '接口不存在' }, 404));

api.onError((err, c) => {
  console.error('[api] unhandled error:', err);
  return c.json({ error: 'server_error', message: err instanceof Error ? err.message : '服务内部错误' }, 500);
});

export { api };






