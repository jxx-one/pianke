import type { Env } from './types';

/**
 * 单用户认证：
 * - 密码不明文存储，PBKDF2-SHA256 派生后用 HMAC（pepper = SESSION_SECRET）再包一层；
 *   pepper 只存在于 Worker 环境变量，D1 被拖库也无法离线爆破。
 * - 会话是无状态签名 Cookie（HMAC-SHA256），不依赖数据库读，省钱也更快。
 * - PBKDF2 迭代次数刻意压到 12k：Workers 免费版单次请求 CPU 只有 10ms，过高会直接 1102。
 */

const SESSION_COOKIE = 'notes_session';
/** 默认保持 7 天，实际天数由设置里的 sessionDays 决定 */
export const DEFAULT_SESSION_DAYS = 7;
const SESSION_TTL_SECONDS = DEFAULT_SESSION_DAYS * 24 * 60 * 60;
const PBKDF2_ITERATIONS = 12_000;
const PASSWORD_DOMAIN = 'notes-password-v1';
const SESSION_DOMAIN = 'notes-session-v1';
const SALT_BYTES = 16;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;

const encoder = new TextEncoder();

/* ---------------------------------- 编码工具 --------------------------------- */

function toBase64Url(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] as number);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** 定长字符串的常数时间比较，避免时序侧信道 */
export function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const timingSafeEqual = timingSafeEqualString;

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
}

async function hmacHex(secret: string, message: Uint8Array): Promise<string> {
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, message);
  return toHex(signature);
}

function requireSecret(env: Env): string {
  const secret = env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error('SESSION_SECRET 未配置或长度不足 16 位，请在 Worker 环境变量中设置');
  }
  return secret;
}

/* ----------------------------------- 密码 ----------------------------------- */

export interface PasswordRecord {
  hash: string;
  salt: string;
}

export function randomSaltHex(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(SALT_BYTES)).buffer);
}

export async function derivePasswordHash(password: string, saltHex: string, pepper: string): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: fromHex(saltHex), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    256,
  );
  // 再用服务端 pepper 做一次 HMAC：数据库泄露但 Worker 密钥未泄露时依然安全
  return hmacHex(pepper, concat(new Uint8Array(bits), encoder.encode(PASSWORD_DOMAIN)));
}

export async function createPasswordRecord(password: string, pepper: string): Promise<PasswordRecord> {
  const salt = randomSaltHex();
  return { salt, hash: await derivePasswordHash(password, salt, pepper) };
}

export async function verifyPassword(
  password: string,
  record: PasswordRecord,
  pepper: string,
): Promise<boolean> {
  const candidate = await derivePasswordHash(password, record.salt, pepper);
  return timingSafeEqual(candidate, record.hash);
}

/* ----------------------------------- 会话 ----------------------------------- */

export function sessionTtlSeconds(): number {
  return SESSION_TTL_SECONDS;
}

export async function issueSessionToken(env: Env, ttlSeconds = SESSION_TTL_SECONDS): Promise<string> {
  const secret = requireSecret(env);
  const expiresAt = Math.floor(Date.now() / 1000) + Math.max(60, Math.floor(ttlSeconds));
  const payload = String(expiresAt);
  const mac = await hmacHex(secret, encoder.encode(`${SESSION_DOMAIN}:${payload}`));
  return `${payload}.${mac}`;
}

export async function verifySessionToken(token: string | null, env: Env): Promise<boolean> {
  if (!token) return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  const expiresAt = Number.parseInt(payload, 10);
  if (!Number.isFinite(expiresAt) || expiresAt * 1000 <= Date.now()) return false;
  let secret: string;
  try {
    secret = requireSecret(env);
  } catch {
    return false;
  }
  const expected = await hmacHex(secret, encoder.encode(`${SESSION_DOMAIN}:${payload}`));
  return timingSafeEqual(expected, mac);
}

/* ----------------------------------- Cookie --------------------------------- */

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return null;
}

export function sessionCookieName(): string {
  return SESSION_COOKIE;
}

export function buildSessionCookie(token: string, secure: boolean, maxAge = SESSION_TTL_SECONDS): string {
  const attrs = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export function buildClearSessionCookie(secure: boolean): string {
  return buildSessionCookie('', secure, 0);
}

export async function isAuthenticated(request: Request, env: Env): Promise<boolean> {
  const token = readCookie(request.headers.get('Cookie'), SESSION_COOKIE);
  return verifySessionToken(token, env);
}

