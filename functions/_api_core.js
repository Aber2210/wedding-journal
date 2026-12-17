/**
 * 婚礼记 · Cloudflare Pages Functions API
 *
 * 路由（均在 /api/ 下）：
 *   POST /api/auth/init          初始化首个管理员（必须配置 BOOTSTRAP_TOKEN，且仅在 admins 为空时可用）
 *   POST /api/auth/login         登录 -> 下发会话 token
 *   POST /api/auth/logout        登出
 *   GET  /api/auth/me            当前登录态
 *   GET  /api/auth/admins        管理员列表（不含哈希）
 *   POST /api/auth/admins        新增管理员
 *   PATCH /api/auth/admins       改资料/改密码
 *   DELETE /api/auth/admins      删除管理员
 *
 *   GET    /api/data?tbl=goods   读取某张表
 *   POST   /api/data             新增行 { tbl, id?, data }
 *   PUT    /api/data             更新行 { tbl, id, data }
 *   DELETE /api/data?tbl=&id=    删除行
 *
 *   GET  /api/invite/config      请柬配置（公开，用于注入请柬页）
 *   PUT  /api/invite/config      保存请柬配置（需登录）
 *   POST /api/visit              记录访问（公开，refer 请柬用）
 *   POST /api/rsvp               提交回执/祝福（公开，refer 请柬用）
 *   GET  /api/stats?token=       统计（refer 后台用）
 *   GET  /api/feed?token=        动态流（refer 后台用）
 *   GET  /api/geo?token=         地理分布（refer 后台用）
 *   GET  /api/export?token=&t=   CSV 导出（refer 后台用）
 */

import {
  hex, safeEqual, parseCookie, fail, hmacHex, gateCookieState
} from './_edge.js';

const SESSION_TTL = 2 * 60 * 60 * 1000; // 会话 2 小时
const SESSION_MAX = 7 * 24 * 60 * 60 * 1000; // 会话绝对上限 7 天
const PBKDF2_ITERS = 120000;
const MAX_UPLOAD = 25 * 1024 * 1024;    // 单文件上限（防止 formData 解析时 OOM）
const MIN_PWD = 8;                      // 新建/修改口令的最小长度
const MAX_RESTORE_BODY = 8 * 1024 * 1024; // 恢复备份请求体上限
const MAX_RESTORE_ROWS = 3000;          // 单次恢复记录上限
const MAX_IMAGE_UPLOAD = 15 * 1024 * 1024; // 图片上限（G-04：统一命名）
const MAX_THUMB_UPLOAD = 400 * 1024;      // 缩略图上限
const MAX_FORM_SLACK = 128 * 1024;        // multipart 边界/其它字段冗余
const TABLES = ['settings', 'tasks', 'goods', 'guests', 'staff', 'flow', 'expense', 'moments', 'rsvp', 'gifts'];
/* 访客地理：无城市只有国家码时显示中文名（避免看板出现 "China · CN"） */
const COUNTRY_CN = {
  CN: '中国', HK: '中国香港', MO: '中国澳门', TW: '中国台湾',
  JP: '日本', KR: '韩国', SG: '新加坡', MY: '马来西亚', TH: '泰国', VN: '越南', ID: '印度尼西亚', PH: '菲律宾', IN: '印度',
  US: '美国', CA: '加拿大', GB: '英国', AU: '澳大利亚', NZ: '新西兰', DE: '德国', FR: '法国', IT: '意大利', ES: '西班牙', NL: '荷兰', RU: '俄罗斯', AE: '阿联酋',
};

/* ---------------- 基础工具 ---------------- */
async function pbkdf2(pwd, salt, iters) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(pwd), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: iters || PBKDF2_ITERS, hash: 'SHA-256' },
    key,
    256
  );
  return hex(bits);
}
/**
 * CORS：邀请函后台（/invite/admin.html）可能从别的源打开，
 * 尤其是 file:// —— 这时浏览器发的 Origin 是字符串 "null"，必须显式放行，
 * 否则后台所有 /api 请求都会被拦，表现为一直 loading / 一直转圈。
 *
 * 默认（不配置 ALLOWED_ORIGIN）= 同源，不发送任何 CORS 头。
 * 需要跨域时把来源写进 ALLOWED_ORIGIN（逗号分隔），"*" 表示全放行，
 * "null" 用于显式允许 file:// 调试。
 */
function corsHeaders(env, request) {
  const origin = request.headers.get('Origin');
  const allow = String(env.ALLOWED_ORIGIN || '').trim();
  const list = allow ? allow.split(',').map((s) => s.trim()).filter(Boolean) : [];

  /* 默认（未配置）= 同源。不发送任何 CORS 头，浏览器即按同源策略拦截跨域读取。
     要放行 file:// 必须显式把 "null" 写进 ALLOWED_ORIGIN，不再默认反射任意源。 */
  if (!list.length) return {};

  const h = {
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    vary: 'Origin',
  };
  const isNullOrigin = origin === 'null';

  if (list.includes('*')) {
    h['access-control-allow-origin'] = '*';
  } else if (origin && list.includes(origin)) {
    h['access-control-allow-origin'] = origin;
  } else if (isNullOrigin && list.includes('null')) {
    h['access-control-allow-origin'] = 'null';   // 显式允许 file://
  }
  return h;
}
/* ---------------- 鉴权 ---------------- */
/* 登录限速（单 isolate 内存计数，实现见 _edge.js 的 loginBlocked/loginFail/loginOk，S-04）；
   要严格限速可在 Cloudflare 控制台给 /api/auth/login 配 WAF Rate Limiting 规则 */

function bearer(request) {
  const h = request.headers.get('authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}
async function currentSession(env, request) {
  const token = bearer(request);
  if (!token) return null;
  const row = await env.DB.prepare('SELECT token, admin_id, name, created_at, expires_at FROM sessions WHERE token = ?')
    .bind(token).first();
  if (!row) return null;
  const now = Date.now();
  const born = Number(row.created_at) || 0;
  if (row.expires_at < now || (born && now - born > SESSION_MAX)) {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  /* 滑动续期：只在剩余不足一半时才写库，避免每个请求都产生一次 D1 写入 */
  if (row.expires_at - now < SESSION_TTL / 2) {
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token = ? AND expires_at < ?')
      .bind(now + SESSION_TTL, token, now + SESSION_TTL / 2).run();
  }
  return { token, admin_id: row.admin_id, name: row.name };
}
function safeJsonArr(v) {
  try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
/** 把 R2 对象搬到与可见性匹配的前缀（p/ = 私密、u/ = 公开）。
 *  公开路由只服务 u/，所以私密文件必须真的搬走，而不是只改数据库标记。 */
async function relocateMedia(env, row, prefix, fromTrash) {
  const want = prefix;
  const cur = String(row.r2key || '');
  /* 回收站对象只能留在 x/ 或由「恢复」显式搬回：任何"修正前缀"的调用都不得把
     x/ 搬向 u/（公开）或 p/（私密），否则已删除的素材会以新地址重新可访问。 */
  if (!fromTrash && prefix !== 'x/' && cur.slice(0, 2) === 'x/') return null;
  if (cur.slice(0, 2) === want) return null;
  const newKey = want + cur.slice(2);
  const obj = await env.INV_ASSETS.get(cur);
  if (!obj) return null;

  /* 两阶段搬迁（见 C-01）：本函数只负责「复制到新前缀」，绝不删旧 key。
     删旧 key 交给 DB 更新成功后的 dropRelocatedOld() —— 若 DB UPDATE 失败，
     旧 key 仍在原处，记录继续可用；若反过来先删旧再写库，一次写库失败就永久 404。
     顺序：先搬缩略图，再搬主对象；任一步失败清掉已写入的新副本并抛错。 */
  let thumbKey;
  let thumbMoved = false;
  let newThumbKey = null;
  const tk = row.thumb_key ? want + String(row.thumb_key).slice(2) : null;
  if (row.thumb_key) {
    const tobj = await env.INV_ASSETS.get(row.thumb_key);
    if (tobj) {
      await env.INV_ASSETS.put(tk, tobj.body, {
        httpMetadata: tobj.httpMetadata, customMetadata: tobj.customMetadata,
      });
      thumbMoved = true;
      newThumbKey = tk;
    }
  }
  try {
    await env.INV_ASSETS.put(newKey, obj.body, {
      httpMetadata: obj.httpMetadata, customMetadata: obj.customMetadata,
    });
  } catch (e) {
    try { if (thumbMoved) await env.INV_ASSETS.delete(tk); } catch (x) { }
    throw new Error('切换可见性失败：素材搬迁未完成');
  }
  if (thumbMoved) thumbKey = tk;
  return {
    r2key: newKey, thumbKey: thumbKey,
    oldKey: cur, newThumbKey: newThumbKey,
    oldThumbKey: thumbMoved ? String(row.thumb_key) : null,
  };
}
/** 两阶段搬迁 · 第二阶段：DB 已指向新 key 之后再删旧 key。
   失败只留下旧前缀孤儿（不影响访问，可由 sweep 清理），绝不把错误抛给调用方。 */
async function dropRelocatedOld(env, moved) {
  if (!moved) return;
  try { if (moved.oldKey && moved.oldKey !== moved.r2key) await env.INV_ASSETS.delete(moved.oldKey); } catch (e) { }
  try { if (moved.oldThumbKey && moved.oldThumbKey !== moved.newThumbKey) await env.INV_ASSETS.delete(moved.oldThumbKey); } catch (e) { }
}
/** 两阶段搬迁 · 写库失败时回滚：删掉新副本，旧 key 未动，记录仍可正常访问。 */
async function rollbackRelocated(env, moved) {
  if (!moved) return;
  try { if (moved.r2key) await env.INV_ASSETS.delete(moved.r2key); } catch (e) { }
  try { if (moved.newThumbKey) await env.INV_ASSETS.delete(moved.newThumbKey); } catch (e) { }
}
/** 统一输出媒体对象：私密素材给带签名的临时地址（2 小时），公开素材走 /invite/uploads。 */
async function mediaOut(env, r, now) {
  if (!r) return null;
  const exp = (now || Date.now()) + 2 * 3600 * 1000;
  const isPrivate = r.visibility === 'private';
  /* 回收站里的对象已搬到 x/，公开路由不给，只能走签名地址预览 */
  const isTrashed = !!r.deleted_at;
  const sign = isPrivate || isTrashed;
  const secret = String(env.ADMIN_TOKEN || '');
  const sig = sign && secret.length >= 16 ? await hmacHex(secret, r.id + '.' + exp) : '';
  const url = sign
    ? '/api/media/file/' + r.id + '?e=' + exp + '&s=' + sig
    : '/invite/uploads/' + r.r2key;
  /* 网格只加载 320px 缩略图；没有缩略图（历史导入）才回落原图 */
  let thumbUrl = '';
  if (r.thumb_key) {
    thumbUrl = sign
      ? '/api/media/file/' + r.id + '?e=' + exp + '&s=' + sig + '&t=1'
      : '/invite/uploads/' + r.thumb_key;
  }
  return {
    id: r.id, key: r.r2key, thumbKey: r.thumb_key || '', thumbUrl: thumbUrl,
    name: r.name, groupId: r.group_id || null,
    kind: r.kind || 'image', mime: r.mime || '', size: r.size || 0,
    width: r.width || null, height: r.height || null, duration: r.duration || null,
    sort: r.sort || 0, note: r.note || '', tags: safeJsonArr(r.tags),
    fav: !!r.fav, likes: safeJsonArr(r.likes),
    visibility: r.visibility || 'public',
    status: r.status || 'approved', uploader: r.uploader || '',
    takenAt: r.taken_at || null, deletedAt: r.deleted_at || null,
    createdAt: r.created_at || 0, updatedAt: r.updated_at || 0, url: url,
  };
}

/** 清理回收站里超过保留期的对象。
 *  之前只有 /api/media/purge 一个入口，而前端从不调用它、项目也没有 cron，
 *  于是被删素材永久留在 R2（见 F-06）。现在由媒体列表请求按需顺带触发一次，
 *  单次上限 50 条，避免一次请求做太多 R2 删除。 */
async function purgeExpiredMedia(env, keepDays, limit) {
  const keep = (typeof keepDays === 'number') ? keepDays : 30;
  const max = Math.min(300, Math.max(1, limit || 50));
  const cutoff = keep < 0 ? Date.now() + 86400000 : Date.now() - keep * 86400000;
  const rows = await env.DB.prepare(
    'SELECT id, r2key, thumb_key FROM media WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT ?'
  ).bind(cutoff, max).all();
  const list = rows.results || [];
  if (!list.length) return 0;
  /* 先并发（限 8）删 R2 对象，再分批 batch 删 D1 行并清分组封面引用：
     旧实现每条记录串行 2 次 D1 往返，清理 50 条 = 100 次往返。 */
  const queue = list.slice();
  const workers = [];
  for (let w = 0; w < Math.min(8, queue.length); w++) {
    workers.push((async function () {
      for (;;) {
        const r = queue.shift();
        if (!r) break;
        try { await env.INV_ASSETS.delete(r.r2key); } catch (e) { /* 对象可能已不存在 */ }
        if (r.thumb_key) { try { await env.INV_ASSETS.delete(r.thumb_key); } catch (e) { /* 忽略 */ } }
      }
    })());
  }
  await Promise.all(workers);
  const now = Date.now();
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50);
    const stmts = [];
    for (const r of part) {
      stmts.push(env.DB.prepare('DELETE FROM media WHERE id = ?').bind(r.id));
      stmts.push(env.DB.prepare('UPDATE media_groups SET cover = NULL, updated_at = ? WHERE cover = ?').bind(now, r.id));
    }
    await env.DB.batch(stmts);
  }
  return list.length;
}

async function requireAuth(env, request) {
  const s = await currentSession(env, request);
  if (!s) return { session: null, res: fail('无权限或令牌已失效', 403) };
  return { session: s, res: null };
}
/** refer 后台用的 ?token= 校验（兼容 refer 原有协议）
 *  安全要求：ADMIN_TOKEN 未配置或短于 16 位时一律拒绝，绝不回退到内置默认值。 */
function adminTokenValue(env) {
  const v = String(env.ADMIN_TOKEN || '').trim();
  return v.length >= 16 ? v : null;
}
/* 短时后台票据（admin-link 下发，默认 1 小时）：t.<exp>.<hmac>。
   避免把长期 ADMIN_TOKEN 明文交给前端并长期留在 localStorage / URL 日志里。 */
const ADMIN_TICKET_TTL = 60 * 60 * 1000;
async function issueAdminTicket(env) {
  const secret = adminTokenValue(env);
  if (!secret) return null;
  const exp = Date.now() + ADMIN_TICKET_TTL;
  const sig = await hmacHex(secret, 'admin-ticket|' + exp);
  return 't.' + exp + '.' + sig;
}
/* 鉴权来源：Authorization: Bearer <长期令牌或短时票据>（推荐）或 ?token=（旧协议兼容）。
   长令牌继续可用（用于手工 curl / 兼容旧页面）；短时票据过期即失效。 */
async function checkAdminToken(env, request) {
  const expected = adminTokenValue(env);
  if (!expected) return false;
  const cands = [];
  const m = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  if (m) cands.push(m[1].trim());
  const qt = new URL(request.url).searchParams.get('token') || '';
  if (qt) cands.push(qt);
  for (const t of cands) {
    if (safeEqual(t, expected)) return true;
    if (t.indexOf('t.') === 0) {
      const parts = t.split('.');
      if (parts.length === 3) {
        const exp = Number(parts[1]);
        if (isFinite(exp) && exp >= Date.now()) {
          const want = await hmacHex(expected, 'admin-ticket|' + parts[1]);
          if (safeEqual(parts[2], want)) return true;
        }
      }
    }
  }
  return false;
}

/** 访问日志只保留去标识化 IP：IPv4 抹掉最后一段，IPv6 只留前 4 组。
 *  统计"来自哪个城市"不需要精确地址，精确地址属于不必要的个人信息。 */
function maskIp(ip) {
  ip = String(ip || '').trim();
  if (!ip) return '';
  if (ip.indexOf('.') >= 0) {
    const p = ip.split('.');
    if (p.length === 4) return p.slice(0, 3).join('.') + '.0';
    return ip;
  }
  if (ip.indexOf(':') >= 0) {
    /* IPv6 必须先展开再截断：压缩写法（::）会跳过零段，若直接取前 4 个非空段，
       第 4 段可能正是接口标识（如 2408:8207:1234::abcd 取到 abcd），
       等于把"只留前 4 组"的承诺做反了。 */
    const halves = ip.split('::');
    const head = halves[0] ? halves[0].split(':').filter(Boolean) : [];
    let full;
    if (halves.length === 1) {
      full = head;
    } else {
      const tail = halves[1] ? halves[1].split(':').filter(Boolean) : [];
      const fill = Math.max(0, 8 - head.length - tail.length);
      full = head.concat(new Array(fill).fill('0'), tail);
    }
    return full.slice(0, 4).join(':') + '::';
  }
  return ip;
}

/** 请柬访问码门禁：配置里没设 accessCode 时视为公开；设了则要求已通过 `?code=` 换取的 cookie。 */
/** 读请柬配置（失败返回空对象，调用方自己决定 fail-open / closed）。 */
async function inviteCfg(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM invite_config WHERE key = 'inviteConfig'").first();
    if (!row || !row.value) return {};
    const o = JSON.parse(row.value);
    return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
  } catch (e) { return {}; }
}
async function inviteCodeOk(env, request) {
  let row;
  try {
    row = await env.DB.prepare("SELECT value FROM invite_config WHERE key = 'inviteConfig'").first();
  } catch (e) {
    /* D1 故障时不能把门禁放开（fail-open）；宁可让回执失败也不能泄露 */
    return false;
  }
  if (!row || !row.value) return true;   // 确实没配置过 → 公开
  let cfg = {};
  /* 配置损坏时不能放开：宁可拒绝回执，也不能让门禁静默失效 */
  try { cfg = JSON.parse(row.value) || {}; } catch (e) { return false; }
  const code = String(cfg.accessCode || '').trim();
  if (!code) return true;
  const cookie = parseCookie(request, 'wb_inv');
  if (!cookie) return false;
  return (await gateCookieState(cookie, code)) !== '';
}
/* ---------------- 公开写接口限速（单 isolate 内存，实现见 _edge.js 的 rateLimited，S-04） ---------------- */

/* ---------------- 业务数据 ---------------- */
async function listRows(env, tbl) {
  if (TABLES.indexOf(tbl) < 0) return null;
  const rs = await env.DB.prepare('SELECT id, data, sort FROM records WHERE tbl = ? ORDER BY sort, id')
    .bind(tbl).all();
  const rows = (rs.results || []).map((r) => {
    let d = {};
    try { d = JSON.parse(r.data); } catch (e) { d = {}; }
    /* 脏数据兜底：若历史上有非对象（字符串/数组）被写进来，
       直接 d._id = ... 会在严格模式下抛错，导致整张表永远 500。 */
    if (!d || typeof d !== 'object' || Array.isArray(d)) d = { __invalid: true };
    d._id = r.id;
    return d;
  });
  return rows;
}
/** 回执行归一化：数据库里是中文列名 + 中文枚举，Console 前端要的是英文键。
 *  这里同时输出两套，历史代码与新版看板都能读。 */
function normRsvp(r) {
  const att = String(r['出席'] || '');
  const attend = att === '出席' ? 'yes' : (att === '缺席' || att === '不出席') ? 'no' : 'maybe';
  return {
    _id: r._id,
    name: r['姓名'] || '',
    count: Number(r['人数']) || 0,
    attend: attend,
    msg: r['留言'] || '',
    time: r['时间'] || '',
    /* 兼容旧字段 */
    姓名: r['姓名'] || '', 人数: Number(r['人数']) || 0,
    出席: att === '不出席' ? '缺席' : att, 留言: r['留言'] || '',
  };
}
/** CSV 单元格：转义引号 + 阻断 Excel/WPS 公式注入（= + - @ 开头） */
function csvCell(v) {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}
async function putRow(env, tbl, id, data, sort) {
  const now = Date.now();
  const body = JSON.stringify(data || {});
  await env.DB.prepare(
    `INSERT INTO records (id, tbl, data, sort, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET data = excluded.data, sort = excluded.sort, updated_at = excluded.updated_at`
  ).bind(id, tbl, body, sort || 0, now).run();
  return id;
}

export {
  ADMIN_TICKET_TTL, COUNTRY_CN, MAX_FORM_SLACK, MAX_IMAGE_UPLOAD, MAX_RESTORE_BODY, MAX_RESTORE_ROWS, MAX_THUMB_UPLOAD, MAX_UPLOAD, MIN_PWD, PBKDF2_ITERS, SESSION_MAX, SESSION_TTL, TABLES, adminTokenValue, bearer, checkAdminToken, corsHeaders, csvCell, currentSession, dropRelocatedOld, inviteCfg, inviteCodeOk, issueAdminTicket, listRows, maskIp, mediaOut, normRsvp, pbkdf2, purgeExpiredMedia, putRow, relocateMedia, requireAuth, rollbackRelocated, safeJsonArr,
};
