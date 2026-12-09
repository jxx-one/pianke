import { Hono } from 'hono';
import { api } from './api';
import { handleScheduled } from './backup';
import type { Env } from './types';

/**
 * 入口 Worker。
 *
 * 部署形态（Workers Static Assets，前后端同源）：
 *   /api/*    → 本 Worker（wrangler.jsonc: assets.run_worker_first）
 *   /s/*      → 分享页：Worker 内部转去读取静态 share.html
 *   其他路径  → Cloudflare 静态资源层直接返回 dist/ 下的文件，
 *              不消耗 Worker 请求额度，也不占 10ms CPU 预算。
 */
const app = new Hono<{ Bindings: Env }>();

app.route('/api', api);

// 公开分享页壳：令牌由前端从路径里读，再调 /api/public/shares/:token
app.get('/s/:token', async (c) => {
  const url = new URL(c.req.url);
  url.pathname = '/share.html';
  url.search = '';
  return c.env.ASSETS.fetch(new Request(url.toString(), { headers: c.req.raw.headers }));
});

app.notFound(async (c) => {
  const { pathname } = new URL(c.req.url);
  if (pathname.startsWith('/api/')) {
    return c.json({ error: 'not_found', message: '接口不存在' }, 404);
  }
  return c.env.ASSETS.fetch(c.req.raw);
});

app.onError((err, c) => {
  console.error('[worker] unhandled error:', err);
  return c.json({ error: 'server_error', message: '服务内部错误' }, 500);
});

export default {
  fetch: app.fetch,
  /** Cron 定时任务：每小时 tick 一次，按设置里的间隔决定是否真正备份 WebDAV */
  scheduled: (controller: ScheduledController, env: Env, ctx: ExecutionContext): void => {
    void controller;
    ctx.waitUntil(handleScheduled(env).catch((error) => console.error('[cron] 备份失败', error)));
  },
};
