import type { Env } from './types';
import { open as openSealed, seal } from './seal';
import { getSetting, setSetting } from './db';

/**
 * 全局设置：一条 JSON 存在 settings 表（key = app_settings），
 * WebDAV 密码单独加密存（key = webdav_password），接口只返回「是否已设置」。
 */

export interface WebDavSettings {
  enabled: boolean;
  url: string;
  username: string;
  path: string;
  intervalHours: number;
  retention: number;
  passwordSet: boolean;
  lastRunAt: number;
  /** 定时任务最近一次心跳（用来判断 Cron 是否真的在跑） */
  lastCronAt: number;
  lastStatus: string;
}

export interface BackgroundSettings {
  /** 背景图更新时间戳（0 = 未设置），用于缓存刷新 */
  login: number;
  app: number;
  /** 背景蒙版浓度 0–90 */
  overlay: number;
}

/** 预设便笺色名（与 db / 前端 COLORS 保持一致） */
export const NOTE_COLOR_NAMES = ['yellow', 'green', 'pink', 'purple', 'blue', 'gray'] as const;

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** 默认便笺颜色：预设色名或自定义 #rrggbb，非法值回落到 gray */
export function normalizeNoteColor(value: unknown): string {
  if (typeof value !== 'string') return 'gray';
  const raw = value.trim().toLowerCase();
  if ((NOTE_COLOR_NAMES as readonly string[]).includes(raw)) return raw;
  return HEX_COLOR.test(raw) ? raw : 'gray';
}

export interface AppSettings {
  siteName: string;
  siteDescription: string;
  /** 新建便笺时的默认颜色（预设色名或 #rrggbb） */
  defaultNoteColor: string;
  editorFontSize: number;
  editorLineHeight: number;
  editorFontFamily: 'sans' | 'serif';
  autosaveDelayMs: number;
  syncIntervalSeconds: number;
  historyIntervalMinutes: number;
  historyRetention: number;
  shareDefaultExpiryDays: number;
  /** 分享短码长度 3–15，默认 6 */
  shareTokenLength: number;
  /** 分享链接的路径前缀，默认 s（即 /s/<token>） */
  sharePathPrefix: string;
  /** 登录保持天数（1–365，默认 7） */
  sessionDays: number;
  backgrounds: BackgroundSettings;
  webdav: WebDavSettings;
}

export const DEFAULT_SETTINGS: AppSettings = {
  siteName: '片刻',
  siteDescription: '记下此刻，片刻成笺',
  defaultNoteColor: 'gray',
  editorFontSize: 16,
  editorLineHeight: 1.85,
  editorFontFamily: 'sans',
  autosaveDelayMs: 700,
  syncIntervalSeconds: 30,
  historyIntervalMinutes: 10,
  historyRetention: 50,
  shareDefaultExpiryDays: 7,
  shareTokenLength: 6,
  sharePathPrefix: 's',
  sessionDays: 7,
  backgrounds: { login: 0, app: 0, overlay: 55 },
  webdav: {
    enabled: false,
    url: '',
    username: '',
    path: 'notes/',
    intervalHours: 24,
    retention: 14,
    passwordSet: false,
    lastRunAt: 0,
    lastCronAt: 0,
    lastStatus: '',
  },
};

const SETTINGS_KEY = 'app_settings';
const WEBDAV_PASSWORD_KEY = 'webdav_password';

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(Math.max(num, min), max);
}

function normalize(raw: unknown): AppSettings {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<AppSettings>;
  const webdavInput = (input.webdav ?? {}) as Partial<WebDavSettings>;
  const backgroundInput = (input.backgrounds ?? {}) as Partial<BackgroundSettings>;
  return {
    siteName: (typeof input.siteName === 'string' ? input.siteName : DEFAULT_SETTINGS.siteName).slice(0, 60) || DEFAULT_SETTINGS.siteName,
    siteDescription: (typeof input.siteDescription === 'string' ? input.siteDescription : DEFAULT_SETTINGS.siteDescription).slice(0, 160),
    defaultNoteColor: normalizeNoteColor(input.defaultNoteColor),
    // 字号 / 行距的范围故意放宽，字号 12–48px、行距 1.2–3.6
    editorFontSize: clamp(input.editorFontSize, 12, 48, DEFAULT_SETTINGS.editorFontSize),
    editorLineHeight: clamp(input.editorLineHeight, 1.2, 3.6, DEFAULT_SETTINGS.editorLineHeight),
    editorFontFamily: input.editorFontFamily === 'serif' ? 'serif' : 'sans',
    autosaveDelayMs: clamp(input.autosaveDelayMs, 150, 10000, DEFAULT_SETTINGS.autosaveDelayMs),
    syncIntervalSeconds: clamp(input.syncIntervalSeconds, 0, 3600, DEFAULT_SETTINGS.syncIntervalSeconds),
    historyIntervalMinutes: clamp(input.historyIntervalMinutes, 0, 10080, DEFAULT_SETTINGS.historyIntervalMinutes),
    historyRetention: clamp(input.historyRetention, 1, 500, DEFAULT_SETTINGS.historyRetention),
    shareDefaultExpiryDays: clamp(input.shareDefaultExpiryDays, 0, 3650, DEFAULT_SETTINGS.shareDefaultExpiryDays),
    shareTokenLength: clamp(input.shareTokenLength, 3, 15, DEFAULT_SETTINGS.shareTokenLength),
    sharePathPrefix: (() => {
      const raw = typeof input.sharePathPrefix === 'string' ? input.sharePathPrefix.trim().toLowerCase().replace(/^\/+|\/+$/g, '') : '';
      return /^[a-z0-9][a-z0-9-]{0,23}$/.test(raw) ? raw : DEFAULT_SETTINGS.sharePathPrefix;
    })(),
    sessionDays: clamp(input.sessionDays, 1, 365, DEFAULT_SETTINGS.sessionDays),
    backgrounds: {
      login: clamp(backgroundInput.login, 0, Number.MAX_SAFE_INTEGER, 0),
      app: clamp(backgroundInput.app, 0, Number.MAX_SAFE_INTEGER, 0),
      overlay: clamp(backgroundInput.overlay, 0, 90, DEFAULT_SETTINGS.backgrounds.overlay),
    },
    webdav: {
      enabled: webdavInput.enabled === true,
      url: (typeof webdavInput.url === 'string' ? webdavInput.url : '').trim().slice(0, 500),
      username: (typeof webdavInput.username === 'string' ? webdavInput.username : '').trim().slice(0, 120),
      path: (typeof webdavInput.path === 'string' ? webdavInput.path : DEFAULT_SETTINGS.webdav.path).trim().slice(0, 200) || 'notes/',
      intervalHours: clamp(webdavInput.intervalHours, 1, 720, DEFAULT_SETTINGS.webdav.intervalHours),
      retention: clamp(webdavInput.retention, 1, 500, DEFAULT_SETTINGS.webdav.retention),
      passwordSet: webdavInput.passwordSet === true,
      lastRunAt: clamp(webdavInput.lastRunAt, 0, Number.MAX_SAFE_INTEGER, 0),
      lastCronAt: clamp(webdavInput.lastCronAt, 0, Number.MAX_SAFE_INTEGER, 0),
      lastStatus: (typeof webdavInput.lastStatus === 'string' ? webdavInput.lastStatus : '').slice(0, 300),
    },
  };
}

export async function loadSettings(env: Env): Promise<AppSettings> {
  const raw = await getSetting(env.DB, SETTINGS_KEY);
  if (!raw) return normalize({});
  try {
    return normalize(JSON.parse(raw));
  } catch {
    return normalize({});
  }
}

export interface SettingsPatch {
  siteName?: string;
  siteDescription?: string;
  defaultNoteColor?: string;
  editorFontSize?: number;
  editorLineHeight?: number;
  editorFontFamily?: 'sans' | 'serif';
  autosaveDelayMs?: number;
  syncIntervalSeconds?: number;
  historyIntervalMinutes?: number;
  historyRetention?: number;
  shareDefaultExpiryDays?: number;
  shareTokenLength?: number;
  sharePathPrefix?: string;
  sessionDays?: number;
  backgrounds?: Partial<BackgroundSettings>;
  webdav?: {
    enabled?: boolean;
    url?: string;
    username?: string;
    path?: string;
    intervalHours?: number;
    retention?: number;
    /** 传新密码才更新；留空保留原密码 */
    password?: string;
    clearPassword?: boolean;
  };
}

export async function saveSettings(env: Env, patch: SettingsPatch): Promise<AppSettings> {
  const current = await loadSettings(env);
  const next = normalize({
    ...current,
    ...patch,
    backgrounds: { ...current.backgrounds, ...(patch.backgrounds ?? {}) },
    webdav: { ...current.webdav, ...(patch.webdav ?? {}), passwordSet: current.webdav.passwordSet },
  });

  if (patch.webdav?.clearPassword) {
    await setSetting(env.DB, WEBDAV_PASSWORD_KEY, '');
    next.webdav.passwordSet = false;
  } else if (typeof patch.webdav?.password === 'string' && patch.webdav.password.length > 0) {
    await setSetting(env.DB, WEBDAV_PASSWORD_KEY, await seal(env.SESSION_SECRET, patch.webdav.password));
    next.webdav.passwordSet = true;
  }

  await setSetting(env.DB, SETTINGS_KEY, JSON.stringify(next));
  return next;
}

export async function webdavPassword(env: Env): Promise<string> {
  const sealed = await getSetting(env.DB, WEBDAV_PASSWORD_KEY);
  return (await openSealed(env.SESSION_SECRET, sealed)) ?? '';
}

export async function markCronHeartbeat(env: Env): Promise<void> {
  const settings = await loadSettings(env);
  settings.webdav.lastCronAt = Date.now();
  await setSetting(env.DB, SETTINGS_KEY, JSON.stringify(settings));
}

export async function markBackupRun(env: Env, status: string): Promise<void> {
  const settings = await loadSettings(env);
  settings.webdav.lastRunAt = Date.now();
  settings.webdav.lastStatus = status.slice(0, 300);
  await setSetting(env.DB, SETTINGS_KEY, JSON.stringify(settings));
}




