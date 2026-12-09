/**
 * Worker 运行时绑定的类型定义。
 * 与 wrangler.jsonc 中的 bindings 一一对应。
 */
export interface Env {
  /** D1 数据库（wrangler.jsonc → d1_databases.binding = "DB"） */
  DB: D1Database;
  /** Workers Static Assets 绑定（wrangler.jsonc → assets.binding = "ASSETS"） */
  ASSETS: Fetcher;
  /**
   * 会话签名密钥 & 密码哈希 pepper。
   * 生产环境由 GitHub Secret 注入（wrangler-action 的 secrets），本地放在 .dev.vars。
   */
  SESSION_SECRET: string;
  /** 可选：部署环境标记 */
  ENVIRONMENT?: string;
  /** 可选：R2 存储桶，绑定后图片/视频/文件上传到 R2；未绑定时降级存 D1（≤2MB） */
  MEDIA?: R2Bucket;
}

/** attachments 表的一行 */
export interface AttachmentRow {
  id: string;
  note_id: string | null;
  name: string;
  mime: string;
  size: number;
  storage: string;
  created_at: number;
}

/** 数据库中的一行 notes */
export interface NoteRow {
  id: string;
  title: string;
  content: string;
  tags: string;
  color: string;
  title_mode?: string;
  pinned: number;
  archived: number;
  created_at: number;
  updated_at: number;
}

/** 对外的笔记结构（camelCase） */
export interface Note {
  id: string;
  title: string;
  content: string;
  tags: string[];
  color: string;
  titleMode: 'auto' | 'custom';
  pinned: boolean;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

/** settings 表的一行 */
export interface PasswordRecordRow {
  key: string;
  value: string;
}

/** 列表项：不带正文，避免一次拉太多数据 */
export interface NoteSummary {
  id: string;
  title: string;
  excerpt: string;
  tags: string[];
  color: string;
  titleMode: 'auto' | 'custom';
  pinned: boolean;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}
