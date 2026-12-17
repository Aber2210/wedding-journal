/**
 * 边缘函数共享工具（单一来源）
 *
 * 被 functions/api/[[path]].js 与 functions/_invite.js 共同 import，
 * 消除此前「safeEqual / sha256Hex / cookie 解析 / 门禁票据 / hmac 缓存」在两处各写一份的漂移风险。
 *
 * 注意：测试用 build/lib/load-fn.js 会按依赖顺序拼接本文件源码后执行，
 * 因此这里只允许使用顶层 function / const 声明，且不要在引用方重复声明同名顶层标识符。
 */

const MAX_JSON_BODY = 64 * 1024;        // 普通 JSON 请求体上限（字节）

function hex(buf) {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += ('0' + b[i].toString(16)).slice(-2);
  return s;
}
function randHex(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return hex(a.buffer);
}
/** 恒定时间比较：避免按字符提前返回带来的时序侧信道 */
function safeEqual(a, b) {
  a = String(a == null ? '' : a); b = String(b == null ? '' : b);
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
  return hex(buf);
}
function parseCookie(request, name) {
  const raw = (request.headers && (request.headers.get('cookie') || request.headers.get('Cookie'))) || '';
  const parts = String(raw).split(';');
  for (let i = 0; i < parts.length; i++) {
    const kv = parts[i].split('=');
    if (kv[0].trim() === name) {
      try { return decodeURIComponent(kv.slice(1).join('=').trim()); } catch (e) { return ''; }
    }
  }
  return '';
}
function clientIp(request) {
  return request.headers.get('cf-connecting-ip')
    || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim()
    || 'local';
}
function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });
}
function ok(data) { return json({ ok: true, ...(data || {}) }); }
function fail(msg, status = 400) { return json({ ok: false, error: msg }, status); }

/* 所有函数响应统一的安全头（public/_headers 只覆盖静态资源） */
const SEC_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=()',
};

/* ---------------- HMAC（密钥按 secret 缓存） ---------------- */
const _hmacKeys = new Map();
async function hmacKey(secret) {
  let k = _hmacKeys.get(secret);
  if (!k) {
    k = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
    );
    if (_hmacKeys.size >= 8) _hmacKeys.clear();
    _hmacKeys.set(secret, k);
  }
  return k;
}
async function hmacHex(secret, msg) {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(msg));
  return Array.from(new Uint8Array(sig)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
}

/* ---------------- 请求体流式限长（不依赖 Content-Length） ---------------- */
async function readBytesLimited(request, max) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      const v = step.value;
      if (!v || !v.byteLength) continue;
      total += v.byteLength;
      if (total > max) {
        try { await reader.cancel(); } catch (e) { /* 已关闭 */ }
        const err = new Error('payload too large');
        err.status = 413;
        throw err;
      }
      chunks.push(v);
    }
  } finally {
    try { reader.releaseLock(); } catch (e) { /* 已释放 */ }
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], off);
    off += chunks[i].byteLength;
  }
  return out;
}
async function readBody(request) {
  const bytes = await readBytesLimited(request, MAX_JSON_BODY);
  if (!bytes.length) return {};
  const txt = new TextDecoder().decode(bytes);
  let o;
  try {
    o = JSON.parse(txt);
  } catch (e) {
    const err = new Error('invalid json');
    err.status = 400;
    throw err;
  }
  /* JSON null / 数组 / 标量都当空对象处理，避免后续 b.tbl 抛 TypeError → 500 */
  return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
}
/* multipart 上传：同样先流式限长再解析，避免无 Content-Length 时整包驻留内存 */
async function readFormLimited(request, max) {
  const bytes = await readBytesLimited(request, max);
  const ct = request.headers.get('content-type') || '';
  return new Response(bytes, { headers: { 'content-type': ct } }).formData();
}

/* ---------------- 请柬门禁票据 ----------------
   旧版 cookie = sha256(code|wb-inv) 静态永久；新版 v2.<expMs>.<sha256(code|wb-inv|v2|expMs)>，
   服务端校验过期时间。旧值宽限到 GATE_V1_GRACE_UNTIL，期限内命中则换发新票据。 */
const GATE_V2_TTL = 7 * 24 * 3600 * 1000;
const GATE_V1_GRACE_UNTIL = Date.UTC(2026, 11, 24, 0, 0, 0);
async function gateTicket(code) {
  const exp = Date.now() + GATE_V2_TTL;
  const sig = await sha256Hex(code + '|wb-inv|v2|' + exp);
  return 'v2.' + exp + '.' + sig;
}
async function gateCookieState(cookie, code) {
  if (!cookie) return '';
  const parts = String(cookie).split('.');
  if (parts.length === 3 && parts[0] === 'v2') {
    const exp = Number(parts[1]);
    if (!isFinite(exp) || exp < Date.now()) return '';
    const want = await sha256Hex(code + '|wb-inv|v2|' + parts[1]);
    return safeEqual(parts[2], want) ? 'valid' : '';
  }
  if (Date.now() < GATE_V1_GRACE_UNTIL) {
    const legacy = await sha256Hex(code + '|wb-inv');
    return safeEqual(cookie, legacy) ? 'legacy' : '';
  }
  return '';
}

/* ---------------- 单 isolate 内存限速（S-04 单一实现） ----------------
   三个限速器（登录失败锁定 / 公开写接口 / 请柬门禁）此前分别是三份 Map 逻辑；
   现统一收口到这里，仅数据分区不同。均为 best-effort（单 isolate），
   严格限速请在 Cloudflare 控制台为对应路径配置 WAF Rate Limiting 规则。 */
function _rlBump(map, key, windowMs, maxSize) {
  const now = Date.now();
  let rec = map.get(key);
  if (!rec || now - rec.t > windowMs) rec = { n: 0, t: now };
  rec.n++; rec.t = now;
  map.set(key, rec);
  if (map.size > maxSize) {
    /* 先清过期项；仍超限时按插入顺序淘汰最旧项，避免每次请求全表扫描 */
    for (const [k, v] of map) { if (now - v.t > windowMs) map.delete(k); }
    while (map.size > maxSize) map.delete(map.keys().next().value);
  }
  return rec;
}
const _rlMap = new Map();
function rateLimited(request, bucket, max, windowMs) {
  return _rlBump(_rlMap, bucket + '|' + clientIp(request), windowMs, 5000).n > max;
}

const _loginFails = new Map(); // ip -> { n, t, until }
function loginBlocked(request) {
  const ip = clientIp(request);
  const rec = _loginFails.get(ip);
  if (!rec || !rec.until) return 0;
  if (Date.now() < rec.until) return Math.ceil((rec.until - Date.now()) / 1000);
  _loginFails.delete(ip);
  return 0;
}
function loginFail(request) {
  const ip = clientIp(request), now = Date.now();
  const rec = _loginFails.get(ip) || { n: 0, t: 0, until: 0 };
  if (now - rec.t > 5 * 60 * 1000) rec.n = 0; // 5 分钟窗口外清零
  rec.t = now; rec.n++;
  if (rec.n >= 10) { rec.until = now + 10 * 60 * 1000; rec.n = 0; }
  _loginFails.set(ip, rec);
  /* 只清过期项：整表 clear 会被"刷 5000 个 IP"利用来解除所有正在生效的锁定 */
  if (_loginFails.size > 5000) {
    for (const [key, v] of _loginFails) {
      if (!v.until || now > v.until) _loginFails.delete(key);
    }
    while (_loginFails.size > 5000) _loginFails.delete(_loginFails.keys().next().value);
  }
}
function loginOk(request) { _loginFails.delete(clientIp(request)); }

export {
  MAX_JSON_BODY, hex, randHex, sha256Hex, safeEqual, parseCookie, clientIp,
  json, ok, fail, SEC_HEADERS, hmacHex, readBytesLimited, readBody, readFormLimited,
  GATE_V2_TTL, GATE_V1_GRACE_UNTIL, gateTicket, gateCookieState,
  rateLimited, loginBlocked, loginFail, loginOk,
};
