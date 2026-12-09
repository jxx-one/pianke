-- 0003_title_mode_backgrounds.sql
-- 标题模式：auto = 取正文第一行；custom = 右键重命名后的自定义标题
ALTER TABLE notes ADD COLUMN title_mode TEXT NOT NULL DEFAULT 'auto';

-- 背景图（登录页 / 笔记页）：未绑定 R2 时存这里
CREATE TABLE IF NOT EXISTS background_blobs (
  target     TEXT    PRIMARY KEY,
  mime       TEXT    NOT NULL,
  data       BLOB    NOT NULL,
  updated_at INTEGER NOT NULL
);
