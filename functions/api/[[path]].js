/**
 * 婚礼记 API 入口（Cloudflare Pages Functions）
 *
 * 路由总览：
 *   /api/health                  健康检查（免鉴权，仅 { ok, db, r2, ts }）
 *   /api/auth/*                  初始化 / 登录登出 / 会话 / 管理员管理      → _api_auth.js
 *   /api/data                    通用记录表 CRUD（records）                  → _api_data.js
 *   /api/invite/*, /api/visit, /api/rsvp   请柬配置/素材与公开上报            → _api_invite.js
 *   /api/backup*, /api/restore   备份导出/下载与事务化恢复                    → _api_backup.js
 *   /api/media/*                 媒体中心（上传/分组/排序/回收站/签名直出）    → _api_media.js
 *   /api/stats, feed, geo, export, visit-del  refer 后台兼容统计              → _api_stats.js
 *   /api/media/file/:id          私密素材签名直出
 *
 * 本文件只负责：CORS 单次计算（P-08）、OPTIONS、请求体总上限预检、健康检查、
 * 分域派发（M-01）与统一异常处理。域实现见同目录 ../_api_*.js，共享工具见 ../_edge.js。
 */
import {
  MAX_JSON_BODY, SEC_HEADERS, randHex, json, fail,
} from '../_edge.js';
import { corsHeaders } from '../_api_core.js';
import { handleAuth } from '../_api_auth.js';
import { handleData } from '../_api_data.js';
import { handleInvite } from '../_api_invite.js';
import { handleBackup } from '../_api_backup.js';
import { handleMedia } from '../_api_media.js';
import { handleStats } from '../_api_stats.js';

/* ---------------- 主入口 ---------------- */
async function handle(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const seg = (context.params && context.params.path ? context.params.path : []).filter(Boolean);
  const method = request.method.toUpperCase();

  /* CORS 只在外层 onRequest 计算一次并通过 context.cors 透传（P-08），
     独立调用 handle 时回退为现场计算。 */
  const cors = context.cors || corsHeaders(env, request);
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const [group, sub] = seg;

  /* 请求体上限：必须在 readBody/formData 之前判断，否则内存已经被吃掉了 */
  const isUpload = (group === 'invite' && sub === 'upload')
    || (group === 'media' && (sub === 'upload' || sub === 'guest'));
  if (!isUpload) {
    const clen = Number(request.headers.get('content-length') || 0);
    if (clen > MAX_JSON_BODY) return fail('请求体过大（上限 64KB）', 413);
  }

  try {
    /* ===== 健康检查（给 uptime 监控用，不返回任何业务数据） ===== */
    if (group === 'health' && method === 'GET') {
      let db = false, r2 = false;
      try { const r = await env.DB.prepare('SELECT 1 AS ok').first(); db = !!(r && r.ok); } catch (e) { }
      try { if (env.INV_ASSETS) { await env.INV_ASSETS.list({ limit: 1 }); r2 = true; } } catch (e) { }
      const okAll = db && (r2 || !env.INV_ASSETS);
      return json({ ok: okAll, db: db, r2: r2, ts: Date.now() }, okAll ? 200 : 503);
    }

    const h = { env, request, url, seg, method, group, sub, context, cors };
    if (group === 'auth') return await handleAuth(h);
    if (group === 'data') return await handleData(h);
    if (group === 'invite' || group === 'visit' || group === 'rsvp') return await handleInvite(h);
    if (group === 'backup' || group === 'restore') return await handleBackup(h);
    if (group === 'media') return await handleMedia(h);
    if (group === 'stats' || group === 'feed' || group === 'geo' || group === 'export' || group === 'visit-del') return await handleStats(h);

    return fail('接口不存在', 404);
  } catch (e) {
    /* 请求体问题：给出准确的 4xx，而不是笼统的 500 */
    if (e && e.status === 413) return fail('请求体过大（上限 64KB）', 413);
    if (e && e.status === 400) return fail('请求体不是合法 JSON', 400);
    /* 内部异常（SQL 语法、绑定名、D1 限制）只写日志，不回显给客户端 */
    const rid = randHex(4);
    console.error('[api] ' + rid, e && e.stack ? e.stack : e);
    return fail('服务内部错误，请稍后重试（编号 ' + rid + '）', 500);
  }
}

export async function onRequest(context) {
  /* P-08：CORS 头每请求只算一次，handle 内直接用 context.cors，出口补头也复用同一份 */
  const cors = corsHeaders(context.env || {}, context.request);
  const ctx = Object.assign({}, context, { cors: cors });
  let res;
  try {
    res = await handle(ctx);
  } catch (e) {
    const rid = randHex(4);
    console.error('[api] ' + rid, e && e.stack ? e.stack : e);
    res = json({ ok: false, error: '服务内部错误，请稍后重试（编号 ' + rid + '）' }, 500);
  }
  const h = new Headers(res.headers || {});
  Object.keys(cors).forEach(function (k) { if (!h.has(k)) h.set(k, cors[k]); });
  Object.keys(SEC_HEADERS).forEach(function (k) { if (!h.has(k)) h.set(k, SEC_HEADERS[k]); });
  return new Response(res.body, { status: res.status, headers: h });
}
