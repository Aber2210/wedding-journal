/**
 * 临时测试 Worker：把 Pages Functions 跑成 Workers（配合 `wrangler deploy --temporary`）。
 * 仅用于参数逐项测试，不触线上 Pages 项目与生产 D1（临时部署用一次性资源）。
 *
 * 路由映射（与 Pages 的 functions/ 目录约定一致）：
 *   /api/*      -> functions/api/[[path]].js
 *   /invite     -> functions/invite.js
 *   /invite/*   -> functions/invite/[[path]].js
 *   其它        -> 静态资产（ASSETS 绑定，run_worker_first 不含它们，通常到不了这里）
 */
import { onRequest as apiHandler } from "../functions/api/[[path]].js";
import { onRequest as inviteRoot } from "../functions/invite.js";
import { onRequest as inviteHandler } from "../functions/invite/[[path]].js";

/* 空 D1 首次使用时自动建表（与 schema.sql 等价，IF NOT EXISTS 幂等） */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS records (
     id TEXT PRIMARY KEY, tbl TEXT NOT NULL, data TEXT NOT NULL,
     sort INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS idx_records_tbl ON records(tbl)`,
  `CREATE INDEX IF NOT EXISTS idx_records_sort ON records(tbl, sort)`,
  `CREATE TABLE IF NOT EXISTS admins (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT, salt TEXT NOT NULL,
     hash TEXT NOT NULL, iters INTEGER NOT NULL DEFAULT 120000,
     sort INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token TEXT PRIMARY KEY, admin_id TEXT NOT NULL, name TEXT NOT NULL,
     created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS invite_config (
     key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0)`,
  /* 媒体三表：此前漏同步 schema.sql，媒体接口在临时 Worker 上会直接 500 */
  `CREATE TABLE IF NOT EXISTS media_groups (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
     cover TEXT, created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS media (
     id TEXT PRIMARY KEY, r2key TEXT NOT NULL UNIQUE, thumb_key TEXT, name TEXT NOT NULL,
     group_id TEXT, kind TEXT NOT NULL DEFAULT 'image', mime TEXT, size INTEGER NOT NULL DEFAULT 0,
     width INTEGER, height INTEGER, duration REAL, sort INTEGER NOT NULL DEFAULT 0,
     note TEXT, tags TEXT, fav INTEGER NOT NULL DEFAULT 0, likes TEXT,
     visibility TEXT NOT NULL DEFAULT 'public', status TEXT NOT NULL DEFAULT 'approved',
     uploader TEXT, taken_at INTEGER, sha256 TEXT, device TEXT, deleted_at INTEGER,
     created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS idx_media_group ON media(group_id, sort)`,
  `CREATE INDEX IF NOT EXISTS idx_media_kind  ON media(kind)`,
  `CREATE INDEX IF NOT EXISTS idx_media_time  ON media(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_media_hash  ON media(sha256)`,
  `CREATE INDEX IF NOT EXISTS idx_media_state ON media(deleted_at, status)`,
  `CREATE TABLE IF NOT EXISTS guest_devices (
     token TEXT PRIMARY KEY, uploads INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS visits (
     id TEXT PRIMARY KEY, ip TEXT, ua TEXT, ref TEXT, time TEXT, extra TEXT, country TEXT, city TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_visits_time ON visits(time)`,
];
let schemaReady = null;
function ensureSchema(env) {
  if (!schemaReady) {
    schemaReady = (async () => {
      for (const sql of SCHEMA) await env.DB.prepare(sql).run();
    })().catch((e) => { schemaReady = null; throw e; });
  }
  return schemaReady;
}

function makeContext(request, env, params, ctx) {
  return {
    request, env, params,
    data: {},
    waitUntil: ctx && ctx.waitUntil ? ctx.waitUntil.bind(ctx) : function () {},
    next: () => (env.ASSETS ? env.ASSETS.fetch(request) : new Response('not found', { status: 404 })),
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const seg = url.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);

    if (seg[0] === 'api') {
      try { await ensureSchema(env); } catch (e) {
        return new Response('schema init failed: ' + e.message, { status: 500 });
      }
      return apiHandler(makeContext(request, env, { path: seg.slice(1) }, ctx));
    }
    if (seg[0] === 'invite' && seg.length === 1) {
      return inviteRoot(makeContext(request, env, {}, ctx));
    }
    if (seg[0] === 'invite') {
      return inviteHandler(makeContext(request, env, { path: seg.slice(1) }, ctx));
    }
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response('not found', { status: 404 });
  },
};
