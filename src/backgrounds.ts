/**
 * 页面背景图：登录页 / 笔记页各一张。
 * 登录页背景必须公开可读（未登录也要能看到），所以单独一套存储与公开接口：
 * R2 优先（backgrounds/<target>），未绑定 R2 时存 D1 的 background_blobs。
 */

import type { Env } from './types';

export type BackgroundTarget = 'login' | 'app';

export const BACKGROUND_TARGETS: BackgroundTarget[] = ['login', 'app'];
export const MAX_BACKGROUND_BYTES = 6 * 1024 * 1024;
const ALLOWED_MIME = /^image\/(png|jpeg|webp|avif)$/;

export interface BackgroundMeta {
  target: BackgroundTarget;
  mime: string;
  size: number;
  updatedAt: number;
}

export function isBackgroundTarget(value: string): value is BackgroundTarget {
  return value === 'login' || value === 'app';
}

export function normalizeImageMime(mime: string | null | undefined): string {
  return (mime ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

export function isAllowedBackgroundMime(mime: string): boolean {
  return ALLOWED_MIME.test(mime);
}

function objectKey(target: BackgroundTarget): string {
  return `backgrounds/${target}`;
}

export async function saveBackground(
  env: Env,
  target: BackgroundTarget,
  mime: string,
  size: number,
  body: ReadableStream | ArrayBuffer,
): Promise<number> {
  const now = Date.now();
  if (env.MEDIA) {
    await env.MEDIA.put(objectKey(target), body instanceof ArrayBuffer ? new Uint8Array(body) : body, {
      httpMetadata: { contentType: mime },
    });
  } else {
    const buffer = body instanceof ArrayBuffer ? body : await new Response(body).arrayBuffer();
    await env.DB.prepare(
      `INSERT INTO background_blobs (target, mime, data, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(target) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`,
    )
      .bind(target, mime, new Uint8Array(buffer), now)
      .run();
  }
  void size;
  return now;
}

export async function removeBackground(env: Env, target: BackgroundTarget): Promise<void> {
  if (env.MEDIA) await env.MEDIA.delete(objectKey(target));
  await env.DB.prepare('DELETE FROM background_blobs WHERE target = ?').bind(target).run();
}

function toBytes(value: unknown): Uint8Array | null {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  return null;
}

/** 公开读取背景图（未登录也能取，用于登录页） */
export async function backgroundResponse(env: Env, target: BackgroundTarget): Promise<Response> {
  if (env.MEDIA) {
    const object = await env.MEDIA.get(objectKey(target));
    if (!object) return new Response('Not Found', { status: 404 });
    const headers = new Headers({
      'Content-Type': object.httpMetadata?.contentType ?? 'image/jpeg',
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
    return new Response(object.body, { headers });
  }

  const row = await env.DB.prepare('SELECT mime, data FROM background_blobs WHERE target = ?')
    .bind(target)
    .first<{ mime: string; data: unknown }>();
  if (!row) return new Response('Not Found', { status: 404 });
  const bytes = toBytes(row.data);
  if (!bytes) return new Response('Not Found', { status: 404 });
  return new Response(bytes, {
    headers: {
      'Content-Type': row.mime,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** 是否已设置（只看 D1 里的元信息，登录页 config 用） */
export async function backgroundInfo(env: Env): Promise<Record<BackgroundTarget, boolean>> {
  const row = await env.DB.prepare('SELECT target FROM background_blobs')
    .all<{ target: string }>();
  const existing = new Set(row.results.map((item) => item.target));
  if (env.MEDIA) {
    // R2 下不额外查询：设置项里已经记录了 updatedAt
    return {
      login: Boolean(await env.MEDIA.head(objectKey('login'))),
      app: Boolean(await env.MEDIA.head(objectKey('app'))),
    };
  }
  return { login: existing.has('login'), app: existing.has('app') };
}
