-- 0001 · 媒体中心从首版升级到当前版本（仅老库需要执行一次）
-- 版本记录：INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES ('0001_media_v2', strftime('%s','now'));
-- 新建库直接用 schema.sql 即可，不需要跑这个文件。
--
-- 用法：
--   npx wrangler d1 execute wedding-journal --file=./migrations/0001_media_v2.sql
-- 说明：SQLite 不支持 ADD COLUMN IF NOT EXISTS。若某列已存在，该行会报
--       "duplicate column name"，忽略它继续执行其余行即可。

ALTER TABLE media ADD COLUMN fav        INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media ADD COLUMN likes      TEXT;
ALTER TABLE media ADD COLUMN thumb_key  TEXT;
ALTER TABLE media ADD COLUMN status     TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE media ADD COLUMN uploader   TEXT;
ALTER TABLE media ADD COLUMN taken_at   INTEGER;
ALTER TABLE media ADD COLUMN sha256     TEXT;
ALTER TABLE media ADD COLUMN deleted_at INTEGER;
ALTER TABLE media ADD COLUMN device     TEXT;

CREATE INDEX IF NOT EXISTS idx_media_hash  ON media(sha256);
CREATE INDEX IF NOT EXISTS idx_media_state ON media(deleted_at, status);

CREATE TABLE IF NOT EXISTS guest_devices (
  token      TEXT PRIMARY KEY,
  uploads    INTEGER NOT NULL DEFAULT 0,
  blocked    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
