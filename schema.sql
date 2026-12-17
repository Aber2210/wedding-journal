-- 婚礼记 · Cloudflare D1 建表脚本
-- 执行：wrangler d1 execute wedding-journal --file=./schema.sql
--
-- 说明：婚礼记的业务表（物品/宾客/事项 等）字段由前端 FIELDS 动态定义，
-- 数据量在婚礼量级（数百行），因此采用「通用 records 表 + JSON data」存储，
-- 排序与所属表建索引；鉴权/会话/请柬配置/访问统计则单独建表。
-- 若后续数据量增大，可按 tbl 拆成独立规范化表，API 层无需改动业务代码。

-- ============ 业务数据（通用表） ============
CREATE TABLE IF NOT EXISTS records (
  id         TEXT PRIMARY KEY,      -- 行 ID（前端 _id）
  tbl        TEXT NOT NULL,         -- 逻辑表名：settings/tasks/goods/guests/staff/flow/expense/moments/rsvp/gifts
  data       TEXT NOT NULL,         -- 该行全部字段的 JSON
  sort       INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_records_tbl  ON records(tbl);
CREATE INDEX IF NOT EXISTS idx_records_sort ON records(tbl, sort);

-- ============ 登录鉴权 ============
-- 管理员：密码以「盐 + PBKDF2 哈希」保存，绝不明文
CREATE TABLE IF NOT EXISTS admins (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  color      TEXT,
  salt       TEXT NOT NULL,
  hash       TEXT NOT NULL,
  iters      INTEGER NOT NULL DEFAULT 120000,
  sort       INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- 会话：登录成功后下发 token，服务端校验
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  admin_id   TEXT NOT NULL,
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

-- ============ 请柬（邀请函） ============
-- 请柬配置：整份 __WEDDING_CONFIG__ 以 JSON 存放（键 'inviteConfig'），
-- 也可按 key 存其它请柬相关设置
CREATE TABLE IF NOT EXISTS invite_config (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- ============ 媒体中心（R2 存文件，D1 存元数据） ============
-- 媒体分组（相册）。删除分组时把组内素材移到「未分组」，不删文件。
CREATE TABLE IF NOT EXISTS media_groups (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  sort       INTEGER NOT NULL DEFAULT 0,
  cover      TEXT,                     -- 封面用的 media.id
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- 媒体元数据。r2key 与 R2 对象一一对应；sort 用于同组内手动排序。
-- visibility: public = 走 /invite/uploads/<key>（可被请柬直接引用）
--             private = 走 /api/media/file/<id>?e=&s=（HMAC 签名，2 小时有效）
CREATE TABLE IF NOT EXISTS media (
  id         TEXT PRIMARY KEY,
  r2key      TEXT NOT NULL UNIQUE,
  thumb_key  TEXT,                     -- 320px 缩略图的 R2 key（为空则用原图）
  name       TEXT NOT NULL,
  group_id   TEXT,                     -- NULL = 未分组
  kind       TEXT NOT NULL DEFAULT 'image',   -- image | audio | video | file
  mime       TEXT,
  size       INTEGER NOT NULL DEFAULT 0,
  width      INTEGER,
  height     INTEGER,
  duration   REAL,
  sort       INTEGER NOT NULL DEFAULT 0,
  note       TEXT,                     -- 描述 / 备注
  tags       TEXT,                     -- JSON 数组
  fav        INTEGER NOT NULL DEFAULT 0,   -- 收藏（原「美好时光」的收藏）
  likes      TEXT,                         -- 点赞人姓名 JSON 数组
  visibility TEXT NOT NULL DEFAULT 'public',
  status     TEXT NOT NULL DEFAULT 'approved',  -- approved | pending（宾客上传待审核）
  uploader   TEXT,                              -- 上传者姓名（宾客上传时记录）
  source     TEXT,                              -- 来源：guest = 宾客上传、admin = 管理员上传（日配额只统计 guest）
  taken_at   INTEGER,                           -- 拍摄时间（EXIF），缺失时前端回落 created_at
  sha256     TEXT,                              -- 内容指纹，用于重复上传检测
  device     TEXT,                              -- 宾客设备指纹（HMAC），用于配额与拉黑
  deleted_at INTEGER,                           -- 软删除时间（回收站，30 天后清理）
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_media_group ON media(group_id, sort);
CREATE INDEX IF NOT EXISTS idx_media_kind  ON media(kind);
CREATE INDEX IF NOT EXISTS idx_media_time  ON media(created_at);
CREATE INDEX IF NOT EXISTS idx_media_hash  ON media(sha256);
CREATE INDEX IF NOT EXISTS idx_media_state ON media(deleted_at, status);

-- 宾客上传设备：按设备做配额与拉黑，token 存的是客户端随机 ID 的 HMAC
CREATE TABLE IF NOT EXISTS guest_devices (
  token      TEXT PRIMARY KEY,
  uploads    INTEGER NOT NULL DEFAULT 0,
  blocked    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- 请柬访问统计（refer 项目 /api/visit 写入）
CREATE TABLE IF NOT EXISTS visits (
  id         TEXT PRIMARY KEY,
  ip         TEXT,
  ua         TEXT,
  ref        TEXT,
  time       TEXT,
  extra      TEXT,
  country    TEXT,
  city       TEXT
);
CREATE INDEX IF NOT EXISTS idx_visits_time ON visits(time);

-- ============ 迁移版本记录（A-06） ============
-- 每条 migrations/NNNN_*.sql 执行成功后写入一行（见 migrations/README.md）
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL DEFAULT 0
);
