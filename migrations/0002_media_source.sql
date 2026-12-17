-- 0002 · 媒体来源字段：宾客上传日配额只统计宾客来源（此前用 uploader != '' 把管理员上传也算进去）
-- 用法：npx wrangler d1 execute wedding-journal --file=./migrations/0002_media_source.sql
-- 版本记录：INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES ('0002_media_source', strftime('%s','now'));
-- 注意：SQLite 不支持 ADD COLUMN IF NOT EXISTS；若列已存在会报 duplicate column name，可忽略后继续执行回填 UPDATE。
ALTER TABLE media ADD COLUMN source TEXT;
UPDATE media SET source = CASE
  WHEN name LIKE '宾客·%' OR (device IS NOT NULL AND device <> '') THEN 'guest'
  ELSE 'admin'
END WHERE source IS NULL;
