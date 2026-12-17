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
  MAX_JSON_BODY, hex, randHex, sha256Hex, safeEqual, parseCookie, clientIp,
  json, ok, fail, SEC_HEADERS, hmacHex, readBytesLimited, readBody, readFormLimited,
  gateCookieState,
} from '../_edge.js';

const SESSION_TTL = 2 * 60 * 60 * 1000; // 会话 2 小时
const SESSION_MAX = 7 * 24 * 60 * 60 * 1000; // 会话绝对上限 7 天
const PBKDF2_ITERS = 120000;
const MAX_UPLOAD = 25 * 1024 * 1024;    // 单文件上限（防止 formData 解析时 OOM）
const MIN_PWD = 8;                      // 新建/修改口令的最小长度
const MAX_RESTORE_BODY = 8 * 1024 * 1024; // 恢复备份请求体上限
const MAX_RESTORE_ROWS = 3000;          // 单次恢复记录上限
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
/* 登录限速（内存版，单 isolate 计数，Pages 多实例时各自为政 —— 属"够用"级防爆破；
   要严格限速可在 Cloudflare 控制台给 /api/auth/login 配 WAF Rate Limiting 规则） */
const _loginFails = new Map(); // ip -> { n, t, until }
function loginBlocked(request) {
  const rec = _loginFails.get(clientIp(request));
  if (!rec || !rec.until) return 0;
  if (Date.now() < rec.until) return Math.ceil((rec.until - Date.now()) / 1000);
  _loginFails.delete(clientIp(request));
  return 0;
}
function loginFail(request) {
  const k = clientIp(request), now = Date.now();
  const rec = _loginFails.get(k) || { n: 0, t: 0, until: 0 };
  if (now - rec.t > 5 * 60 * 1000) rec.n = 0; // 5 分钟窗口外清零
  rec.t = now; rec.n++;
  if (rec.n >= 10) { rec.until = now + 10 * 60 * 1000; rec.n = 0; }
  _loginFails.set(k, rec);
  /* 只清过期项：整表 clear 会被"刷 5000 个 IP"利用来解除所有正在生效的锁定 */
  if (_loginFails.size > 5000) {
    for (const [key, v] of _loginFails) {
      if (!v.until || now > v.until) _loginFails.delete(key);
    }
    /* 大量 IP 同时处于锁定/窗口中时，按插入顺序淘汰最旧项，避免每次登录都全表扫描 */
    while (_loginFails.size > 5000) _loginFails.delete(_loginFails.keys().next().value);
  }
}
function loginOk(request) { _loginFails.delete(clientIp(request)); }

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
  if (!s) return { session: null, res: fail('forbidden', 403) };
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
/* ---------------- 公开写接口限速（单 isolate 内存，够用级） ---------------- */
const _rl = new Map();
function rateLimited(request, bucket, max, windowMs) {
  const k = bucket + '|' + clientIp(request);
  const now = Date.now();
  let rec = _rl.get(k);
  if (!rec || now - rec.t > windowMs) rec = { n: 0, t: now };
  rec.n++; rec.t = now;
  _rl.set(k, rec);
  if (_rl.size > 5000) {
    for (const [key, v] of _rl) { if (now - v.t > windowMs) _rl.delete(key); }
    /* 若仍有大量未过期键（多 IP/多 bucket），按插入顺序淘汰最旧项：
       只清过期键时表会一直 > 5000，此后每个请求都要全表扫描一次。 */
    while (_rl.size > 5000) _rl.delete(_rl.keys().next().value);
  }
  return rec.n > max;
}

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

/* ---------------- 主入口 ---------------- */
async function handle(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const seg = (context.params && context.params.path ? context.params.path : []).filter(Boolean);
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(env, request) });

  const cors = corsHeaders(env, request);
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

    /* ===== 鉴权 ===== */
    if (group === 'auth') {
      // 初始化首个管理员
      if (sub === 'init' && method === 'POST') {
        /* 必须配 BOOTSTRAP_TOKEN 才允许初始化：否则 D1 刚建好、管理员还没创建的
           窗口期内，任何访客都能抢先注册成管理员（空库匿名抢注）。 */
        const boot = String(env.BOOTSTRAP_TOKEN || '').trim();
        if (boot.length < 16) return fail('未配置 BOOTSTRAP_TOKEN（至少 16 位），已禁止初始化', 503);
        if (rateLimited(request, 'init', 10, 10 * 60 * 1000)) return fail('尝试次数过多，请稍后再试', 429);
        const b = await readBody(request);
        if (!safeEqual(String(b.token || ''), boot)) return fail('bootstrap token 不正确', 403);
        const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM admins').first();
        if ((cnt && cnt.c) > 0) return fail('已初始化，请先登录', 409);
        const name = String(b.name || '主人家').trim().slice(0, 40);
        const pwd = String(b.pwd || '').trim();
        if (pwd.length < MIN_PWD) return fail('密码至少 ' + MIN_PWD + ' 位');
        const salt = randHex(16);
        const hash = await pbkdf2(pwd, salt, PBKDF2_ITERS);
        const id = randHex(8);
        await env.DB.prepare(
          'INSERT INTO admins (id, name, color, salt, hash, iters, sort, updated_at) VALUES (?,?,?,?,?,?,?,?)'
        ).bind(id, name, 'owner', salt, hash, PBKDF2_ITERS, 0, Date.now()).run();
        return ok({ id, name });
      }

      // 登录（带限速：同 IP 5 分钟内失败 10 次 -> 锁 10 分钟，防在线爆破）
      if (sub === 'login' && method === 'POST') {
        const blocked = loginBlocked(request);
        if (blocked > 0) return fail('失败次数过多，请 ' + blocked + ' 秒后再试', 429);
        const b = await readBody(request);
        const pwd = String(b.pwd || '').trim();
        if (!pwd) return fail('请输入密码');
        const rs = await env.DB.prepare('SELECT id, name, color, salt, hash, iters FROM admins ORDER BY sort, id').all();
        const list = rs.results || [];
        if (!list.length) return fail('尚未初始化管理员', 409);
        /* 并行校验各管理员口令：串行 N 个 120k 迭代 PBKDF2 会把登录墙钟时间 ×N；
           同时配合登录 IP 限速，避免成为 CPU 放大入口。 */
        const hashes = await Promise.all(list.map(function (a) {
          return pbkdf2(pwd, a.salt, a.iters || PBKDF2_ITERS);
        }));
        let hit = -1;
        for (let i = 0; i < list.length; i++) if (hashes[i] === list[i].hash) { hit = i; break; }
        if (hit >= 0) {
          const a = list[hit];
          loginOk(request);
          const token = randHex(24);
          const now = Date.now();
          await env.DB.prepare('INSERT INTO sessions (token, admin_id, name, created_at, expires_at) VALUES (?,?,?,?,?)')
            .bind(token, a.id, a.name, now, now + SESSION_TTL).run();
          /* 机会式清理过期会话（Pages 无 Cron Trigger）：失败不影响登录 */
          try { await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run(); } catch (e) { /* 忽略 */ }
          return ok({ token, user: { id: a.id, name: a.name, color: a.color || 'owner' } });
        }
        loginFail(request);
        return fail('密码错误', 401);
      }

      if (sub === 'logout' && method === 'POST') {
        const t = bearer(request);
        if (t) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(t).run();
        return ok();
      }

      if (sub === 'me' && method === 'GET') {
        const s = await currentSession(env, request);
        if (!s) return fail('forbidden', 403);
        return ok({ user: { id: s.admin_id, name: s.name } });
      }

      /* 邀请函后台免密链接：已登录（Bearer 会话有效）才下发短时 admin 票据（1 小时），
         这样从婚礼记后台点过去不用再输一遍密码；未登录拿不到。
         不再回传长期 ADMIN_TOKEN，避免其长期滞留在 localStorage 与 URL 中。 */
      if (sub === 'admin-link' && method === 'GET') {
        const s = await currentSession(env, request);
        if (!s) return fail('forbidden', 403);
        const t = await issueAdminTicket(env);
        if (!t) return fail('未配置 ADMIN_TOKEN（至少 16 位），邀请函后台不可用', 503);
        return ok({ token: t, expiresIn: Math.floor(ADMIN_TICKET_TTL / 1000) });
      }

      // 管理员管理
      if (sub === 'admins') {
        // 列表公开：锁屏需要显示管理员身份，且只返回 id/姓名/颜色，不含任何凭证
        if (method === 'GET') {
          const rs = await env.DB.prepare('SELECT id, name, color, sort FROM admins ORDER BY sort, id').all();
          return ok({ admins: rs.results || [] });
        }
        const { session, res } = await requireAuth(env, request);
        if (res) return res;
        if (method === 'POST') {
          const b = await readBody(request);
          const name = String(b.name || '').trim().slice(0, 40);
          const pwd = String(b.pwd || '').trim();
          if (!name || pwd.length < MIN_PWD) return fail('姓名必填，密码至少 ' + MIN_PWD + ' 位');
          const salt = randHex(16);
          const hash = await pbkdf2(pwd, salt, PBKDF2_ITERS);
          const id = randHex(8);
          const mx = await env.DB.prepare('SELECT COALESCE(MAX(sort),0) AS m FROM admins').first();
          await env.DB.prepare(
            'INSERT INTO admins (id, name, color, salt, hash, iters, sort, updated_at) VALUES (?,?,?,?,?,?,?,?)'
          ).bind(id, name, b.color || '', salt, hash, PBKDF2_ITERS, (mx ? mx.m : 0) + 1, Date.now()).run();
          return ok({ id, name });
        }
        if (method === 'PATCH') {
          const b = await readBody(request);
          if (!b.id) return fail('缺少 id');
          const cur = await env.DB.prepare('SELECT * FROM admins WHERE id = ?').bind(b.id).first();
          if (!cur) return fail('管理员不存在', 404);
          /* 只能改自己的密码。否则任一管理员可改掉别人密码并直接接管其身份。 */
          const newPwd = b.pwd ? String(b.pwd).trim() : '';
          if (newPwd && b.id !== session.admin_id) return fail('只能修改自己的密码', 403);
          if (newPwd && newPwd.length < MIN_PWD) return fail('密码至少 ' + MIN_PWD + ' 位');
          const name = b.name ? String(b.name).trim().slice(0, 40) : cur.name;
          let salt = cur.salt, hash = cur.hash, iters = cur.iters;
          if (newPwd) {
            salt = randHex(16);
            hash = await pbkdf2(newPwd, salt, PBKDF2_ITERS);
            iters = PBKDF2_ITERS;
          }
          await env.DB.prepare('UPDATE admins SET name=?, salt=?, hash=?, iters=?, updated_at=? WHERE id=?')
            .bind(name, salt, hash, iters, Date.now(), b.id).run();
          /* 改密后吊销该管理员的其它会话，否则旧 token 会一直滑动续期 */
          if (newPwd) {
            await env.DB.prepare('DELETE FROM sessions WHERE admin_id = ? AND token <> ?')
              .bind(b.id, session.token).run();
          }
          return ok({ id: b.id, name });
        }
        if (method === 'DELETE') {
          const id = url.searchParams.get('id') || (await readBody(request)).id;
          if (!id) return fail('缺少 id');
          if (id === session.admin_id) return fail('不能删除当前登录的管理员', 400);
          const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM admins').first();
          if ((cnt && cnt.c) <= 1) return fail('至少保留一个管理员');
          await env.DB.prepare('DELETE FROM admins WHERE id = ?').bind(id).run();
          await env.DB.prepare('DELETE FROM sessions WHERE admin_id = ?').bind(id).run();
          return ok();
        }
      }
      return fail('not found', 404);
    }

    /* ===== 业务数据 ===== */
    if (group === 'data') {
      const { session, res } = await requireAuth(env, request);
      if (res) return res;

      if (method === 'GET') {
        const tbl = url.searchParams.get('tbl') || '';
        const rows = await listRows(env, tbl);
        if (!rows) return fail('未知表名: ' + tbl, 400);
        return ok({ rows });
      }
      if (method === 'POST') {
        const b = await readBody(request);
        const tbl = b.tbl || '';
        if (TABLES.indexOf(tbl) < 0) return fail('未知表名', 400);
        /* data 必须是普通对象：写入字符串/数组会让该表之后无法读取 */
        if (b.data != null && (typeof b.data !== 'object' || Array.isArray(b.data))) {
          return fail('data 必须是 JSON 对象', 400);
        }
        const id = String(b.id || randHex(12));
        if (b.id) {
          /* 显式指定 id（备份恢复）时，不允许覆盖其它表的同 id 记录 */
          const dup = await env.DB.prepare('SELECT tbl FROM records WHERE id = ?').bind(id).first();
          if (dup && dup.tbl !== tbl) return fail('id 已被其它表占用', 409);
        }
        await putRow(env, tbl, id, b.data || {}, Number(b.sort) || Date.now());
        return ok({ id });
      }
      if (method === 'PUT') {
        const b = await readBody(request);
        const tbl = b.tbl || '';
        if (TABLES.indexOf(tbl) < 0 || !b.id) return fail('参数不完整', 400);
        if (b.data != null && (typeof b.data !== 'object' || Array.isArray(b.data))) {
          return fail('data 必须是 JSON 对象', 400);
        }
        /* 前端 updRow 只发被改动的字段，因此服务端必须做字段级合并。
           合并用单条 SQL 的 json_set 原子完成：旧实现「读旧 JSON → JS 合并 → 整行写回」
           在两个并发 PUT 改不同字段时会互相覆盖（读改写竞态）。
           json_set 对 null 是「置为 null」而非删除，和 Object.assign 语义一致。 */
        const cur = await env.DB.prepare('SELECT tbl, data, sort FROM records WHERE id = ?').bind(String(b.id)).first();
        if (!cur) return fail('记录不存在', 404);
        if (cur.tbl !== tbl) return fail('记录不属于该表', 409);
        const patch = (b.data && typeof b.data === 'object') ? b.data : {};
        const keys = Object.keys(patch);
        if (!keys.length) return ok({ id: b.id });
        let validObj = false;
        try { const o = JSON.parse(cur.data); validObj = !!(o && typeof o === 'object' && !Array.isArray(o)); } catch (e) { validObj = false; }
        if (!validObj) {
          /* 历史脏行（非对象/非法 JSON）：沿用旧容错，按空对象重建 */
          await putRow(env, tbl, String(b.id), Object.assign({}, patch), cur.sort);
          return ok({ id: b.id });
        }
        const pathOf = function (k) {
          const p = '$."' + String(k).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
          return "'" + p.replace(/'/g, "''") + "'";
        };
        const exprs = [];
        const args = [];
        for (const k of keys) {
          exprs.push(pathOf(k) + ', json(?)');
          let v = patch[k];
          if (v === undefined) v = null;
          const jtxt = JSON.stringify(v);
          args.push(jtxt === undefined ? 'null' : jtxt);
        }
        const r = await env.DB.prepare(
          'UPDATE records SET data = json_set(data, ' + exprs.join(', ') + '), updated_at = ? WHERE id = ? AND tbl = ?'
        ).bind(...args, Date.now(), String(b.id), tbl).run();
        if (r && r.meta && r.meta.changes === 0) return fail('记录不存在', 404);
        return ok({ id: b.id });
      }
      if (method === 'DELETE') {
        const tbl = url.searchParams.get('tbl') || '';
        const id = url.searchParams.get('id') || '';
        if (TABLES.indexOf(tbl) < 0 || !id) return fail('参数不完整', 400);
        const r = await env.DB.prepare('DELETE FROM records WHERE id = ? AND tbl = ?').bind(id, tbl).run();
        if (r && r.meta && r.meta.changes === 0) return fail('记录不存在', 404);
        return ok();
      }
      return fail('method not allowed', 405);
    }

    /* ===== 请柬（邀请函） ===== */
    if (group === 'invite' && sub === 'config') {
      if (method === 'GET') {
        const row = await env.DB.prepare("SELECT value, updated_at FROM invite_config WHERE key = 'inviteConfig'").first();
        let cfg = {};
        if (row) { try { cfg = JSON.parse(row.value); } catch (e) { cfg = {}; } }
        if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) cfg = {};
        else cfg = Object.assign({}, cfg);
        /* 版本号：无历史 rev 的配置按 0 返回；前端回写时带 rev，服务端据此判定并发覆盖 */
        cfg.rev = Number(cfg.rev) || 0;
        /* 匿名请求必须剔除访问码：否则一条 curl 就能拿到码，
           /invite/ 的服务端门禁等于形同虚设。管理员（有效会话）才返回全集。 */
        const s = await currentSession(env, request);
        if (!s) {
          const had = !!String(cfg.accessCode || '').trim();
          delete cfg.accessCode;
          cfg.hasAccessCode = had;
        }
        return ok({ config: cfg, rev: cfg.rev, updated_at: row ? row.updated_at : 0 });
      }
      if (method === 'PUT') {
        const { session, res } = await requireAuth(env, request);
        if (res) return res;
        const b = await readBody(request);
        /* 配置必须是普通对象：收到 null/数组时直接 400。
           旧行为是归一成 {} 后覆盖，返回 200 但整份配置被清空。 */
        if (!b.config || typeof b.config !== 'object' || Array.isArray(b.config)) {
          return fail('config 必须是 JSON 对象', 400);
        }
        const next = Object.assign({}, b.config);
        const cur = await env.DB.prepare("SELECT value FROM invite_config WHERE key = 'inviteConfig'").first();
        let old = {};
        if (cur && cur.value) {
          try { old = JSON.parse(cur.value) || {}; } catch (e) { old = {}; }
        }
        if (!old || typeof old !== 'object' || Array.isArray(old)) old = {};
        const curRev = Number(old.rev) || 0;
        /* 乐观并发：调用方带了 rev 就必须与库内一致；不带 rev 的旧客户端照常放行（兼容） */
        const hasRev = Object.prototype.hasOwnProperty.call(next, 'rev') && next.rev !== undefined && next.rev !== null;
        if (hasRev && Number(next.rev) !== curRev) {
          return fail('配置已被其它设备修改，请刷新后重试', 409);
        }
        /* 若调用方没带 accessCode，保留库里已有的值 —— 防止“匿名读到的裁剪配置”
           被原样回写而静默清空访问码。 */
        if (!('accessCode' in next)) {
          if (old.accessCode) next.accessCode = old.accessCode;
        }
        next.rev = curRev + 1;
        await env.DB.prepare(
          `INSERT INTO invite_config (key, value, updated_at) VALUES ('inviteConfig', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        ).bind(JSON.stringify(next), Date.now()).run();
        return ok({ rev: next.rev });
      }
    }

    /* ===== 请柬素材上传（存 R2，必须登录） =====
       三个接口：POST /api/invite/upload（上传）、GET /api/invite/assets（列表）、
       DELETE /api/invite/assets?key=…（删除）。文件通过 /invite/uploads/<key> 对外提供。 */
    if (group === 'invite' && (sub === 'upload' || sub === 'assets')) {
      const { session, res: noAuth } = await requireAuth(env, request);
      if (noAuth) return noAuth;
      if (!env.INV_ASSETS) {
        return fail('未配置 R2 存储：请在 Pages 项目里绑定 R2（绑定名 INV_ASSETS），见 README「请柬素材」', 501);
      }

      /* 允许的类型与体积上限（Workers 请求体上限 100MB） */
      const RULES = {
        /* heic 不在白名单：浏览器无法通用显示，见下方专门提示 */
        image: { ext: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'], max: 15 * 1024 * 1024 },
        audio: { ext: ['mp3', 'wav', 'm4a', 'ogg', 'aac'], max: 25 * 1024 * 1024 },
        /* 上限统一压到 25MB：Workers 内存 128MB，multipart 解析 + arrayBuffer 会翻倍占用，
           80MB 视频必然 OOM（1102）。更大的视频请走外链。 */
        video: { ext: ['mp4', 'webm', 'mov', 'm4v'], max: MAX_UPLOAD },
      };
      const EXT2MIME = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
        gif: 'image/gif', avif: 'image/avif',
        mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', aac: 'audio/aac',
        mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4',
      };

      if (sub === 'upload' && method === 'POST') {
        /* 先按 Content-Length 挡掉超大请求，再解析 multipart —— 顺序反了就等于没挡 */
        const clen = Number(request.headers.get('content-length') || 0);
        if (clen > MAX_UPLOAD + 64 * 1024) return fail('文件过大（上限 25MB），请改用外链', 413);
        let form;
        try { form = await readFormLimited(request, MAX_UPLOAD + 64 * 1024); }
        catch (e) {
          if (e && e.status === 413) return fail('文件过大（上限 25MB），请改用外链', 413);
          return fail('不是合法的上传请求（需要 multipart/form-data）');
        }
        const file = form.get('file');
        if (!file || typeof file === 'string') return fail('缺少文件');
        const name = String(file.name || 'asset');
        const ext = (name.split('.').pop() || '').toLowerCase();
        if (ext === 'heic' || ext === 'heif') {
          return fail('不支持 HEIC/HEIF：浏览器无法通用显示。iPhone 请在「设置 → 相机 → 格式」选择「兼容性最佳」，或先导出为 JPEG 再上传');
        }
        const rule = RULES[Object.keys(RULES).find((k) => RULES[k].ext.indexOf(ext) >= 0) || ''];
        if (!rule) return fail('不支持的文件类型：.' + (ext || '?') + '（图片/音频/视频：jpg png webp gif mp3 wav mp4 webm mov 等）');
        if (file.size && file.size > rule.max) {
          return fail('文件过大（' + (file.size / 1048576).toFixed(1) + 'MB），上限 ' + (rule.max / 1048576) + 'MB');
        }
        const d = new Date();
        const ym = String(d.getFullYear()).slice(-2) + ('0' + (d.getMonth() + 1)).slice(-2);
        const key = 'u/' + ym + '/' + randHex(10) + '.' + ext;
        await env.INV_ASSETS.put(key, await file.arrayBuffer(), {
          httpMetadata: { contentType: EXT2MIME[ext] || 'application/octet-stream' },
          customMetadata: { name: name.slice(0, 120), by: (session && session.name) || '' },
        });
        return ok({ key: key, url: '/invite/uploads/' + key, size: file.size, name: name });
      }

      if (sub === 'assets' && method === 'GET') {
        /* R2 list 单页最多 1000 条且不带 cursor 就会静默截断，必须翻到底 */
        const objs = [];
        let cursor;
        for (let i = 0; i < 10; i++) {
          const page = await env.INV_ASSETS.list({ prefix: 'u/', cursor });
          (page.objects || []).forEach(function (o) { objs.push(o); });
          if (!page.truncated) break;
          cursor = page.cursor;
        }
        const items = objs
          .map(function (o) {
            return {
              key: o.key, url: '/invite/uploads/' + o.key,
              size: o.size, uploaded: (o.uploaded && o.uploaded.getTime) ? o.uploaded.getTime() : 0,
            };
          })
          .sort(function (a, b) { return (b.uploaded || 0) - (a.uploaded || 0); });
        return ok({ items: items });
      }

      if (sub === 'assets' && method === 'DELETE') {
        const key = String(url.searchParams.get('key') || '');
        if (key.indexOf('u/') !== 0) return fail('key 不合法');
        /* key 边界：同一个 u/ 前缀下还有媒体库的原图与缩略图。请柬素材接口
           不能把它们删掉——那会让媒体库留下"点开 404"的孤儿行。 */
        const used = await env.DB.prepare('SELECT id FROM media WHERE r2key = ? OR thumb_key = ?').bind(key, key).first();
        if (used) return fail('该 key 仍被媒体库引用，请在媒体库里删除', 409);
        /* 请柬配置（相册/封面/主图/印章）直接引用上传 key，删了会让线上请柬图裂 */
        const cfgRow = await env.DB.prepare("SELECT value FROM invite_config WHERE key = 'inviteConfig'").first();
        if (cfgRow && cfgRow.value && String(cfgRow.value).indexOf(key) >= 0) {
          return fail('该素材仍被请柬配置引用，请先在「请柬设置」里替换', 409);
        }
        await env.INV_ASSETS.delete(key);
        return ok({ key: key });
      }

      return fail('method not allowed', 405);
    }

    /* ===== 备份：把 D1 业务表导出一份 JSON 到 R2（只留最近 14 份） ===== */
    if (group === 'backup') {
      const { session, res: noAuth } = await requireAuth(env, request);
      if (noAuth) return noAuth;
      if (!env.INV_ASSETS) return fail('未配置 R2 存储：请绑定 INV_ASSETS', 501);

      const listBackups = async function () {
        const objs = [];
        let cursor;
        for (let i = 0; i < 3; i++) {
          const page = await env.INV_ASSETS.list({ prefix: 'b/', cursor: cursor });
          (page.objects || []).forEach(function (o) { objs.push(o); });
          if (!page.truncated) break;
          cursor = page.cursor;
        }
        return objs.sort(function (a, b) { return a.key < b.key ? 1 : -1; });
      };

      /* 取回备份文件本体：此前只有列表、没有下载，等于"备份了但拿不到"（见 F-12）。
         只放行本接口生成的备份文件名形态（b/backup-<ISO 去冒号点>.json），拒绝路径穿越与任意 b/ 对象。 */
      if (sub === 'download' && method === 'GET') {
        const key = String(url.searchParams.get('key') || '');
        if (!/^b\/backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/.test(key)) {
          return fail('key 不合法', 400);
        }
        const obj = await env.INV_ASSETS.get(key);
        if (!obj) return fail('备份不存在', 404);
        const name = key.split('/').pop() || 'backup.json';
        return new Response(obj.body, {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-disposition': 'attachment; filename="' + name.replace(/[^0-9A-Za-z._-]/g, '_') + '"',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        });
      }

      if (method === 'GET') {
        const objs = await listBackups();
        return ok({
          items: objs.slice(0, 20).map(function (o) {
            return { key: o.key, size: o.size, uploaded: (o.uploaded && o.uploaded.getTime) ? o.uploaded.getTime() : 0 };
          }),
        });
      }

      if (method === 'POST') {
        const tables = {};
        for (const t of ['records', 'invite_config', 'media', 'media_groups', 'guest_devices']) {
          try {
            const rs = await env.DB.prepare('SELECT * FROM ' + t).all();
            tables[t] = rs.results || [];
          } catch (e) { tables[t] = []; }
        }
        /* 管理员只导非敏感字段：绝不包含 salt / hash */
        try {
          const rs = await env.DB.prepare('SELECT id, name, color, sort, updated_at FROM admins').all();
          tables.admins = rs.results || [];
        } catch (e) { tables.admins = []; }

        const body = JSON.stringify({ v: 1, exportedAt: new Date().toISOString(), tables: tables });
        const key = 'b/backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
        await env.INV_ASSETS.put(key, body, {
          httpMetadata: { contentType: 'application/json' },
          customMetadata: { by: (session && session.name) || '' },
        });
        const objs = await listBackups();
        let pruned = 0;
        for (const o of objs.slice(14)) { try { await env.INV_ASSETS.delete(o.key); pruned++; } catch (e) { } }
        const counts = {};
        Object.keys(tables).forEach(function (k) { counts[k] = tables[k].length; });
        return ok({ key: key, size: body.length, pruned: pruned, counts: counts });
      }
      return fail('method not allowed', 405);
    }

    /* ===== 全量恢复：单次 batch 事务替换业务表（替代客户端逐条删除+逐条写入的半恢复路径） ===== */
    if (group === 'restore') {
      if (method !== 'POST') return fail('method not allowed', 405);
      const { session, res: noAuth } = await requireAuth(env, request);
      if (noAuth) return noAuth;
      if (!env.DB) return fail('未绑定 D1', 503);
      let raw;
      try {
        /* 备份可超过普通 64KB JSON 上限：单独用 8MB 流式限长读取 */
        raw = await readBytesLimited(request, MAX_RESTORE_BODY);
      } catch (e) {
        if (e && e.status === 413) return fail('备份文件过大（上限 8MB），请拆分后重试', 413);
        throw e;
      }
      let b;
      try { b = JSON.parse(new TextDecoder().decode(raw) || '{}'); } catch (e) { return fail('备份内容不是合法 JSON', 400); }
      if (!b || typeof b !== 'object' || !b.data || typeof b.data !== 'object' || Array.isArray(b.data)) {
        return fail('缺少 data 对象', 400);
      }
      const tableSet = new Set(TABLES);
      for (const k of Object.keys(b.data)) if (!tableSet.has(k)) return fail('未知表名: ' + k, 400);

      /* 保留原 _id（物品父子关系/流程关联宾客靠它），去掉 _id 存 data；按表顺序落 sort */
      const rowsOut = [];
      const seen = new Set();
      const counts = {};
      for (const tbl of TABLES) {
        const arr = b.data[tbl] || [];
        if (!Array.isArray(arr)) return fail('表 ' + tbl + ' 的数据必须是数组', 400);
        counts[tbl] = arr.length;
        for (let i = 0; i < arr.length; i++) {
          const row = arr[i];
          if (!row || typeof row !== 'object' || Array.isArray(row)) {
            return fail('表 ' + tbl + ' 第 ' + (i + 1) + ' 行格式不正确', 400);
          }
          const rec = Object.assign({}, row);
          let id = rec._id;
          delete rec._id;
          if (id == null || id === '') id = randHex(12);
          id = String(id).slice(0, 80);
          if (seen.has(id)) return fail('记录 id 重复: ' + id, 400);
          seen.add(id);
          if (rowsOut.length >= MAX_RESTORE_ROWS) return fail('备份记录过多（上限 ' + MAX_RESTORE_ROWS + ' 条）', 400);
          rowsOut.push({ id: id, tbl: tbl, data: JSON.stringify(rec), sort: i });
        }
      }
      /* 把快照里的 meta（cfg/tableNames/seeds/admins）合并进 settings 表：兼容缺少这些设置行的旧备份 */
      const metaPairs = [['cfg', b.cfg], ['tableNames', b.tableNames], ['seeds', b.seeds], ['admins', b.admins]];
      for (const pair of metaPairs) {
        const key = pair[0], val = pair[1];
        if (val === undefined || val === null) continue;
        let hit = null;
        for (const r of rowsOut) {
          if (r.tbl !== 'settings') continue;
          try { const o = JSON.parse(r.data); if (o && o['键'] === key) { hit = r; break; } } catch (e) { /* 忽略坏行 */ }
        }
        const valText = JSON.stringify(val);
        if (hit) {
          let o = {};
          try { o = JSON.parse(hit.data) || {}; } catch (e) { o = {}; }
          o['值'] = valText;
          hit.data = JSON.stringify(o);
        } else {
          rowsOut.push({ id: randHex(12), tbl: 'settings', data: JSON.stringify({ '键': key, '值': valText }), sort: rowsOut.length });
        }
      }

      /* 单批事务：先清空业务表，再按 19 行/条多值 INSERT（19×5=95 绑定参数，低于 D1 单查询 100 上限）。
         D1 batch 是事务：任一条失败整批回滚，不再出现「旧数据已删、新数据未写完」的半恢复。 */
      const stmts = [env.DB.prepare('DELETE FROM records')];
      const nowTs = Date.now();
      for (let i = 0; i < rowsOut.length; i += 19) {
        const part = rowsOut.slice(i, i + 19);
        const ph = part.map(function () { return '(?,?,?,?,?)'; }).join(',');
        const args = [];
        for (const r of part) args.push(r.id, r.tbl, r.data, r.sort, nowTs);
        stmts.push(env.DB.prepare('INSERT INTO records (id, tbl, data, sort, updated_at) VALUES ' + ph).bind(...args));
      }
      await env.DB.batch(stmts);
      return ok({ restored: rowsOut.length, counts: counts });
    }

    /* ===== 媒体中心：R2 存文件，D1 存元数据（分组 / 排序 / 重命名 / 可见性） =====
       设计参考 Immich（相册 + 网格）、Lychee（拖拽排序）、PhotoPrism（类型筛选）：
       文件本体始终在 R2，D1 只放可改的元数据，所以改名/分组/拖动都不触碰对象。 */
    if (group === 'media') {
      /* 私密素材直出：靠 HMAC 签名，必须放在鉴权之前（<img> 带不了 Authorization） */
      if (sub === 'file' && method === 'GET') {
        const mid = String(seg[2] || '');
        const exp = Number(url.searchParams.get('e') || 0);
        const sig = String(url.searchParams.get('s') || '');
        const secret = String(env.ADMIN_TOKEN || '');
        if (!mid || !exp) return new Response('bad request', { status: 400 });
        if (exp < Date.now()) return new Response('link expired', { status: 403 });
        if (secret.length < 16) return new Response('media signing not configured', { status: 503 });
        const want = await hmacHex(secret, mid + '.' + exp);
        if (!safeEqual(sig, want)) return new Response('forbidden', { status: 403 });
        const wantThumb = url.searchParams.get('t') === '1';
        const row = await env.DB.prepare('SELECT r2key, thumb_key, mime FROM media WHERE id = ?').bind(mid).first();
        if (!row) return new Response('not found', { status: 404 });
        const objKey = wantThumb && row.thumb_key ? row.thumb_key : row.r2key;
        const obj = await env.INV_ASSETS.get(objKey);
        if (!obj) return new Response('not found', { status: 404 });
        const h = new Headers();
        h.set('content-type', (wantThumb && row.thumb_key) ? 'image/jpeg'
          : (row.mime || (obj.httpMetadata && obj.httpMetadata.contentType) || 'application/octet-stream'));
        h.set('cache-control', 'private, max-age=3600');
        h.set('x-content-type-options', 'nosniff');
        h.set('content-security-policy', "default-src 'none'; sandbox");
        return new Response(obj.body, { status: 200, headers: h });
      }

      /* ---------- 宾客上传：不需要登录，但必须已通过请柬访问码 ---------- */
      if (sub === 'guest-config' && method === 'GET') {
        const cfg = await inviteCfg(env);
        return ok({
          enabled: !!cfg.guestUpload,
          moderate: cfg.guestModerate !== false,
          groupId: cfg.guestGroupId || '',
          hasCode: !!String(cfg.accessCode || '').trim(),
        });
      }
      if (sub === 'guest' && method === 'POST') {
        if (!env.INV_ASSETS) return fail('未配置 R2 存储', 501);
        /* 必须在 formData() 之前按 Content-Length 挡住：isUpload 把它排除在 64KB 检查外，
           少了这道闸门，几十 MB 的请求体会先被完整读入并解析完 multipart 才被拒绝。 */
        const gclen = Number(request.headers.get('content-length') || 0);
        if (gclen > MAX_UPLOAD + 128 * 1024) return fail('文件过大（上限 25MB），请换小一点的图片', 413);
        if (rateLimited(request, 'guest-up', 10, 60 * 1000)) return fail('上传过于频繁，请稍后再试', 429);
        const cfg = await inviteCfg(env);
        if (!cfg.guestUpload) return fail('新人还没有开启宾客上传', 403);
        if (!(await inviteCodeOk(env, request))) return fail('请先从请柬入口进入再上传', 403);

        let form;
        try { form = await readFormLimited(request, MAX_UPLOAD + 128 * 1024); }
        catch (e) {
          if (e && e.status === 413) return fail('文件过大（上限 25MB），请换小一点的图片', 413);
          return fail('不是合法的上传请求');
        }
        const file = form.get('file');
        if (!file || typeof file === 'string') return fail('缺少文件');
        const ext = String(file.name || '').split('.').pop().toLowerCase();
        if (ext === 'heic' || ext === 'heif') return fail('不支持 HEIC/HEIF，请改用 JPEG');
        /* 只收图片：上传页的 accept 与预览/缩略图链路都只处理图片，
           服务端保留视频白名单会造成"前端拒、后端收"的口径分裂（见 F-11）。
           宾客想分享视频请直接发给新人。 */
        const kind = ({ jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', avif: 'image' })[ext];
        if (!kind) return fail('只支持图片（jpg / png / webp / gif / avif）');
        const max = 15 * 1024 * 1024;
        if (file.size && file.size > max) return fail('文件过大（上限 ' + (max / 1048576) + 'MB）');

        const sha = String(form.get('sha256') || '').trim().toLowerCase();
        if (/^[0-9a-f]{64}$/.test(sha)) {
          const dup = await env.DB.prepare('SELECT * FROM media WHERE sha256 = ? AND deleted_at IS NULL LIMIT 1').bind(sha).first();
          if (dup) return ok({ duplicate: true, pending: dup.status === 'pending' });
        }

        /* ---- 防滥用：设备指纹 + 双重配额 + 黑名单 ---- */
        const devRaw = String(form.get('device') || '').trim().slice(0, 64);
        const devHash = devRaw ? await hmacHex(String(env.ADMIN_TOKEN || 'x'), 'dev:' + devRaw) : '';
        const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
        const dayTs = dayStart.getTime();

        if (devHash) {
          const dev = await env.DB.prepare('SELECT blocked FROM guest_devices WHERE token = ?').bind(devHash).first();
          if (dev && dev.blocked) return fail('这台设备已被限制上传，请联系新人', 403);
          const deviceCap = Number(cfg.guestDeviceCap) || 30;
          const mine = await env.DB.prepare(
            'SELECT COUNT(*) AS c FROM media WHERE device = ? AND created_at >= ?'
          ).bind(devHash, dayTs).first();
          if ((mine && mine.c) >= deviceCap) {
            return fail('这台设备今天已上传 ' + deviceCap + ' 张，明天再来吧', 429);
          }
        }
        const dailyCap = Number(cfg.guestDailyCap) || 200;
        const todayAll = await env.DB.prepare(
          "SELECT COUNT(*) AS c FROM media WHERE source = 'guest' AND created_at >= ?"
        ).bind(dayTs).first();
        if ((todayAll && todayAll.c) >= dailyCap) {
          return fail('今天宾客上传已达上限（' + dailyCap + ' 张），请明天再来', 429);
        }

        const moderate = cfg.guestModerate !== false;
        let gid = String(cfg.guestGroupId || '').trim() || null;
        /* 配置指向的分组可能已被删除：回落到未分组，而不是把照片挂到不存在分组下（列表按组筛选会消失） */
        if (gid) {
          const gRow = await env.DB.prepare('SELECT id FROM media_groups WHERE id = ?').bind(gid).first();
          if (!gRow) gid = null;
        }
        const who = String(form.get('name') || '').trim().slice(0, 20) || '宾客';
        const w = Number(form.get('w') || 0) || null;
        const h = Number(form.get('h') || 0) || null;
        const takenAt = Number(form.get('takenAt') || 0) || null;
        const nowTs = Date.now();
        const d = new Date();
        const ym = String(d.getFullYear()).slice(-2) + ('0' + (d.getMonth() + 1)).slice(-2);
        const base = 'u/' + ym + '/' + randHex(10);
        const key = base + '.' + ext;
        let thumbKey = null;
        try {
          await env.INV_ASSETS.put(key, await file.arrayBuffer(), {
            httpMetadata: { contentType: ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
              gif: 'image/gif', avif: 'image/avif' })[ext] || 'application/octet-stream' },
            customMetadata: { name: '宾客上传·' + who, by: who },
          });
          const thumb = form.get('thumb');
          if (thumb && typeof thumb !== 'string' && thumb.size && thumb.size <= 400 * 1024) {
            thumbKey = base + '.thumb.jpg';
            await env.INV_ASSETS.put(thumbKey, await thumb.arrayBuffer(), { httpMetadata: { contentType: 'image/jpeg' } });
          }
          const id = randHex(10);
          const ord = await env.DB.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM media WHERE group_id IS ?').bind(gid).first();
          await env.DB.prepare(
            `INSERT INTO media (id, r2key, thumb_key, name, group_id, kind, mime, size, width, height, sort, visibility, status, uploader, taken_at, sha256, device, source, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
          ).bind(
            id, key, thumbKey, '宾客·' + who, gid, kind, '', file.size || 0, w, h,
            (ord && ord.n) || 0, 'public', moderate ? 'pending' : 'approved', who, takenAt, sha || null,
            devHash || null, 'guest', nowTs, nowTs
          ).run();
          if (devHash) {
            /* 设备计数只影响配额，失败不应让已入库的上传整体报错 */
            try {
              await env.DB.prepare(
                `INSERT INTO guest_devices (token, uploads, blocked, created_at, updated_at) VALUES (?,1,0,?,?)
                 ON CONFLICT(token) DO UPDATE SET uploads = uploads + 1, updated_at = excluded.updated_at`
              ).bind(devHash, nowTs, nowTs).run();
            } catch (e) { /* 忽略 */ }
          }
          return ok({ pending: moderate, id: id });
        } catch (e) {
          /* R2 已写入但入库失败：清掉刚写的对象，避免留下无记录的孤儿文件（旧实现直接 500 残留） */
          try { await env.INV_ASSETS.delete(key); } catch (x) { }
          if (thumbKey) { try { await env.INV_ASSETS.delete(thumbKey); } catch (x) { } }
          throw e;
        }
      }

      const { session, res: noAuth } = await requireAuth(env, request);
      if (noAuth) return noAuth;
      if (!env.INV_ASSETS) {
        return fail('未配置 R2 存储：请在 Pages 项目里绑定 R2（绑定名 INV_ASSETS），见 README「媒体中心」', 501);
      }

      const now = Date.now();
      const EXT2KIND = {
        jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', avif: 'image',
        mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', aac: 'audio', flac: 'audio',
        mp4: 'video', webm: 'video', mov: 'video', m4v: 'video',
      };
      const KIND_MAX = { image: 15 * 1024 * 1024, audio: 25 * 1024 * 1024, video: MAX_UPLOAD, file: 10 * 1024 * 1024 };
      const ITEM_MIME = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
        avif: 'image/avif',
        mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac',
        mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4',
      };

      /* ---------- 一次性修复：把「已删但仍在公开前缀」的对象搬回回收站 ----------
         旧版「导入 R2 素材」会把 x/ 行按 visibility 搬回 u/，已删照片因此重新可公开访问。
         代码侧已修，但线上存量需要一次搬迁；此接口可重复执行（只处理 deleted_at 非空且
         前缀不在 x/ 的行）。 */
      if (sub === 'repair-trash' && method === 'POST') {
        const rows = await env.DB.prepare(
          "SELECT id, r2key, thumb_key FROM media WHERE deleted_at IS NOT NULL AND r2key NOT LIKE 'x/%' LIMIT 500"
        ).all();
        let repaired = 0, failed = 0;
        for (const r of (rows.results || [])) {
          let moved = null;
          try {
            moved = await relocateMedia(env, r, 'x/');
            if (!moved) { failed++; continue; }
            await env.DB.prepare(
              'UPDATE media SET r2key = ?, thumb_key = COALESCE(?, thumb_key), updated_at = ? WHERE id = ?'
            ).bind(moved.r2key, moved.thumbKey === undefined ? null : moved.thumbKey, Date.now(), r.id).run();
            await dropRelocatedOld(env, moved);
            repaired++;
          } catch (e) { await rollbackRelocated(env, moved); failed++; }
        }
        return ok({ scanned: (rows.results || []).length, repaired: repaired, failed: failed });
      }

      /* ---------- 列表 ---------- */
      if (!sub && method === 'GET') {
        /* 机会式清理超期回收站对象（Pages 无 Cron Trigger）：按 5% 概率顺带触发，
           避免每次列表请求都多一次 SELECT；清理失败不影响列表。 */
        if (Math.random() < 0.05) {
          const purgeJob = purgeExpiredMedia(env, 30, 50).catch(function () { /* 忽略 */ });
          if (context && typeof context.waitUntil === 'function') context.waitUntil(purgeJob);
          else await purgeJob;
        }
        const gid = url.searchParams.get('group');
        const kind = url.searchParams.get('kind');
        const vis = url.searchParams.get('visibility');
        const q = String(url.searchParams.get('q') || '').trim();
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 60)));
        const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
        const trash = url.searchParams.get('trash') === '1';
        const statusQ = String(url.searchParams.get('status') || '');
        let where = 'WHERE 1=1';
        const args = [];
        if (trash) where += ' AND deleted_at IS NOT NULL';
        else where += ' AND deleted_at IS NULL';
        if (!trash) {
          if (statusQ === 'pending') where += " AND status = 'pending'";
          else if (statusQ !== 'all') where += " AND status = 'approved'";
        }
        if (gid === 'none') where += ' AND group_id IS NULL';
        else if (gid) { where += ' AND group_id = ?'; args.push(gid); }
        if (kind && kind !== 'all') { where += ' AND kind = ?'; args.push(kind); }
        if (vis === 'public' || vis === 'private') { where += ' AND visibility = ?'; args.push(vis); }
        if (url.searchParams.get('fav') === '1') where += ' AND fav = 1';
        if (q) { where += ' AND (name LIKE ? OR IFNULL(note, \'\') LIKE ?)'; args.push('%' + q + '%', '%' + q + '%'); }
        const cntRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM media ' + where).bind(...args).first();
        const rs = await env.DB.prepare(
          'SELECT * FROM media ' + where + (trash ? ' ORDER BY deleted_at DESC' : ' ORDER BY sort ASC, created_at DESC') + ' LIMIT ? OFFSET ?'
        ).bind(...args, limit, offset).all();
        const items = await Promise.all((rs.results || []).map(function (r) { return mediaOut(env, r, now); }));
        return ok({ items: items, total: (cntRow && cntRow.c) || 0, limit: limit, offset: offset });
      }

      /* ---------- 上传（multipart，单文件） ---------- */
      if (sub === 'upload' && method === 'POST') {
        const clen = Number(request.headers.get('content-length') || 0);
        if (clen > MAX_UPLOAD + 128 * 1024) return fail('文件过大（上限 25MB），更大的视频请用外链', 413);
        let form;
        try { form = await readFormLimited(request, MAX_UPLOAD + 128 * 1024); }
        catch (e) {
          if (e && e.status === 413) return fail('文件过大（上限 25MB），更大的视频请用外链', 413);
          return fail('不是合法的上传请求（需要 multipart/form-data）');
        }
        const file = form.get('file');
        if (!file || typeof file === 'string') return fail('缺少文件');
        const ext = String(file.name || '').split('.').pop().toLowerCase();
        /* HEIC/HEIF 只有部分 Safari 能解码：存下来在宾客的 Chrome/安卓上就是破图，
           宁可在上传时明确拒绝，也不要让人以为传成功了。 */
        if (ext === 'heic' || ext === 'heif') {
          return fail('不支持 HEIC/HEIF：浏览器无法通用显示。iPhone 请在「设置 → 相机 → 格式」选择「兼容性最佳」，或先在相册导出为 JPEG 再上传');
        }
        const kind = EXT2KIND[ext];
        if (!kind) return fail('不支持的文件类型：.' + (ext || '?') + '（图片 jpg/png/webp/gif/avif，音频 mp3/wav/m4a，视频 mp4/webm/mov）');
        if (file.size && file.size > KIND_MAX[kind]) {
          return fail('文件过大（' + (file.size / 1048576).toFixed(1) + 'MB），' + kind + ' 上限 ' + (KIND_MAX[kind] / 1048576) + 'MB');
        }
        const gid = String(form.get('groupId') || '').trim() || null;
        /* 与 PATCH 一致：分组必须存在，否则会产生挂在不存在分组下的记录（按组筛选时消失） */
        if (gid) {
          const gRow = await env.DB.prepare('SELECT id FROM media_groups WHERE id = ?').bind(gid).first();
          if (!gRow) return fail('分组不存在', 404);
        }
        const vis = String(form.get('visibility') || '') === 'private' ? 'private' : 'public';
        /* 内容指纹：同一张图重复上传时直接返回已有记录，不写第二份 R2 */
        const sha = String(form.get('sha256') || '').trim().toLowerCase();
        if (/^[0-9a-f]{64}$/.test(sha)) {
          const dup = await env.DB.prepare('SELECT * FROM media WHERE sha256 = ? AND deleted_at IS NULL LIMIT 1').bind(sha).first();
          if (dup) return ok({ duplicate: true, item: await mediaOut(env, dup, now) });
        }
        const takenAt = Number(form.get('takenAt') || 0) || null;
        const w = Number(form.get('w') || 0) || null;
        const h = Number(form.get('h') || 0) || null;
        const displayName = String(form.get('name') || file.name || '未命名').trim().slice(0, 120) || '未命名';

        const d = new Date();
        const ym = String(d.getFullYear()).slice(-2) + ('0' + (d.getMonth() + 1)).slice(-2);
        /* 前缀即权限：p/ 永远不会被公开路由返回 */
        const prefix = vis === 'private' ? 'p/' : 'u/';
        const base = prefix + ym + '/' + randHex(10);
        const key = base + '.' + ext;
        await env.INV_ASSETS.put(key, await file.arrayBuffer(), {
          httpMetadata: { contentType: ITEM_MIME[ext] || 'application/octet-stream' },
          customMetadata: { name: displayName.slice(0, 120), by: (session && session.name) || '' },
        });

        /* 缩略图：前端 canvas 生成的 320px JPEG，网格用它，首屏流量能降一个数量级 */
        let thumbKey = null;
        const thumb = form.get('thumb');
        if (thumb && typeof thumb !== 'string' && thumb.size && thumb.size <= 400 * 1024) {
          thumbKey = base + '.thumb.jpg';
          try {
            await env.INV_ASSETS.put(thumbKey, await thumb.arrayBuffer(), {
              httpMetadata: { contentType: 'image/jpeg' },
              customMetadata: { name: displayName.slice(0, 120) },
            });
          } catch (e) {
            /* 缩略图写入失败：原图已落 R2，不回滚就会留下无 D1 记录的孤儿对象 */
            try { await env.INV_ASSETS.delete(key); } catch (x) { }
            throw e;
          }
        }

        const id = randHex(10);
        const ord = await env.DB.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM media WHERE group_id IS ?').bind(gid).first();
        try {
          await env.DB.prepare(
            `INSERT INTO media (id, r2key, thumb_key, name, group_id, kind, mime, size, width, height, sort, visibility, status, uploader, taken_at, sha256, source, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
          ).bind(
            id, key, thumbKey, displayName, gid, kind, ITEM_MIME[ext] || 'application/octet-stream',
            file.size || 0, w, h, (ord && ord.n) || 0, vis, 'approved',
            (session && session.name) || '', takenAt, sha || null, 'admin', now, now
          ).run();
        } catch (e) {
          /* 入库失败就把刚写进 R2 的文件删掉，否则会留下永远访问不到的孤儿 */
          try { await env.INV_ASSETS.delete(key); } catch (x) { }
          if (thumbKey) { try { await env.INV_ASSETS.delete(thumbKey); } catch (x) { } }
          throw e;
        }
        const row = await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).first();
        return ok({ item: await mediaOut(env, row, now) });
      }

      /* ---------- 修改（重命名 / 移动分组 / 备注 / 标签 / 可见性） ---------- */
      if (!sub && method === 'PATCH') {
        const b = await readBody(request);
        const id = String(b.id || '');
        if (!id) return fail('缺少 id');
        const row = await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).first();
        if (!row) return fail('素材不存在', 404);
        const sets = [], args = [];
        if ('name' in b) { sets.push('name = ?'); args.push(String(b.name || '').trim().slice(0, 120) || row.name); }
        if ('groupId' in b) {
          const gid = b.groupId ? String(b.groupId) : null;
          if (gid) {
            const g = await env.DB.prepare('SELECT id FROM media_groups WHERE id = ?').bind(gid).first();
            if (!g) return fail('分组不存在', 404);
          }
          sets.push('group_id = ?'); args.push(gid);
        }
        if ('note' in b) { sets.push('note = ?'); args.push(String(b.note || '').slice(0, 500)); }
        if ('tags' in b) { sets.push('tags = ?'); args.push(JSON.stringify(Array.isArray(b.tags) ? b.tags.slice(0, 20) : [])); }
        let relocated = null;
        if ('visibility' in b) {
          const vis = b.visibility === 'private' ? 'private' : 'public';
          sets.push('visibility = ?'); args.push(vis);
          /* 必须把对象搬到对应前缀：/invite/uploads 只服务 u/，
             只改数据库标记的话，私密文件依旧能凭原地址公开取到。
             两阶段：先复制到新前缀，DB 写成功后再删旧 key（写库失败则回滚新副本）。 */
          relocated = await relocateMedia(env, row, vis === 'private' ? 'p/' : 'u/');
          if (relocated) {
            sets.push('r2key = ?'); args.push(relocated.r2key);
            if (relocated.thumbKey !== undefined) { sets.push('thumb_key = ?'); args.push(relocated.thumbKey); }
          }
        }
        if ('fav' in b) { sets.push('fav = ?'); args.push(b.fav ? 1 : 0); }
        if ('status' in b) {
          const st = b.status === 'pending' ? 'pending' : 'approved';
          sets.push('status = ?'); args.push(st);
        }
        if ('takenAt' in b) { sets.push('taken_at = ?'); args.push(Number(b.takenAt) || null); }
        if ('likes' in b) {
          /* 点赞人只存姓名，限长限量，避免被当成任意文本仓库 */
          const arr = Array.isArray(b.likes) ? b.likes.slice(0, 50).map(function (x) { return String(x).slice(0, 24); }) : [];
          sets.push('likes = ?'); args.push(JSON.stringify(arr));
        }
        if (!sets.length) return fail('没有要更新的字段');
        sets.push('updated_at = ?'); args.push(Date.now(), id);
        try {
          await env.DB.prepare('UPDATE media SET ' + sets.join(', ') + ' WHERE id = ?').bind(...args).run();
        } catch (e) {
          await rollbackRelocated(env, relocated);
          return fail('更新失败，素材已保留原地址', 500);
        }
        await dropRelocatedOld(env, relocated);
        const fresh = await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).first();
        return ok({ item: await mediaOut(env, fresh, now) });
      }

      /* ---------- 拖拽排序 ---------- */
      if (sub === 'reorder' && method === 'POST') {
        const b = await readBody(request);
        const ids = Array.from(new Set(Array.isArray(b.ids) ? b.ids.slice(0, 500).map(String) : []));
        if (!ids.length) return fail('ids 不能为空');
        /* 校验 id 真实存在（90 个一片，避开 D1 单查询 100 绑定上限）；不存在的跳过并如实返回数量 */
        const found = new Set();
        for (let i = 0; i < ids.length; i += 90) {
          const part = ids.slice(i, i + 90);
          const rs = await env.DB.prepare(
            'SELECT id FROM media WHERE id IN (' + part.map(function () { return '?'; }).join(',') + ')'
          ).bind(...part).all();
          (rs.results || []).forEach(function (r) { found.add(r.id); });
        }
        const real = ids.filter(function (id) { return found.has(id); });
        if (!real.length) return fail('素材不存在', 404);
        const nowTs = Date.now();
        if (real.length) {
          /* 一次 batch 代替逐条 UPDATE：最多 500 行的拖拽排序从 N 次 D1 往返降到 1 次 */
          const stmts = real.map(function (id, i) {
            return env.DB.prepare('UPDATE media SET sort = ?, updated_at = ? WHERE id = ?').bind(i, nowTs, id);
          });
          await env.DB.batch(stmts);
        }
        return ok({ count: real.length, missing: ids.length - real.length });
      }

      /* ---------- 删除（单条或批量） ---------- */
      if (!sub && method === 'DELETE') {
        const one = url.searchParams.get('id');
        const many = String(url.searchParams.get('ids') || '');
        const ids = (one ? [one] : many.split(',')).filter(Boolean).slice(0, 200);
        if (!ids.length) return fail('缺少 id');
        /* 默认进回收站：照片误删的代价太高，30 天内都能找回。
           hard=1 才是真删（回收站里的「永久删除」走这个）。 */
        const hard = url.searchParams.get('hard') === '1';
        const done = [];
        const hardList = [];
        for (const mid of ids) {
          const row = await env.DB.prepare('SELECT r2key, thumb_key FROM media WHERE id = ?').bind(mid).first();
          if (!row) continue;
          if (!hard) {
            const nowTs = Date.now();
            /* 回收站语义 = 不再对外可访问：把对象搬到 x/，公开路由会 404。
               两阶段：先复制到 x/，DB 写成功后再删 u//p/ 旧 key。 */
            const moved = await relocateMedia(env, row, 'x/');
            const sets = ['deleted_at = ?', 'updated_at = ?'];
            const args = [nowTs, nowTs];
            if (moved) {
              sets.push('r2key = ?'); args.push(moved.r2key);
              if (moved.thumbKey !== undefined) { sets.push('thumb_key = ?'); args.push(moved.thumbKey); }
            }
            args.push(mid);
            let r;
            try {
              r = await env.DB.prepare(
                'UPDATE media SET ' + sets.join(', ') + ' WHERE id = ? AND deleted_at IS NULL'
              ).bind(...args).run();
            } catch (e) {
              await rollbackRelocated(env, moved);
              throw e;
            }
            if (r.meta && r.meta.changes) { await dropRelocatedOld(env, moved); done.push(mid); }
            else await rollbackRelocated(env, moved);
            continue;
          }
          /* 真删：先收集，循环外统一「先删 D1（batch 事务）→ 再并发删 R2」。
             反过来先删 R2 一旦删库失败，会留下「行在、文件无」的 404 坏记录。 */
          hardList.push({ id: mid, r2key: row.r2key, thumb_key: row.thumb_key });
        }
        if (hardList.length) {
          const nowTs = Date.now();
          const stmts = [];
          for (const h of hardList) {
            stmts.push(env.DB.prepare('DELETE FROM media WHERE id = ?').bind(h.id));
            stmts.push(env.DB.prepare('UPDATE media_groups SET cover = NULL, updated_at = ? WHERE cover = ?').bind(nowTs, h.id));
          }
          await env.DB.batch(stmts);
          const q = [];
          for (const h of hardList) { q.push(h.r2key); if (h.thumb_key) q.push(h.thumb_key); }
          let qi = 0;
          const workers = [];
          for (let w = 0; w < Math.min(8, q.length); w++) {
            workers.push((async function () {
              for (;;) {
                const my = qi++;
                if (my >= q.length) break;
                try { await env.INV_ASSETS.delete(q[my]); } catch (e) { /* 失败留孤儿由 sweep 清理 */ }
              }
            })());
          }
          await Promise.all(workers);
          for (const h of hardList) done.push(h.id);
        }
        return ok({ deleted: done.length, ids: done, hard: hard });
      }

      /* ---------- 回收站：恢复 ---------- */
      if (sub === 'restore' && method === 'POST') {
        const b = await readBody(request);
        const ids = Array.isArray(b.ids) ? b.ids.slice(0, 200).map(String) : [];
        if (!ids.length) return fail('缺少 ids');
        let restored = 0;
        for (const mid of ids) {
          const row = await env.DB.prepare('SELECT id, r2key, visibility, thumb_key FROM media WHERE id = ?').bind(mid).first();
          if (!row || String(row.r2key).slice(0, 2) !== 'x/') continue;
          const moved = await relocateMedia(env, row, row.visibility === 'private' ? 'p/' : 'u/', true);
          const sets = ['deleted_at = NULL', 'updated_at = ?'];
          const args = [Date.now()];
          if (moved) {
            sets.push('r2key = ?'); args.push(moved.r2key);
            if (moved.thumbKey !== undefined) { sets.push('thumb_key = ?'); args.push(moved.thumbKey); }
          }
          args.push(mid);
          let r;
          try {
            r = await env.DB.prepare('UPDATE media SET ' + sets.join(', ') + ' WHERE id = ?').bind(...args).run();
          } catch (e) {
            /* 写库失败：删掉 u//p/ 新副本，对象仍在 x/，记录可再次恢复 */
            await rollbackRelocated(env, moved);
            throw e;
          }
          if (r.meta && r.meta.changes) { restored++; await dropRelocatedOld(env, moved); }
          else await rollbackRelocated(env, moved);
        }
        return ok({ restored: restored });
      }

      /* ---------- 回收站：清空（超过保留期的自动清理也走这里） ---------- */
      if (sub === 'purge' && method === 'POST') {
        const b = await readBody(request);
        const purged = await purgeExpiredMedia(env, b.all ? -1 : 30, 300);
        return ok({ purged: purged });
      }

      /* ---------- 分组 ---------- */
      if (sub === 'groups') {
        if (method === 'GET') {
          const gs = await env.DB.prepare('SELECT * FROM media_groups ORDER BY sort ASC, created_at ASC').all();
          const cs = await env.DB.prepare(
            "SELECT group_id, COUNT(*) AS c FROM media WHERE deleted_at IS NULL AND status = 'approved' GROUP BY group_id"
          ).all();
          const counts = {};
          (cs.results || []).forEach(function (r) { counts[r.group_id || 'none'] = r.c; });
          const tot = await env.DB.prepare(
            "SELECT COUNT(*) AS c FROM media WHERE deleted_at IS NULL AND status = 'approved'"
          ).first();
          /* 封面：优先用组里手动指定的 cover（未删除），否则用组内第一张已审图片。
             两条查询一次取全量：旧实现每组 1~2 次查询（N+1），分组多时往返线性放大。 */
          const coverById = {};
          const cRows = await env.DB.prepare(
            'SELECT m.* FROM media_groups g JOIN media m ON m.id = g.cover WHERE m.deleted_at IS NULL'
          ).all();
          (cRows.results || []).forEach(function (r) { coverById[r.id] = r; });
          const firstByGroup = {};
          const fRows = await env.DB.prepare(
            "SELECT * FROM (SELECT m.*, ROW_NUMBER() OVER (PARTITION BY m.group_id ORDER BY m.sort ASC, m.created_at DESC, m.id ASC) AS rn " +
            "FROM media m WHERE m.group_id IS NOT NULL AND m.kind = 'image' AND m.deleted_at IS NULL AND m.status = 'approved') WHERE rn = 1"
          ).all();
          (fRows.results || []).forEach(function (r) { firstByGroup[r.group_id] = r; });
          const groups = [];
          for (const g of (gs.results || [])) {
            const coverRow = (g.cover && coverById[g.cover]) || firstByGroup[g.id] || null;
            groups.push(Object.assign({}, g, {
              count: counts[g.id] || 0,
              coverUrl: coverRow ? (await mediaOut(env, coverRow, now)).url : '',
            }));
          }
          return ok({ groups: groups, ungrouped: counts.none || 0, total: (tot && tot.c) || 0 });
        }

        if (method === 'POST') {
          const b = await readBody(request);
          const name = String(b.name || '').trim().slice(0, 40);
          if (!name) return fail('分组名称不能为空');
          const dup = await env.DB.prepare('SELECT id FROM media_groups WHERE name = ?').bind(name).first();
          if (dup) return fail('已存在同名分组', 409);
          const id = randHex(8);
          const ord = await env.DB.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM media_groups').first();
          await env.DB.prepare('INSERT INTO media_groups (id, name, sort, created_at, updated_at) VALUES (?,?,?,?,?)')
            .bind(id, name, (ord && ord.n) || 0, Date.now(), Date.now()).run();
          return ok({ group: { id: id, name: name, sort: (ord && ord.n) || 0, count: 0, coverUrl: '' } });
        }

        if (method === 'PATCH') {
          const b = await readBody(request);
          const id = String(b.id || '');
          if (!id) return fail('缺少 id');
          const g = await env.DB.prepare('SELECT * FROM media_groups WHERE id = ?').bind(id).first();
          if (!g) return fail('分组不存在', 404);
          const sets = [], args = [];
          if ('name' in b) {
            const name = String(b.name || '').trim().slice(0, 40);
            if (!name) return fail('分组名称不能为空');
            sets.push('name = ?'); args.push(name);
          }
          if ('cover' in b) { sets.push('cover = ?'); args.push(b.cover ? String(b.cover) : null); }
          if (!sets.length) return fail('没有要更新的字段');
          sets.push('updated_at = ?'); args.push(Date.now(), id);
          await env.DB.prepare('UPDATE media_groups SET ' + sets.join(', ') + ' WHERE id = ?').bind(...args).run();
          return ok({ group: { id: id } });
        }

        if (method === 'DELETE') {
          const id = String(url.searchParams.get('id') || '');
          if (!id) return fail('缺少 id');
          /* 只删分组，素材回到「未分组」，绝不连带删文件 */
          const mv = await env.DB.prepare('UPDATE media SET group_id = NULL, updated_at = ? WHERE group_id = ?')
            .bind(Date.now(), id).run();
          await env.DB.prepare('DELETE FROM media_groups WHERE id = ?').bind(id).run();
          return ok({ moved: (mv.meta && mv.meta.changes) || 0 });
        }
        return fail('method not allowed', 405);
      }

      /* ---------- 宾客设备黑名单 ---------- */
      if (sub === 'block' && method === 'POST') {
        const b = await readBody(request);
        const ids = Array.isArray(b.ids) ? b.ids.slice(0, 200).map(String) : [];
        const tokens = Array.isArray(b.tokens) ? b.tokens.slice(0, 200).map(String) : [];
        /* 媒体 → 设备的反查改成分片 IN（90 个/片，避开 D1 单查询 100 绑定上限），不再逐条查询 */
        if (ids.length) {
          for (let i = 0; i < ids.length; i += 90) {
            const part = ids.slice(i, i + 90);
            const rs = await env.DB.prepare(
              'SELECT device FROM media WHERE id IN (' + part.map(function () { return '?'; }).join(',') + ')'
            ).bind(...part).all();
            (rs.results || []).forEach(function (r) { if (r.device) tokens.push(r.device); });
          }
        }
        const uniq = Array.from(new Set(tokens.filter(Boolean)));
        if (uniq.length) {
          const nowTs = Date.now();
          const stmts = uniq.map(function (tk) {
            return env.DB.prepare(
              `INSERT INTO guest_devices (token, uploads, blocked, created_at, updated_at) VALUES (?,0,1,?,?)
               ON CONFLICT(token) DO UPDATE SET blocked = 1, updated_at = excluded.updated_at`
            ).bind(tk, nowTs, nowTs);
          });
          await env.DB.batch(stmts);
        }
        return ok({ blocked: uniq.length });
      }

      if (sub === 'unblock' && method === 'POST') {
        const b = await readBody(request);
        const tokens = Array.from(new Set(Array.isArray(b.tokens) ? b.tokens.slice(0, 200).map(String) : []));
        if (!tokens.length) return ok({ unblocked: 0 });
        const nowTs = Date.now();
        const stmts = tokens.map(function (tk) {
          return env.DB.prepare('UPDATE guest_devices SET blocked = 0, updated_at = ? WHERE token = ?').bind(nowTs, tk);
        });
        const rs = await env.DB.batch(stmts);
        const freed = (rs || []).filter(function (r) { return r && r.meta && r.meta.changes; }).length;
        return ok({ unblocked: freed });
      }

      if (sub === 'blocks' && method === 'GET') {
        const rs = await env.DB.prepare(
          'SELECT token, uploads, created_at, updated_at FROM guest_devices WHERE blocked = 1 ORDER BY updated_at DESC LIMIT 100'
        ).all();
        return ok({ items: rs.results || [] });
      }

      /* ---------- 存储统计 ---------- */
      if (sub === 'stats' && method === 'GET') {
        const rs = await env.DB.prepare(
          'SELECT kind, COUNT(*) AS c, COALESCE(SUM(size), 0) AS s FROM media WHERE deleted_at IS NULL GROUP BY kind'
        ).all();
        const byKind = {};
        let total = 0, bytes = 0;
        (rs.results || []).forEach(function (r) { byKind[r.kind] = { count: r.c, size: r.s }; total += r.c; bytes += r.s; });
        const favRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM media WHERE fav = 1 AND deleted_at IS NULL').first();
        const pendRow = await env.DB.prepare(
          "SELECT COUNT(*) AS c FROM media WHERE status = 'pending' AND deleted_at IS NULL"
        ).first();
        const trashRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM media WHERE deleted_at IS NOT NULL').first();
        return ok({
          total: total, bytes: bytes, byKind: byKind,
          fav: (favRow && favRow.c) || 0,
          pending: (pendRow && pendRow.c) || 0,
          trash: (trashRow && trashRow.c) || 0,
        });
      }

      /* ---------- 清理孤儿对象（R2 有、D1 没有引用） ---------- */
      if (sub === 'sweep' && method === 'POST') {
        let b = {};
        try { b = await readBody(request); } catch (e) { b = {}; }
        const dry = !!b.dry;
        const graceMs = 24 * 3600 * 1000;   // 刚上传的可能是进行中的请求，留一天宽限
        const ref = new Set();
        const rows = await env.DB.prepare('SELECT r2key, thumb_key FROM media').all();
        (rows.results || []).forEach(function (r) {
          if (r.r2key) ref.add(r.r2key);
          if (r.thumb_key) ref.add(r.thumb_key);
        });
        /* 请柬素材走 /api/invite/assets 上传，只被 invite_config 的 JSON 直接引用，
           不在 media 表里。漏掉它们会把仍在用的素材当孤儿删掉且不可恢复。
           读不到配置时**放弃清理**：宁可留下垃圾，也不能误删在用素材。 */
        try {
          const cfg = await env.DB.prepare("SELECT value FROM invite_config WHERE key = 'inviteConfig'").first();
          const cfgText = String((cfg && cfg.value) || '');
          const re = /\/invite\/uploads\/([A-Za-z0-9._\/-]+)/g;
          let mm;
          while ((mm = re.exec(cfgText)) !== null) ref.add(mm[1]);
        } catch (e) {
          return fail('无法读取请柬配置，已放弃清理（避免误删在用素材）', 503);
        }
        const orphans = [];
        for (const prefix of ['u/', 'p/', 'x/']) {
          let cursor;
          for (let i = 0; i < 10; i++) {
            const page = await env.INV_ASSETS.list({ prefix: prefix, cursor: cursor });
            (page.objects || []).forEach(function (o) {
              if (ref.has(o.key)) return;
              const ts = (o.uploaded && o.uploaded.getTime) ? o.uploaded.getTime() : 0;
              if (ts && Date.now() - ts < graceMs) return;
              orphans.push(o.key);
            });
            if (!page.truncated) break;
            cursor = page.cursor;
          }
        }
        let removed = 0;
        if (!dry) {
          for (const k of orphans.slice(0, 200)) {
            try { await env.INV_ASSETS.delete(k); removed++; } catch (e) { /* 单个失败不中断 */ }
          }
        }
        return ok({ scanned: orphans.length, removed: dry ? 0 : removed, dry: dry, sample: orphans.slice(0, 10) });
      }

      /* ---------- 导入 R2 里已有的素材（老上传没有元数据行） ---------- */
      if (sub === 'import' && method === 'POST') {
        /* u/ = 公开，p/ = 私密；两段都要扫，否则私密素材导入不回来 */
        const objs = [];
        for (const prefix of ['u/', 'p/']) {
          let cursor;
          for (let i = 0; i < 10; i++) {
            const page = await env.INV_ASSETS.list({ prefix: prefix, cursor: cursor });
            (page.objects || []).forEach(function (o) { objs.push(o); });
            if (!page.truncated) break;
            cursor = page.cursor;
          }
        }
        const have = new Set();
        const cur = await env.DB.prepare('SELECT r2key FROM media').all();
        (cur.results || []).forEach(function (r) { have.add(r.r2key); });
        let added = 0;
        for (const o of objs) {
          if (have.has(o.key)) continue;
          /* 缩略图随原图一起躺在 R2 里，不能当成独立素材 */
          if (/\.thumb\.jpg$/i.test(o.key)) continue;
          const fname = (o.customMetadata && o.customMetadata.name) || o.key.split('/').pop();
          const ext = String(o.key).split('.').pop().toLowerCase();
          const kind = EXT2KIND[ext] || 'file';
          const vis = o.key.indexOf('p/') === 0 ? 'private' : 'public';
          const ts = (o.uploaded && o.uploaded.getTime) ? o.uploaded.getTime() : Date.now();
          await env.DB.prepare(
            `INSERT INTO media (id, r2key, name, group_id, kind, mime, size, sort, visibility, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?)`
          ).bind(
            randHex(10), o.key, String(fname).slice(0, 120), null, kind,
            ITEM_MIME[ext] || 'application/octet-stream', o.size || 0, added, vis, ts, Date.now()
          ).run();
          added++;
        }

        /* 修正历史上「可见性」与「前缀」不一致的记录（早期版本私密也存 u/）。
           必须排除回收站：x/ 是删除态，不是"前缀写错"，把它们按 visibility 搬回 u/
           会让已删素材重新出现在公开地址上（见 F-01）。 */
        let fixed = 0, orphan = 0;
        const all = await env.DB.prepare(
          'SELECT id, r2key, visibility, thumb_key FROM media WHERE deleted_at IS NULL'
        ).all();
        for (const r2 of (all.results || [])) {
          if (String(r2.r2key).slice(0, 2) === 'x/') continue;
          const isPrivate = r2.visibility === 'private';
          const want = isPrivate ? 'p/' : 'u/';
          if (String(r2.r2key).slice(0, 2) === want) continue;
          const moved = await relocateMedia(env, r2, isPrivate ? 'p/' : 'u/');
          if (!moved) { orphan++; continue; }
          try {
            await env.DB.prepare('UPDATE media SET r2key = ?, thumb_key = COALESCE(?, thumb_key), updated_at = ? WHERE id = ?')
              .bind(moved.r2key, moved.thumbKey === undefined ? null : moved.thumbKey, Date.now(), r2.id).run();
          } catch (e) { await rollbackRelocated(env, moved); throw e; }
          await dropRelocatedOld(env, moved);
          fixed++;
        }
        return ok({ added: added, scanned: objs.length, fixed: fixed, skipped: orphan });
      }

      return fail('method not allowed', 405);
    }

    // 公开：记录访问（refer 请柬）
    if (group === 'visit' && method === 'POST') {
      if (rateLimited(request, 'visit', 60, 60 * 1000)) return fail('访问过于频繁', 429);
      if (!(await inviteCodeOk(env, request))) return fail('请先通过请柬访问码验证', 403);
      const b = await readBody(request);
      let extra = '';
      try { extra = JSON.stringify(b.extra || {}).slice(0, 2000); } catch (e) { extra = '{}'; }
      await env.DB.prepare(
        'INSERT INTO visits (id, ip, ua, ref, time, extra, country, city) VALUES (?,?,?,?,?,?,?,?)'
      ).bind(
        randHex(12),
        /* 去标识化后再落库（个保法最小必要原则） */
        maskIp(request.headers.get('cf-connecting-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0] || ''),
        (request.headers.get('user-agent') || '').slice(0, 300),
        String(b.ref || '').slice(0, 200),
        new Date().toISOString(),
        extra,
        (request.cf && request.cf.country) || '',
        (request.cf && request.cf.city) || ''
      ).run();
      /* 保留期 90 天：约 1% 的写入顺带清理一次，避免每次请求都产生额外写入 */
      if (Math.random() < 0.01) {
        const cutoff = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString();
        try { await env.DB.prepare('DELETE FROM visits WHERE time < ?').bind(cutoff).run(); } catch (e) { /* 清理失败不影响主流程 */ }
      }
      return ok();
    }

    // 公开：提交回执 / 祝福（写入业务表 rsvp，供「请柬数据」页读取）
    if (group === 'rsvp' && method === 'POST') {
      if (rateLimited(request, 'rsvp', 10, 60 * 1000)) return fail('提交过于频繁，请稍后再试', 429);
      if (!(await inviteCodeOk(env, request))) return fail('请先通过请柬访问码验证', 403);
      const b = await readBody(request);
      const name = String(b.name || '').trim().slice(0, 40);
      if (!name) return fail('请填写姓名');
      /* 人数上限 20：前端「4 人及以上」曾一律按 4 存，桌数与餐标会少算 */
      const n = Math.floor(Number(b.count));
      const count = isNaN(n) ? 1 : Math.max(1, Math.min(20, n));
      /* 枚举统一为 出席 / 缺席 / 待定。旧版写的是「不出席」，
         主应用只认「缺席」，导致缺席统计恒为 0、入名单被标成待确认。 */
      const attend = b.attend === 'yes' ? '出席' : (b.attend === 'no' ? '缺席' : '待定');
      const data = {
        姓名: name,
        人数: count,
        出席: attend,
        留言: String(b.msg || '').slice(0, 500),
        /* 固定按北京时间取日期：UTC 会在 00:00-08:00 把回执记成前一天 */
        时间: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10),
        来源: '请柬',
      };
      await putRow(env, 'rsvp', randHex(12), data, Date.now());
      return ok();
    }

    /* ===== refer 后台兼容接口（?token= 鉴权） ===== */
    if (group === 'stats' || group === 'feed' || group === 'geo' || group === 'export' || group === 'visit-del') {
      /* 未配置密钥时明确报 503，而不是拿内置默认值放行 */
      if (!adminTokenValue(env)) return fail('未配置 ADMIN_TOKEN（至少 16 位），后台接口不可用', 503);
      if (!(await checkAdminToken(env, request))) return fail('forbidden', 403);

      /* 删除访问记录：清理测试数据时用（单条 / 按 IP / 清空全部）。
         只允许 DELETE —— 旧版 GET 也能删，会被 <img> 预取或误点触发。 */
      if (group === 'visit-del') {
        if (method !== 'DELETE') return fail('method not allowed', 405);
        const id = url.searchParams.get('id');
        const ip = url.searchParams.get('ip');
        const all = url.searchParams.get('all');
        let r;
        if (id) r = await env.DB.prepare('DELETE FROM visits WHERE id = ?').bind(id).run();
        else if (ip) r = await env.DB.prepare('DELETE FROM visits WHERE ip = ?').bind(ip).run();
        else if (all === '1') r = await env.DB.prepare('DELETE FROM visits').run();
        else return fail('需要 id / ip / all=1 之一');
        return ok({ deleted: (r && r.meta && r.meta.changes) || 0 });
      }

      if (group === 'stats') {
        const rsvp = await listRows(env, 'rsvp');
        const vs = await env.DB.prepare('SELECT * FROM visits ORDER BY time DESC LIMIT 500').all();
        const visits = vs.results || [];
        /* 独立访客必须由 SQL 全表统计：用 LIMIT 500 的明细去重会严重少算 */
        const totalRow = await env.DB.prepare('SELECT COUNT(*) AS c, COUNT(DISTINCT ip) AS u FROM visits').first();
        const total = (totalRow && totalRow.c) || visits.length;
        const uniqCount = (totalRow && totalRow.u) || 0;
        const rows = rsvp.map(normRsvp);
        const yes = rows.filter(function (r) { return r.attend === 'yes'; });
        const guests = yes.reduce(function (s, r) { return s + (Number(r.count) || 0); }, 0);
        return ok({
          summary: {
            /* 新版看板字段 */
            total: total,
            uniqueIps: uniqCount,
            /* 明细只回了最近 500 条，前端可据此标注"按日统计为近似值" */
            truncated: total > visits.length,
            rsvpCount: rows.length,
            attendCount: yes.length,
            guests: guests,
            /* 旧字段保留，避免其它调用方 500 */
            attendYes: yes.length,
            guestCount: guests,
            visitCount: total,
          },
          rsvps: rows,
          visits,
        });
      }
      if (group === 'feed') {
        const rsvp = (await listRows(env, 'rsvp')).map(normRsvp);
        const vs = await env.DB.prepare('SELECT * FROM visits ORDER BY time DESC LIMIT 200').all();
        const items = [
          ...rsvp.map((r) => ({ kind: 'rsvp', name: r.name, msg: r.msg, time: r.time, attend: r.attend, count: r.count })),
          ...(vs.results || []).map((v) => ({ kind: 'visit', ip: v.ip, ua: v.ua, time: v.time, city: v.city || '' })),
        ];
        return ok({ items, feed: items });
      }
      if (group === 'geo') {
        /* 交给 SQL 聚合：旧实现把整表读进内存再计数，访客上万时是故障点 */
        const rs = await env.DB.prepare(
          "SELECT COALESCE(NULLIF(city,''), NULLIF(country,''), '未知') AS name, country, COUNT(*) AS count " +
          'FROM visits GROUP BY name, country ORDER BY count DESC'
        ).all();
        /* 前端按 "China · " 前缀区分国内/海外，这里补上，否则全部被判成海外；
           只有国家码没有城市时把国家码映射成中文名（CN→中国），不再出现 "China · CN" */
        const items = (rs.results || []).map(function (r) {
          const cc = String(r.country || '').toUpperCase();
          let raw = String(r.name || '未知');
          if (raw === String(r.country || '')) raw = COUNTRY_CN[cc] || raw;
          const isCn = cc === 'CN' && raw !== '未知';
          const label = (isCn ? 'China · ' : '') + raw;
          return { name: label, label: label, count: r.count, value: r.count };
        });
        return ok({ geo: { items, points: [] }, items, points: [] });
      }
      if (group === 'export') {
        const t = url.searchParams.get('t') || 'rsvp';
        let csv = '';
        if (t === 'rsvp') {
          const rows = (await listRows(env, 'rsvp')).map(normRsvp);
          csv = '姓名,人数,出席,留言,时间\n' + rows.map((r) =>
            [r.name, r.count, r.attend === 'yes' ? '出席' : (r.attend === 'no' ? '缺席' : '待定'), r.msg, r.time]
              .map(csvCell).join(',')
          ).join('\n');
        } else {
          const vs = await env.DB.prepare('SELECT * FROM visits ORDER BY time DESC LIMIT 20000').all();
          csv = '时间,IP,UA,城市\n' + (vs.results || []).map((v) =>
            [v.time, v.ip, v.ua, v.city || ''].map(csvCell).join(',')
          ).join('\n');
        }
        const fname = t === 'rsvp' ? 'rsvp.csv' : 'visits.csv';
        return new Response('\ufeff' + csv, {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'cache-control': 'no-store',
            'content-disposition': 'attachment; filename="' + fname + '"',
            ...cors,
          },
        });
      }
    }

    return fail('not found', 404);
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

/**
 * 出口统一补 CORS 头。
 * 之前 cors 只在 OPTIONS 和导出 CSV 上生效，其它响应一个都没带 ——
 * 于是邀请函后台从 file:// 或其它源打开时，所有 /api 请求都被浏览器拦掉。
 */
export async function onRequest(context) {
  let res;
  try {
    res = await handle(context);
  } catch (e) {
    const rid = randHex(4);
    console.error('[api] ' + rid, e && e.stack ? e.stack : e);
    res = json({ ok: false, error: '服务内部错误，请稍后重试（编号 ' + rid + '）' }, 500);
  }
  const cors = corsHeaders(context.env || {}, context.request);
  const h = new Headers(res.headers || {});
  Object.keys(cors).forEach(function (k) { if (!h.has(k)) h.set(k, cors[k]); });
  Object.keys(SEC_HEADERS).forEach(function (k) { if (!h.has(k)) h.set(k, SEC_HEADERS[k]); });
  return new Response(res.body, { status: res.status, headers: h });
}
