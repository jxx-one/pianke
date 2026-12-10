/** 手动跟随重定向：fetch 自动跟随时会把 PUT 改成 GET，WebDAV 会因此死循环 */
async function davFetch(url: string, init: RequestInit, maxHops = 3): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= maxHops; hop += 1) {
    const response = await fetch(current, { ...init, redirect: 'manual' });
    if (response.status < 300 || response.status >= 400) return response;

    const location = response.headers.get('Location');
    if (!location) {
      throw new Error(`WebDAV 返回 ${response.status} 重定向但没有 Location，请检查地址`);
    }
    if (hop === maxHops) {
      throw new Error(`WebDAV 重定向次数过多，最后一次跳到 ${location}（地址可能缺少结尾斜杠，或被反代/登录页接管）`);
    }
    current = new URL(location, current).toString();
  }
  throw new Error('WebDAV 重定向次数过多');
}
import type { Env } from './types';
import { exportAllNotes } from './db';
import { loadSettings, markBackupRun, markCronHeartbeat, webdavPassword, type WebDavSettings } from './settings';

/** WebDAV 备份：手动触发 + Cron 定时（wrangler.jsonc 里每小时 tick，按设置的小时间隔执行） */

export interface BackupResult {
  ok: boolean;
  message: string;
  file?: string;
  removed?: number;
  /** 清理旧备份时的失败原因（上传本身可能仍成功） */
  pruneError?: string;
  skipped?: boolean;
}

function basicAuth(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] as number);
  return `Basic ${btoa(binary)}`;
}

function folderUrl(dav: WebDavSettings): string {
  const base = dav.url.replace(/\/+$/, '');
  const dir = dav.path.replace(/^\/+/, '').replace(/\/+$/, '');
  return dir ? `${base}/${dir}/` : `${base}/`;
}

export function buildBackupPayload(siteName: string, notes: unknown[]): string {
  return JSON.stringify(
    {
      app: 'notes',
      version: 1,
      exportedAt: new Date().toISOString(),
      siteName,
      count: notes.length,
      notes,
    },
    null,
    2,
  );
}

interface RemoteBackup {
  name: string;
  /** 解析后的绝对 URL，可直接 fetch */
  url: string;
}

/**
 * PROPFIND 返回的 href 有三种形态：完整 URL（mod_dav）、只有绝对路径
 * （Nextcloud / 坚果云 / InfiniCLOUD 的 /remote.php/dav/...）、相对当前目录。
 * 后两种直接丢给 fetch 会抛 Failed to parse URL —— 之前删不掉旧备份就是这个原因，
 * 异常又被吞掉，所以面板上永远显示「备份成功」。
 */
function resolveDavHref(href: string, base: string): string {
  try {
    return new URL(href, base).toString();
  } catch {
    return href;
  }
}

async function propfindBackups(
  dav: WebDavSettings,
  password: string,
): Promise<{ backups: RemoteBackup[]; listed: boolean }> {
  const base = folderUrl(dav);
  const response = await davFetch(base, {
    method: 'PROPFIND',
    headers: {
      Authorization: basicAuth(dav.username, password),
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getcontentlength/></d:prop></d:propfind>',
  });
  if (!response.ok) throw new Error(`PROPFIND 失败：HTTP ${response.status}`);
  const xml = await response.text();

  // 响应里有多少个 <d:response>：用来区分「目录里确实没旧文件」和「服务器没给列表」
  const listed = (xml.match(/<(?:[A-Za-z0-9_.-]+:)?response(?:\s[^>]*)?>/gi) ?? []).length > 1;

  const backups: RemoteBackup[] = [];
  const pattern = /<[^>]*href[^>]*>([^<]+)<\/[^>]*href[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null) {
    const raw = match[1];
    if (!raw) continue;
    const href = raw.trim().replace(/&amp;/g, '&');
    let name: string;
    try {
      name = decodeURIComponent(href).replace(/\/+$/, '').split('/').pop() ?? '';
    } catch {
      continue;
    }
    if (!name.startsWith('notes-backup-') || !name.endsWith('.json')) continue;
    backups.push({ name, url: resolveDavHref(href, base) });
  }
  return { backups, listed };
}

interface PruneResult {
  removed: number;
  /** 清理失败或无法判断时的说明 */
  error?: string;
}

/** 按保留份数删除旧备份 */
async function pruneRemote(dav: WebDavSettings, password: string): Promise<PruneResult> {
  const { backups, listed } = await propfindBackups(dav, password);
  if (!listed) {
    return {
      removed: 0,
      error: 'PROPFIND 没有返回目录条目，无法清理旧备份（检查地址是否指向目录、末尾带 /，以及网盘是否支持 Depth: 1）',
    };
  }
  if (backups.length <= dav.retention) return { removed: 0 };

  const sorted = [...backups].sort((a, b) => (a.name < b.name ? 1 : -1));
  const stale = sorted.slice(dav.retention);
  let removed = 0;
  const failures: string[] = [];
  for (const item of stale) {
    try {
      const res = await davFetch(item.url, {
        method: 'DELETE',
        headers: { Authorization: basicAuth(dav.username, password) },
      });
      if (res.ok || res.status === 404) removed += 1;
      else failures.push(`${item.name}（HTTP ${res.status}）`);
    } catch (error) {
      failures.push(`${item.name}（${error instanceof Error ? error.message : '网络错误'}）`);
    }
  }
  if (failures.length === 0) return { removed };
  const detail = failures.slice(0, 2).join('、');
  return { removed, error: `清理失败 ${failures.length} 份：${detail}${failures.length > 2 ? ' 等' : ''}` };
}

/** 允许提前执行的宽限，抵消 cron tick 与到期点错位 */
const DUE_GRACE_MS = 5 * 60_000;

export async function runBackup(env: Env, options: { force?: boolean } = {}): Promise<BackupResult> {
  const settings = await loadSettings(env);
  const dav = settings.webdav;

  if (!dav.url) return { ok: false, message: '未配置 WebDAV 地址' };
  if (!dav.enabled && !options.force) return { ok: false, message: 'WebDAV 备份未启用' };

  // Cron 每 15 分钟 tick 一次；允许比「到期点」提前 5 分钟执行，
  // 否则像 16:31 手动备份 + 1 小时间隔，会一路错过 17:00/17:15，拖到 18:00 才跑。
  if (!options.force && dav.lastRunAt > 0) {
    const dueAt = dav.lastRunAt + dav.intervalHours * 3_600_000 - DUE_GRACE_MS;
    if (Date.now() < dueAt) return { ok: true, message: '未到备份时间', skipped: true };
  }

  const password = await webdavPassword(env);
  const notes = await exportAllNotes(env.DB);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `notes-backup-${stamp}.json`;
  const payload = buildBackupPayload(settings.siteName, notes);

  let uploadStatus = 0;
  try {
    const response = await davFetch(folderUrl(dav) + fileName, {
      method: 'PUT',
      headers: {
        Authorization: basicAuth(dav.username, password),
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: payload,
    });
    uploadStatus = response.status;
    if (!response.ok) {
      const message = `上传失败：HTTP ${response.status}`;
      await markBackupRun(env, message);
      return { ok: false, message };
    }
  } catch (error) {
    const message = `上传失败：${error instanceof Error ? error.message : '网络错误'}`;
    await markBackupRun(env, message);
    return { ok: false, message };
  }

  let prune: PruneResult = { removed: 0 };
  try {
    prune = await pruneRemote(dav, password);
  } catch (error) {
    prune = { removed: 0, error: `清理旧备份失败：${error instanceof Error ? error.message : '网络错误'}` };
  }

  let message = `成功：${fileName}（${notes.length} 篇${prune.removed > 0 ? `，清理 ${prune.removed} 份旧备份` : ''}）`;
  if (prune.error) message += `；${prune.error}`;
  await markBackupRun(env, message);
  return { ok: true, message, file: fileName, removed: prune.removed, pruneError: prune.error };
}

/** Cron 入口：每小时触发一次，是否真正备份由 intervalHours 决定 */
export async function handleScheduled(env: Env): Promise<void> {
  // 先记心跳：设置页据此判断 Cloudflare 侧的 Cron 是否真的在触发
  await markCronHeartbeat(env);

  const settings = await loadSettings(env);
  if (!settings.webdav.enabled || !settings.webdav.url) return;
  const result = await runBackup(env);
  console.log('[backup]', result.message);
}


