export interface SessionInfo {
  setupRequired: boolean;
  authenticated: boolean;
  username: string | null;
  mediaStorage: 'r2' | 'd1';
  maxUploadBytes: number;
  version: string;
}

export interface NoteSummary {
  id: string;
  title: string;
  excerpt: string;
  tags: string[];
  color: string;
  titleMode: "auto" | "custom";
  pinned: boolean;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface Note {
  id: string;
  title: string;
  content: string;
  tags: string[];
  color: string;
  titleMode: "auto" | "custom";
  pinned: boolean;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface Attachment {
  id: string;
  noteId: string | null;
  name: string;
  mime: string;
  size: number;
  storage: 'r2' | 'd1';
  createdAt: number;
  url: string;
}

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function parseBody(text: string): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const data = (JSON.parse(text) as unknown);
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers,
  });

  const text = await response.text();
  const data = parseBody(text);

  if (!response.ok) {
    const code = typeof data?.error === 'string' ? data.error : 'http_error';
    const message =
      typeof data?.message === 'string' ? data.message : `请求失败（HTTP ${response.status}）`;
    throw new ApiError(response.status, code, message);
  }

  return data as T;
}

export const api = {
  session(): Promise<SessionInfo> {
    return request<SessionInfo>('/api/session');
  },

  setup(username: string, password: string): Promise<{ ok: boolean; username: string }> {
    return request('/api/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },

  login(username: string, password: string): Promise<{ ok: boolean; username: string }> {
    return request('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return request('/api/logout', { method: 'POST' });
  },

  changePassword(currentPassword: string, password: string): Promise<{ ok: boolean }> {
    return request('/api/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, password }),
    });
  },

  async listNotes(query: string, archived: boolean): Promise<NoteSummary[]> {
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    if (archived) params.set('archived', '1');
    const suffix = params.toString() ? `?${params.toString()}` : '';
    const data = await request<{ notes: NoteSummary[] }>(`/api/notes${suffix}`);
    return data.notes;
  },

  async getNote(id: string): Promise<Note> {
    const data = await request<{ note: Note }>(`/api/notes/${encodeURIComponent(id)}`);
    return data.note;
  },

  async createNote(color?: string): Promise<Note> {
    const data = await request<{ note: Note }>('/api/notes', {
      method: 'POST',
      body: JSON.stringify(color ? { content: '', color } : { content: '' }),
    });
    return data.note;
  },

  async updateNote(
    id: string,
    patch: {
      content?: string;
      color?: string;
      pinned?: boolean;
      archived?: boolean;
      title?: string;
      titleMode?: "auto" | "custom";
    },
  ): Promise<Note> {
    const data = await request<{ note: Note }>(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return data.note;
  },

  deleteNote(id: string): Promise<{ ok: boolean }> {
    return request(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  exportUrl(): string {
    return '/api/export';
  },

  /** 用 XHR 以便拿到上传进度 */
  uploadAttachment(file: File, noteId: string, onProgress?: (ratio: number) => void): Promise<Attachment> {
    return new Promise<Attachment>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/attachments?noteId=${encodeURIComponent(noteId)}`);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));

      if (onProgress && xhr.upload) {
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
        };
      }

      xhr.onload = () => {
        const data = parseBody(xhr.responseText);
        if (xhr.status >= 200 && xhr.status < 300 && data?.attachment) {
          resolve(data.attachment as unknown as Attachment);
          return;
        }
        const code = typeof data?.error === 'string' ? data.error : 'upload_failed';
        const message =
          typeof data?.message === 'string' ? data.message : `上传失败（HTTP ${xhr.status}）`;
        reject(new ApiError(xhr.status, code, message));
      };
      xhr.onerror = () => reject(new ApiError(0, 'network_error', '网络异常，上传失败'));
      xhr.onabort = () => reject(new ApiError(0, 'aborted', '上传已取消'));
      xhr.send(file);
    });
  },
};

/* ------------------------- 设置 / 版本历史 / 分享 ------------------------- */

export interface WebDavSettings {
  enabled: boolean;
  url: string;
  username: string;
  path: string;
  intervalHours: number;
  retention: number;
  passwordSet: boolean;
  lastRunAt: number;
  lastCronAt: number;
  lastStatus: string;
}

export interface AppSettings {
  siteName: string;
  siteDescription: string;
  /** 新建便笺时的默认颜色（预设色名或 #rrggbb） */
  defaultNoteColor: string;
  editorFontSize: number;
  editorLineHeight: number;
  editorFontFamily: "sans" | "serif";
  autosaveDelayMs: number;
  syncIntervalSeconds: number;
  historyIntervalMinutes: number;
  historyRetention: number;
  shareDefaultExpiryDays: number;
  shareTokenLength: number;
  sharePathPrefix: string;
  sessionDays: number;
  backgrounds: BackgroundState;
  webdav: WebDavSettings;
}

export interface VersionMeta {
  id: string;
  noteId: string;
  title: string;
  preview: string;
  reason: string;
  createdAt: number;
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

export interface SiteConfig {
  siteName: string;
  siteDescription: string;
  backgrounds: BackgroundState;
  version: string;
}

export interface BackgroundState {
  login: number;
  app: number;
  overlay: number;
}


export const extraApi = {
  async config(): Promise<SiteConfig> {
    return request<SiteConfig>("/api/config");
  },

  async getSettings(): Promise<AppSettings> {
    const data = await request<{ settings: AppSettings }>("/api/settings");
    return data.settings;
  },

  async saveSettings(patch: Record<string, unknown>): Promise<AppSettings> {
    const data = await request<{ settings: AppSettings }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
    return data.settings;
  },

  /** 应用全局颜色：把所有便笺（含归档）统一换成这个颜色，返回被改动的条数 */
  async applyColorToAllNotes(color: string): Promise<{ color: string; updated: number }> {
    const data = await request<{ ok: boolean; color: string; updated: number }>("/api/notes/color", {
      method: "POST",
      body: JSON.stringify({ color }),
    });
    return { color: data.color, updated: data.updated };
  },

  async listVersions(noteId: string): Promise<VersionMeta[]> {
    const data = await request<{ versions: VersionMeta[] }>(
      `/api/notes/${encodeURIComponent(noteId)}/versions`,
    );
    return data.versions;
  },

  async createVersion(noteId: string): Promise<VersionMeta> {
    const data = await request<{ version: VersionMeta }>(
      `/api/notes/${encodeURIComponent(noteId)}/versions`,
      { method: "POST" },
    );
    return data.version;
  },

  async deleteVersion(noteId: string, versionId: string): Promise<void> {
    await request(`/api/notes/${encodeURIComponent(noteId)}/versions/${encodeURIComponent(versionId)}`, {
      method: "DELETE",
    });
  },

  async restoreVersion(noteId: string, versionId: string): Promise<Note> {
    const data = await request<{ note: Note }>(
      `/api/notes/${encodeURIComponent(noteId)}/versions/${encodeURIComponent(versionId)}/restore`,
      { method: "POST" },
    );
    return data.note;
  },

  async listShares(): Promise<ShareInfo[]> {
    const data = await request<{ shares: ShareInfo[] }>("/api/shares");
    return data.shares;
  },

  async createShare(input: {
    noteId: string;
    password?: string;
    expiresInDays?: number;
  }): Promise<ShareInfo> {
    const data = await request<{ share: ShareInfo }>("/api/shares", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return data.share;
  },

  async revokeShare(id: string): Promise<void> {
    await request(`/api/shares/${encodeURIComponent(id)}/revoke`, { method: "POST" });
  },

  async deleteShare(id: string): Promise<void> {
    await request(`/api/shares/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  async importJson(payload: unknown, mode: "merge" | "replace"): Promise<{ imported: number; skipped: number }> {
    return request(`/api/import?mode=${mode}`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async pruneAttachments(): Promise<number> {
    const data = await request<{ removed: number }>("/api/attachments/prune", { method: "POST" });
    return data.removed;
  },

  async selftestCron(): Promise<{ ok: boolean; webdav: WebDavSettings }> {
    return request('/api/backup/selftest', { method: 'POST' });
  },

  async runBackup(): Promise<{ ok: boolean; message: string; webdav: WebDavSettings }> {
    return request("/api/backup/run", { method: "POST" });
  },

  /** 上传背景图（登录页 / 笔记页） */
  uploadBackground(target: "login" | "app", file: File): Promise<{ settings: AppSettings; url: string }> {
    return request(`/api/settings/background?target=${target}`, {
      method: "POST",
      headers: { "Content-Type": file.type || "image/jpeg" },
      body: file,
    });
  },

  async deleteBackground(target: "login" | "app"): Promise<AppSettings> {
    const data = await request<{ settings: AppSettings }>(`/api/settings/background/${target}`, {
      method: "DELETE",
    });
    return data.settings;
  },

  backgroundUrl(target: "login" | "app", version: number): string {
    return `/api/public/background/${target}?v=${version}`;
  },
};





