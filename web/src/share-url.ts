/** 分享链接：路径前缀可配置（默认 /s/），短码长度可配置 */

export const DEFAULT_SHARE_PREFIX = 's';

const RESERVED_PREFIXES = new Set(['api', 'assets', 'share', 'favicon', 'robots']);

export function normalizePrefix(prefix: string | undefined | null): string {
  const clean = (prefix ?? '').trim().toLowerCase().replace(/^\/+|\/+$/g, '');
  return /^[a-z0-9][a-z0-9-]{0,23}$/.test(clean) ? clean : DEFAULT_SHARE_PREFIX;
}

export function buildShareUrl(token: string, prefix?: string | null): string {
  return `${location.origin}/${normalizePrefix(prefix)}/${token}`;
}

/**
 * 从当前路径解析分享短码。
 * 不依赖设置：任意「/<prefix>/<token>」形状都认，便于自定义前缀走前端路由。
 */
export function parseSharePath(pathname: string): { prefix: string; token: string } | null {
  const match = /^\/([a-z0-9][a-z0-9-]{0,23})\/([A-Za-z0-9_-]{3,40})\/?$/.exec(pathname);
  if (!match) return null;
  const prefix = match[1] ?? '';
  const token = match[2] ?? '';
  if (RESERVED_PREFIXES.has(prefix)) return null;
  return { prefix, token };
}
