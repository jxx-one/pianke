-- 0001_init.sql · notes 初始表结构
-- 时间统一存毫秒时间戳（INTEGER）
-- content 存富文本 HTML；color 是便笺纸颜色；attachments 存附件元数据，
-- 二进制本体默认放 R2（未绑定 R2 时降级存 D1 的 attachment_blobs，单文件 ≤ 2MB）。

CREATE TABLE IF NOT EXISTS notes (
  id         TEXT    PRIMARY KEY,
  title      TEXT    NOT NULL DEFAULT '',
  content    TEXT    NOT NULL DEFAULT '',
  tags       TEXT    NOT NULL DEFAULT '[]',
  color      TEXT    NOT NULL DEFAULT 'yellow',
  pinned     INTEGER NOT NULL DEFAULT 0,
  archived   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notes_list
  ON notes (archived, pinned DESC, updated_at DESC);

-- 单用户设置表：账号 / 密码哈希 / 盐 / 站点偏好
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 登录失败计数（简易限流，按 IP + 时间窗口）
CREATE TABLE IF NOT EXISTS login_attempts (
  ip TEXT    NOT NULL,
  at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_ip ON login_attempts (ip, at);

-- 附件元数据（图片 / 视频 / 其他文件）
CREATE TABLE IF NOT EXISTS attachments (
  id         TEXT    PRIMARY KEY,
  note_id    TEXT,
  name       TEXT    NOT NULL,
  mime       TEXT    NOT NULL,
  size       INTEGER NOT NULL,
  storage    TEXT    NOT NULL DEFAULT 'r2',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attachments_note ON attachments (note_id);

-- 降级存储：没有绑定 R2 时，小文件直接放 D1（单文件 ≤ 2MB）
CREATE TABLE IF NOT EXISTS attachment_blobs (
  id   TEXT PRIMARY KEY,
  data BLOB NOT NULL
);
