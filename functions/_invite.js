/**
 * 请柬页（/invite）渲染：
 * 直接读取 refer 项目原样的 index.html，在 <head> 最早处注入 D1 中的请柬配置。
 * refer 源码里是 Object.assign(默认值, window.__WEDDING_CONFIG__ || {})，
 * 因此先注入即可覆盖默认值 —— refer 文件本身一行都不用改。
 */
import { buildGufengCss } from './_gufeng_css.js';
import { sha256Hex, safeEqual, parseCookie, gateTicket, gateCookieState, readBytesLimited } from './_edge.js';

/* 字体预设（对应请柬设置 →「字体与排版」） */
const FONT_STACKS = {
  serif: '"Noto Serif SC","Songti SC","STSong",Georgia,"Playfair Display",serif',
  song: '"Songti SC","STSong","SimSun","Noto Serif SC",serif',
  kai: '"KaiTi","STKaiti","Kaiti SC","楷体","Noto Serif SC",serif',
  xingkai: '"STXingkai","Xingkai SC","行楷","KaiTi","STKaiti","Noto Serif SC",serif',
  hei: '"PingFang SC","Microsoft YaHei","Hiragino Sans GB","Noto Sans SC",sans-serif',
  fangsong: '"FangSong","STFangsong","仿宋","Noto Serif SC",serif',
};
const HEX = /^#[0-9a-fA-F]{3,8}$/;
/* 只保留字体栈合法字符，防注入 */
function safeStack(s) {
  return String(s || "").replace(/[^0-9A-Za-z\u4e00-\u9fa5 ,"'_-]/g, "").trim().slice(0, 300);
}
/* 颜色只接受 #hex。古风诗句颜色曾直接拼进 <style>，
   传入 `red}</style><script>…` 就能对全体宾客形成存储型 XSS。 */
function safeColor(v, d) {
  const s = String(v == null ? "" : v).trim();
  return HEX.test(s) ? s : d;
}
function clampNum(v, d, lo, hi) {
  const n = parseFloat(v);
  if (isNaN(n)) return d;
  return Math.min(hi, Math.max(lo, n));
}
/* 访问码尝试限速（单 isolate 内存版）：4 位纯数字若不限速，1 万次请求即可穷举 */
const _gateHits = new Map();
function rateLimitedByIp(request, bucket, max, windowMs) {
  const ip = (request.headers && (request.headers.get("cf-connecting-ip")
    || (request.headers.get("x-forwarded-for") || "").split(",")[0].trim())) || "local";
  const k = bucket + "|" + ip;
  const now = Date.now();
  let rec = _gateHits.get(k);
  if (!rec || now - rec.t > windowMs) rec = { n: 0, t: now };
  rec.n++; rec.t = now;
  _gateHits.set(k, rec);
  /* 只淘汰过期键，绝不清空整表（整表 clear 会把正在生效的锁定一起解除） */
  if (_gateHits.size > 2000) {
    _gateHits.forEach(function (v, key) { if (now - v.t > windowMs) _gateHits.delete(key); });
    /* 仍超限时按插入顺序淘汰最旧项：否则表会长期 > 2000，每次请求都全表扫描 */
    while (_gateHits.size > 2000) _gateHits.delete(_gateHits.keys().next().value);
  }
  return rec.n > max;
}
const escHtml = function (s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
  });
};
/* 请柬外观覆盖：字体 / 字号 / 配色 -> CSS。refer 源码仍不改一行 */
export function styleCSS(st) {
  st = st || {};
  const out = [];
  const stack = st.font === "custom" ? safeStack(st.fontCustom) : (FONT_STACKS[st.font] || "");
  if (stack) out.push(":root{--serif:" + stack + "}");

  let s = Number(st.scale); if (!s || isNaN(s)) s = 1;
  s = Math.min(1.6, Math.max(0.7, s));
  if (s !== 1) {
    // refer 大量使用 rem（基于根字号 16px）+ body 的 15px，两处一起缩放
    out.push("html{font-size:" + (16 * s).toFixed(2) + "px}");
    out.push("body{font-size:" + (15 * s).toFixed(2) + "px}");
  }
  let ts = Number(st.titleScale); if (!ts || isNaN(ts)) ts = 1;
  ts = Math.min(2, Math.max(0.5, ts));
  if (ts !== 1) out.push(".hero-names{font-size:calc(clamp(2.6rem,8vw,5.2rem)*" + ts + ")}");

  const c = st.colors || {}, kv = [];
  [["cream", "--cream"], ["pink", "--pink"], ["rose", "--rose"],
   ["roseDeep", "--rose-deep"], ["sage", "--sage"], ["ink", "--ink"]]
    .forEach(function (p) {
      const v = String(c[p[0]] || "").trim();
      if (HEX.test(v)) kv.push(p[1] + ":" + v);
    });
  if (kv.length) out.push(":root{" + kv.join(";") + "}");
  return out.join("");
}

/** 把 <title> / description / OG 卡片换成配置里的真实信息。
 *  这些标签原本写死为示例新人（Krist & Moana / 2026-10-18 / 山语湖），
 *  微信分享出去就是错的时间地点。 */
function applyMeta(html, cfg, baseUrl) {
  const a = String((cfg.couple && cfg.couple.a) || '').trim();
  const b = String((cfg.couple && cfg.couple.b) || '').trim();
  const names = a && b ? a + ' & ' + b : '';
  const venue = String(cfg.venue || '').trim();
  let dateCn = '';
  const d = new Date(String(cfg.dateISO || ''));
  if (!isNaN(d.getTime())) {
    /* dateISO 带 +08:00，用 UTC 字段会偏移，这里显式加 8 小时再取日期 */
    const x = new Date(d.getTime() + 8 * 3600 * 1000);
    dateCn = x.getUTCFullYear() + '年' + (x.getUTCMonth() + 1) + '月' + x.getUTCDate() + '日';
  }
  if (!names && !dateCn && !venue) return html;

  const title = names ? names + ' 的婚礼邀请' : '婚礼邀请';
  const desc = [dateCn, venue].filter(Boolean).join(' · ');
  /* 必须用函数形式替换：替换串里若含 $& / $' 会被 String.replace 当作模式解释，
     把匹配点之后的整段文档插进标签里。 */
  html = html.replace(/<title>[^<]*<\/title>/, function () {
    return '<title>' + escHtml(title) + '</title>';
  });
  html = html.replace(/<meta name="description" content="[^"]*">/, function () {
    return '<meta name="description" content="' + escHtml(desc || title) + '">';
  });
  html = html.replace(/<meta property="og:title" content="[^"]*">/, function () {
    return '<meta property="og:title" content="' + escHtml(title) + '">';
  });
  html = html.replace(/<meta property="og:description" content="[^"]*">/, function () {
    return '<meta property="og:description" content="' + escHtml(desc || title) + '">';
  });
  /* 分享缩略图跟随主图配置 */
  const photoRaw = String(cfg.photo || "").trim();
  /* og:image 必须是绝对地址，微信/QQ 抓取才认；相对路径会拿不到缩略图 */
  const photo = photoRaw ? (function () {
    try {
      const u = new URL(photoRaw, baseUrl);
      /* 只放行 http(s)：javascript: / data: 不该出现在 og:image 里 */
      return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
    } catch (e) { return ''; }
  })() : "";
  if (photo) {
    html = html.replace(/<meta property="og:image" content="[^"]*">/, function () {
      return '<meta property="og:image" content="' + escHtml(photo) + '">';
    });
  }
  return html;
}

/* 访问码门禁页（配置里设了 accessCode 时才会出现） */
const GATE_COPY = {
  zh: {
    title: '见证幸福', sub: '这是一份私密请柬，请输入访问密码',
    note: '密码由新人提供 · 解锁后本机 7 天免输入', btn: '进 入',
    errBad: '邀请码不正确，请重新输入',
    errRate: '邀请码尝试次数过多，请 10 分钟后再试',
  },
  en: {
    title: 'A Private Invitation', sub: 'Private invitation — enter your access code.',
    note: 'Ask the couple for the code · unlocked for 7 days on this device', btn: 'ENTER',
    errBad: 'Incorrect code. Please try again.',
    errRate: 'Too many attempts. Please try again in 10 minutes.',
  },
};

function renderGate(pathname, msgKey, status, cfg, lang) {
  cfg = cfg || {};
  const L = lang === 'en' ? 'en' : 'zh';
  const C = GATE_COPY[L];
  /* 英文优先取 gate*En；未填则回落中文；再回落内置默认 */
  const raw = function (zhKey, enKey, def, max) {
    const v = (L === 'en' && cfg[enKey]) ? cfg[enKey] : (cfg[zhKey] || def);
    return escHtml(String(v).slice(0, max));
  };
  const title = raw('gateTitle', 'gateTitleEn', C.title, 32);
  const sub = raw('gateSub', 'gateSubEn', C.sub, 90);
  const note = raw('gateNote', 'gateNoteEn', C.note, 90);
  const err = msgKey ? '<div class="err">' + escHtml(msgKey === 'rate' ? C.errRate : C.errBad) + '</div>' : '';
  const brand = L === 'en' ? 'WEDDING JOURNAL · PRIVATE INVITATION' : '婚 礼 记 · 私 密 邀 请';
  return new Response(
    '<!DOCTYPE html><html lang="' + (L === 'en' ? 'en' : 'zh-CN') + '"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
    '<meta name="robots" content="noindex,nofollow">' +
    '<title>' + title + '</title><style>' +
    '*{box-sizing:border-box}html,body{height:100%;margin:0}' +
    'body{display:flex;align-items:center;justify-content:center;padding:20px;overflow:hidden;' +
    'background:linear-gradient(160deg,#FFF9F5 0%,#FBEDEE 55%,#F6DDE3 100%);' +
    'color:#5A4A4C;font:15px/1.7 "Songti SC","STSong","Noto Serif SC",Georgia,serif}' +
    '.wm{position:fixed;pointer-events:none;user-select:none;color:#C9A063;font-weight:700;line-height:1;opacity:.055}' +
    '.wm.a{font-size:52vmin;left:-6vmin;bottom:-12vmin}.wm.b{font-size:22vmin;right:2vmin;top:4vmin;opacity:.05}' +
    '.card{position:relative;width:min(88vw,360px);padding:4px;border-radius:22px;' +
    'background:conic-gradient(from 210deg,#B98A3A,#E7C982,#9C6F26,#D9B86F,#B98A3A);' +
    'box-shadow:0 24px 60px rgba(150,80,60,.26),0 2px 8px rgba(120,70,20,.32)}' +
    '.core{position:relative;padding:36px 28px 26px;border-radius:19px;background:rgba(255,253,248,.97);text-align:center;overflow:hidden}' +
    '.core::after{content:"";position:absolute;inset:9px;border:1px solid rgba(180,138,58,.38);border-radius:13px;pointer-events:none}' +
    '.medal{width:60px;height:60px;margin:0 auto 12px;border-radius:50%;display:flex;align-items:center;justify-content:center;' +
    'background:radial-gradient(circle at 35% 30%,#B23A27,#8E241A);color:#F5E7C8;font-size:25px;font-weight:700;' +
    'box-shadow:0 6px 18px rgba(142,36,26,.32),inset 0 0 0 2px rgba(245,231,200,.3)}' +
    '.eyebrow{font-family:Georgia,"Times New Roman",serif;font-size:12px;letter-spacing:.3em;text-indent:.3em;color:#A96A70;margin-bottom:6px}' +
    'h1{font-size:21px;font-weight:500;letter-spacing:.3em;text-indent:.3em;color:#5A4A4C;margin:0 0 6px}' +
    'p.sub{font-size:12.5px;color:#B08A8E;margin:0 0 18px;letter-spacing:.02em}' +
    '.err{font-size:12.5px;color:#C0392B;margin:0 0 10px}' +
    '.row{width:min(100%,260px);margin:0 auto}' +
    'input{width:100%;padding:12px 16px;border:1px solid rgba(201,138,142,.45);border-radius:10px;background:#FFFDFA;' +
    'color:#5A4A4C;font-size:16px;letter-spacing:.35em;text-align:center;outline:none;font-family:inherit}' +
    'input:focus{border-color:#B48A3A;box-shadow:0 0 0 3px rgba(201,160,99,.18)}' +
    'button{width:min(100%,260px);margin:12px auto 0;padding:12px;border:0;border-radius:10px;cursor:pointer;' +
    'background:linear-gradient(135deg,#C4586B,#A93A46);color:#FFF6E8;font-size:15px;letter-spacing:.5em;text-indent:.5em;font-family:inherit}' +
    'button:active{opacity:.88}' +
    '.note{font-size:11px;color:#C9A8AC;margin:12px 0 0;letter-spacing:.02em}' +
    '.brand{font-size:10px;letter-spacing:.28em;color:#B99A6A;margin-top:14px}' +
    '@media (max-width:380px){.core{padding:30px 22px 22px}.wm.a{font-size:46vmin}}' +
    'body.en h1{font-family:Georgia,"Times New Roman",serif;font-size:23px;letter-spacing:.1em;text-indent:0;line-height:1.35}' +
    'body.en .eyebrow{letter-spacing:.24em;text-indent:.24em}' +
    'body.en .sub{letter-spacing:0;line-height:1.6}' +
    'body.en .note{letter-spacing:0}' +
    'body.en .brand{letter-spacing:.16em;font-size:9.5px}' +
    '</style></head><body class="' + (L === 'en' ? 'en' : 'zh') + '">' +
    '<div class="wm a">囍</div><div class="wm b">囍</div>' +
    '<div class="card"><div class="core">' +
    '<div class="medal">囍</div>' +
    '<div class="eyebrow">WEDDING GATE</div>' +
    '<h1>' + title + '</h1>' +
    '<p class="sub">' + sub + '</p>' +
    err +
    '<form method="post" action="' + escHtml(pathname) + '">' +
    (L === 'en' ? '<input type="hidden" name="lang" value="en">' : '') +
    '<div class="row"><input name="code" type="password" inputmode="numeric" autocomplete="one-time-code" maxlength="12" placeholder="' + (L === 'en' ? 'Access code' : '访问密码') + '" required autofocus></div>' +
    '<button type="submit">' + C.btn + '</button></form>' +
    '<p class="note">' + note + '</p>' +
    '<div class="brand">' + brand + '</div>' +
    '</div></div></body></html>',
    {
      status: status || 401,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
      },
    }
  );
}

/** 锚点注入：找不到锚点必须显式报错，而不是静默返回原串。
 *  旧实现的 `html.replace('<head>', ...)` 在 refer 升级/格式化后会静默失效，
 *  表现为「后台改了每一项都不生效」，而且没有任何日志。 */
function injectAt(html, anchor, payload, tag, hits, before) {
  /* 用正则匹配，兼容 <head lang=...> / <HEAD> 等写法；找不到仍然抛错 */
  const re = new RegExp('<' + anchor.replace(/^<|>$/g, '') + '(\\s[^>]*)?>', 'i');
  const m = re.exec(html);
  if (!m) throw new Error('请柬模板缺少锚点：' + tag);
  const i = m.index;
  hits.push(tag);
  anchor = m[0];
  /* before=true 插在锚点之前（如 </head>）；否则插在锚点之后（如 <head>）。
     两种都必须保留锚点本身。 */
  const at = before ? i : i + anchor.length;
  return html.slice(0, at) + payload + html.slice(at);
}

export async function onRequest(context) {
  /* 主站走 /invite/*，资源路径传 '/invite/index.html'；独立站根路由复用同一路由文件，
     请求路径不带 /invite 前缀，此时资源在根目录 '/index.html'。 */
  const p = new URL(context.request.url).pathname.toLowerCase();
  const isInviteTree = p === '/invite' || p.indexOf('/invite/') === 0;
  return renderInvite(context, isInviteTree ? '/invite/index.html' : '/index.html');
}
/**
 * 渲染请柬页。assetPath 是 refer index.html 在【本项目】ASSETS 里的路径：
 *   主项目（/invite/* 路由）传 '/invite/index.html'；
 *   独立请柬站点（build/build-invite-site.js 生成的根路由项目）传 '/index.html'。
 */
export async function renderInvite(context, assetPath) {
  const { request, env } = context;
  const seg = (context.params && context.params.path ? context.params.path : []).filter(Boolean);

  /* 只把 /invite/assets/* 当静态资源透传。
     /invite/index.html 必须走渲染 —— 否则可以直接拿到未经门禁、未经配置注入的
     模板原文（显示示例新人、示例日期），门禁等于被一个 URL 后缀绕过。 */
  /* /invite/upload.html：宾客上传页。门禁不在这里判，/api/media/guest 会校验访问码 */
  if (seg.length === 1 && seg[0] === 'upload.html') {
    if (!env.ASSETS) return new Response('not found', { status: 404 });
    /* 主站资源在 /invite/ 下，独立请柬站点的资源在根目录 */
    const upAsset = assetPath.indexOf('/invite/') === 0 ? '/invite/upload.html' : '/upload.html';
    const res = await env.ASSETS.fetch(new URL(upAsset, new URL(request.url).origin).toString());
    const hh = new Headers(res.headers);
    hh.set('cache-control', 'no-store');
    if (!hh.has('x-content-type-options')) hh.set('x-content-type-options', 'nosniff');
    if (!hh.has('referrer-policy')) hh.set('referrer-policy', 'strict-origin-when-cross-origin');
    return new Response(res.body, { status: res.status, headers: hh });
  }
  if (seg.length && seg[0] === 'assets') {
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response('not found', { status: 404 });
  }

  const url = new URL(request.url);
  const assetReq = new Request(new URL(assetPath, url.origin), request);
  let res = env.ASSETS ? await env.ASSETS.fetch(assetReq) : null;
  /* 某些运行时（如 wrangler pages dev 的本地 ASSETS）会把 /invite/index.html
     归一化成 308 -> /invite/。这里跟随一次目录路径，两种环境都兼容。 */
  if (res && res.status >= 300 && res.status < 400) {
    const dirPath = assetPath.replace(/index\.html$/, '');
    if (dirPath !== assetPath) {
      res = await env.ASSETS.fetch(new Request(new URL(dirPath, url.origin), request));
    }
  }
  if (!res || !res.ok) return new Response('请柬页面缺失，请确认已部署请柬静态资源', { status: 404 });

  let html = await res.text();

  /* 读取失败必须"可见"：旧逻辑静默 catch 成空配置，
     表现为"后台改了每一项都不生效"却没有任何提示，极难排查。 */
  let cfg = {};
  let cfgErr = '';
  let cfgBroken = false;
  let cfgRow = null;
  try {
    if (!env.DB) throw new Error('D1 未绑定：请在 Cloudflare Pages 项目「设置 → 函数 → D1 数据库绑定」中绑定变量名为 DB 的数据库');
    cfgRow = await env.DB.prepare("SELECT value FROM invite_config WHERE key = 'inviteConfig'").first();
  } catch (e) {
    /* D1 故障：按"可访问性优先"渲染默认内容，但页面会有可见提示 */
    cfgErr = String((e && e.message) || e);
  }
  if (cfgRow && cfgRow.value) {
    try {
      cfg = JSON.parse(cfgRow.value) || {};
    } catch (e) {
      /* 配置损坏时无法判断是否设过访问码：宁可返回 503，也不能把
         本应受保护的内容直接公开（同一次故障下 API 已 fail-closed）。 */
      cfgBroken = true;
    }
  }
  if (cfgBroken) {
    return new Response(
      '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<meta name="robots" content="noindex,nofollow"><title>请柬暂时无法打开</title>' +
      '<style>html,body{height:100%;margin:0}body{display:flex;align-items:center;justify-content:center;' +
      'background:#FBF7F1;color:#3A2E28;font:16px/1.8 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;text-align:center}' +
      '.b{max-width:20em}h1{font-size:19px;font-weight:500;letter-spacing:.15em}p{color:#8A7A6E;font-size:14px}</style></head>' +
      '<body><div class="b"><h1>请柬暂时无法打开</h1><p>请柬配置出现异常，请联系新人后重试。</p></div></body></html>',
      { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } }
    );
  }
  if (!cfg || typeof cfg !== 'object') cfg = {};

  /* ---------- 访问码门禁 ----------
     只有在请柬配置里显式设置了 accessCode 才启用（默认不设 = 公开）。
     通过 ?code= 校验后下发 7 天 HttpOnly cookie，后续访问与回执接口都凭它放行。
     注意：/invite/assets/* 静态图片仍可被直接访问 —— 门禁保护的是请柬内容与回执，
     不是防住所有资源盗链。需要更严时请把相册迁到 R2 并加签名 URL。 */
  const accessCode = String(cfg.accessCode || '').trim();
  let gateRefreshCookie = '';
  if (accessCode) {
    /* 页面里注入的配置必须剔除访问码本身：否则每个进得来的宾客都能从源码读到码 */
    delete cfg.accessCode;
    /* 访问码由表单 POST 提交（地址栏/访问日志不再出现 ?code=）；GET ?code= 保留兼容旧链接 */
    let postedCode = '', postedLang = '';
    if (request.method === 'POST') {
      try {
        const rawBytes = await readBytesLimited(request, 4096);
        const ps = new URLSearchParams(new TextDecoder().decode(rawBytes));
        postedCode = ps.get('code') || '';
        postedLang = ps.get('lang') || '';
      } catch (e) { postedCode = ''; }
    }
    const given = postedCode || url.searchParams.get('code') || '';
    const have = parseCookie(request, 'wb_inv');
    /* 门禁语言：POST/URL 的 lang=en 优先，其次配置 lang；仅影响门禁页与错误提示 */
    const langParam = postedLang || url.searchParams.get('lang') || '';
    const gateLang = (langParam === 'en' || (!langParam && cfg.lang === 'en')) ? 'en' : 'zh';
    if (given && safeEqual(given, accessCode)) {
      /* 校验通过立即 303/302 去掉地址栏里的 code：避免码留在地址栏、历史记录与 Referer 里。
         英文访客保留 ?lang=en，进入请柬后仍是英文。 */
      const ticket = await gateTicket(accessCode);
      return new Response(null, {
        status: request.method === 'POST' ? 303 : 302,
        headers: {
          location: url.pathname + (gateLang === 'en' ? '?lang=en' : ''),
          'set-cookie': 'wb_inv=' + ticket + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800',
          'cache-control': 'no-store',
        },
      });
    }
    const state = await gateCookieState(have, accessCode);
    if (state !== 'valid' && state !== 'legacy') {
      /* 只有真的提交了码才计数：否则同一出口 IP（CGNAT）下 10 个正常访客
         就会把后面的人挡在门外。 */
      if (given) {
        if (rateLimitedByIp(request, 'gate', 10, 10 * 60 * 1000)) {
          return renderGate(url.pathname, 'rate', 429, cfg, gateLang);
        }
        return renderGate(url.pathname, 'bad', 401, cfg, gateLang);
      }
      return renderGate(url.pathname, '', 401, cfg, gateLang);
    }
    /* 持旧版静态 cookie 的访客：本次放行并换成带过期时间的新票据（宽限期后旧值失效） */
    if (state === 'legacy') {
      try {
        gateRefreshCookie = 'wb_inv=' + (await gateTicket(accessCode)) +
          '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800';
      } catch (e) { /* 升级失败不影响本次访问 */ }
    }
  }

  /* 相册题字遮层：默认关闭（图片上不叠任何文字）。
     vtext/seal 直接清数据（refer 的 VText 组件在两者皆空时不渲染）；
     图片角标（"Winter, 2022"）与 "CLICK · 3D VIEW" 提示是 refer 硬编码渲染的，
     用一段 CSS 隐藏。想恢复就在请柬设置 → 相册与故事配图里打开开关。
     古风竖排题字（albumGufeng）开启时优先级更高：覆盖每张图的题字/印章，
     并注入篆体字形与乌丝栏/印章样式。 */
  let cleanAlbum = false;
  const gf = (cfg.style && cfg.style.albumGufeng === 'on' && cfg.gufeng) ? cfg.gufeng : null;
  if (!gf && (!cfg.style || cfg.style.albumText !== 'on')) {
    (cfg.gallery || []).forEach(function (g) { g.vtext = []; g.seal = ''; });
    cleanAlbum = true;
  }
  let gufengStyle = '';
  if (gf) {
    (cfg.gallery || []).forEach(function (x) {
      /* 尊重每张图单独填的题字：图自己填了就用图自己的，没填才回落到古风全局句子 */
      const has = (x.vtext || []).filter(Boolean).length;
      if (!has) x.vtext = [gf.main || '', gf.sub || ''];
      if (!x.seal) x.seal = gf.seal || '';
    });
    /* refer 把印章截断为 2 字，放宽到 4 字（全文仅此一处 .slice(0, 2)）。
       必须验证替换命中：refer 模板一改就会静默不生效（四字印只显示两字），没有任何报错。 */
    const htmlBeforeSlice = html;
    html = html.replace(/\.slice\(0,\s*2\)/, '.slice(0, 4)');
    if (html === htmlBeforeSlice) cfgErr = cfgErr || '古风印章放宽（slice(0,2)→slice(0,4)）未命中模板';
    const base = url.pathname.replace(/\/+$/, ''); /* 主站 /invite，独立站 ''（根路径） */
    /* 印章固定篆书；诗句字体可切换（zhuan 默认 / xingkai / shaohua） */
    const SEAL_FF = '"GufengSeal","GufengZhuan","Jingfeng_ZSKSS","JFZSKSealScript","崇羲篆體","霞鶩篆書",' +
      '"FZXiaoZhuanTi","汉仪篆书繁","STKaiti","KaiTi",serif';
    /* 诗句字体栈：必须以 GufengZhuan（京奉篆书，简体码位齐全）开头。
       旧实现把 SEAL_FF 直接当诗句栈用（GufengSeal 排第一），而 GufengSeal 只收繁体码位，
       简体字缺字就沿栈一路回退到 STKaiti/KaiTi —— 即"篆体显示不全、部分字变楷体"。
       注意 GufengSeal 仍保留在栈末尾作兜底，印章则专用 SEAL_FF。 */
    const POEM_FF = '"GufengZhuan","Jingfeng_ZSKSS","JFZSKSealScript","崇羲篆體","霞鶩篆書",' +
      '"FZXiaoZhuanTi","汉仪篆书繁","GufengSeal","STKaiti","KaiTi",serif';
    /* 墨趣古风体：现代风格古风体，简体码位齐全，作为诗句字体的第二种选择 */
    const MOQU_FF = '"GufengMoqu","GufengZhuan","STKaiti","KaiTi",serif';
    const FONT_FACES = {
      zhuan: { fam: 'GufengZhuan', file: 'gufeng-zhuan-min.woff2', ff: POEM_FF },
      moqu: { fam: 'GufengMoqu', file: 'gufeng-moqu-min.woff2', ff: MOQU_FF },
      xingkai: { fam: 'GufengXingkai', file: 'gufeng-xingkai-min.woff2', ff:
        '"GufengXingkai","HYXingKaiF","汉仪行楷繁","经典行楷繁","STXingkai","华文行楷","STKaiti","KaiTi",serif' },
      shaohua: { fam: 'GufengShaohua', file: 'gufeng-shaohua-min.woff2', ff:
        '"GufengShaohua","PingFang SC","Microsoft YaHei",system-ui,sans-serif' }
    };
    const fp = FONT_FACES[gf.font] || FONT_FACES.zhuan;
    const n = function (v, d) { const x = parseFloat(v); return isNaN(x) ? d : x; };
    /* 阴文印章的斑驳遮罩：SVG evenodd 在红底和字上一起挖透明孔（含边缘残缺口），
       模拟石印年久、钤盖不均的斑驳印痕。gf.sealWorn：0=无 2=自然 3=浓 */
    const wornMask = function (worn) {
      worn = n(worn, 2);
      if (worn <= 0) return '';
      let seed = 20260906;
      const r = function () { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
      let d = 'M0 0H100V100H0Z';
      for (let i = Math.round(worn * 7); i > 0; i--) {
        const x = (4 + r() * 92).toFixed(1), y = (4 + r() * 92).toFixed(1), rad = (.9 + r() * 2.1).toFixed(2);
        d += 'M' + x + ' ' + y + 'a' + rad + ' ' + rad + ' 0 1 0 .02 0z';
      }
      for (let i = Math.round(worn * 3); i > 0; i--) {
        const e = Math.floor(r() * 4);           /* 0上 1右 2下 3左 */
        const rad = (1 + r() * 2.4).toFixed(2);
        const px = (e === 0 || e === 2) ? (r() * 100).toFixed(1) : (e === 1 ? 100 : 0);
        const py = (e === 1 || e === 3) ? (r() * 100).toFixed(1) : (e === 0 ? 0 : 100);
        d += 'M' + px + ' ' + py + 'a' + rad + ' ' + rad + ' 0 1 0 .02 0z';
      }
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none">' +
        '<path d="' + d + '" fill="#fff" fill-rule="evenodd"/></svg>';
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    };
    /* 印章术语：朱底白字 = 阴文（白文）zhuibai；白底朱字 = 阳文（朱文）baizhu。
       旧配置兼容：老 "yin"（当时误标，实际渲染白底朱字）→ baizhu；
       老 "yang"（当时误标，实际朱底白字）→ zhuibai。 */
    let sealStyle = String(gf.sealStyle || 'zhuibai');
    if (sealStyle === 'yin') sealStyle = 'baizhu';
    else if (sealStyle === 'yang') sealStyle = 'zhuibai';
    /* 样式主体：逐字搬运自 lab/gufeng-vtext 的现成实现（单一来源 functions/_gufeng_css.js，
       本地离线预览 build/serve.js 也用它），这里只传后台配置的参数。 */
    gufengStyle = buildGufengCss({
      fontFaces:
        '@font-face{font-family:"GufengZhuan";src:url("' + base + '/assets/fonts/gufeng-zhuan-min.woff2") format("woff2");' +
        'font-weight:400;font-style:normal;font-display:swap}' +
        '@font-face{font-family:"GufengSeal";src:url("' + base + '/assets/fonts/gufeng-seal-min.woff2") format("woff2");' +
        'font-weight:400;font-style:normal;font-display:swap}' +
        (fp.fam !== 'GufengZhuan'
          ? '@font-face{font-family:"' + fp.fam + '";src:url("' + base + '/assets/fonts/' + fp.file + '") format("woff2");' +
            'font-weight:400;font-style:normal;font-display:swap}'
          : ''),
      fontFF: fp.ff,
      size: clampNum(gf.size, 19, 8, 72),
      ls: clampNum(gf.ls, 0.22, 0, 1),
      /* 必须是 #hex 白名单：否则可闭合 </style> 注入脚本 */
      color: safeColor(gf.color, '#FFF9F0'),
      stagger: clampNum(gf.stagger, 3, 0, 40),
      rule: clampNum(gf.rule, 1, 0, 4),
      sealFF: SEAL_FF,
      sealSize: clampNum(gf.sealSize, 2.1, 0.5, 8),
      sealStyle: sealStyle,
      maskURI: sealStyle === 'zhuibai' ? wornMask(clampNum(gf.sealWorn, 2, 0, 3)) : '',
    });
  }

  /* 相册题字 / 古风竖排：装一个 Object.assign 钩子，抢在 refer 合并完默认配置后
     直接改【合并结果】里的相册数组。
     为什么必须这样：服务端改的是 cfg.gallery，而配置里常常没有 gallery 字段
     （线上目前就是空配置），旧逻辑 forEach 一轮都跑不到，refer 自带的默认题字
     「林间初逢光照处 / 囍印」照旧渲染 —— 这就是"古风移植过去了却无效"的原因。
     这里与本地预览 build/serve.js 的预奏脚本行为保持一致：线上 / 本地看到同样的结果。 */
  /* 相册来源改为「媒体分组」时，用分组里的照片覆盖 cfg.gallery：
     请柬端照旧读 gallery 数组，不需要改 refer 模板。 */
  if (cfg.galleryGroupId) {
    try {
      const rs = await env.DB.prepare(
        "SELECT r2key, name FROM media WHERE group_id = ? AND kind = 'image' " +
        "AND visibility = 'public' AND status = 'approved' AND deleted_at IS NULL " +
        'ORDER BY sort ASC, created_at DESC LIMIT 24'
      ).bind(String(cfg.galleryGroupId)).all();
      const rows = rs.results || [];
      if (rows.length) {
        const up = url.pathname.indexOf('/invite') === 0 ? '/invite/uploads/' : '/uploads/';
        cfg.gallery = rows.map(function (r) {
          return { src: up + r.r2key, label: r.name || '', pos: '50% 35%' };
        });
      }
    } catch (e) { /* 读失败沿用原配置，不能因为相册把整页拖挂 */ }
  }

  /* 背景音乐已转码为 mp3（1.4MB WAV → 115KB，单声道 22050Hz VBR q2）。
     refer 模板默认值与旧配置里都写着 'assets/bgm.wav'，这里统一改成 mp3；
     用户自定义的外链/其它路径原样保留。refer 源文件一行不改。 */
  if (!cfg.bgmUrl || cfg.bgmUrl === 'assets/bgm.wav') cfg.bgmUrl = 'assets/bgm.mp3';

  /* 是否「用户自己逐图填过题字/印章」：决定古风全局句是只补空位还是覆盖全部。
     refer 默认 gallery 自带示例题字（"林间初逢光照处/囍" 等），不能被当成用户配置；
     否则只开「古风竖排题字」不配相册时，页面上仍是 refer 示例诗句而非古风全局句。 */
  const galleryCustom = (cfg.gallery || []).some(function (x) {
    return !!(x && ((Array.isArray(x.vtext) && x.vtext.filter(Boolean).length) ||
      (x.seal && String(x.seal).trim())));
  });
  const preludeData = {
    albumGufeng: (cfg.style && cfg.style.albumGufeng) || 'off',
    albumText: (cfg.style && cfg.style.albumText) || 'off',
    gufeng: gf || null,
    overrideAll: !galleryCustom,
  };
  const prelude = '<script id="wb-inv-prelude">(function(){var A=Object.assign,done=false;' +
    'Object.assign=function(){var o=A.apply(this,arguments);' +
    'if(!done&&o&&o.gallery&&o.couple){done=true;Object.assign=A;try{' +
    'var P=' + JSON.stringify(preludeData).replace(/<\//g, '<\\/') + ';var g=o.gallery||[];var i;' +
    'if(P.albumGufeng==="on"&&P.gufeng){for(i=0;i<g.length;i++){' +
    'var vt=(g[i].vtext||[]).filter(Boolean);if(P.overrideAll||!vt.length){g[i].vtext=[P.gufeng.main||"",P.gufeng.sub||""];}' +
    'if(P.overrideAll||!g[i].seal){g[i].seal=P.gufeng.seal||"";}}}' +
    'else if(P.albumText!=="on"){for(i=0;i<g.length;i++){g[i].vtext=[];g[i].seal="";}}}catch(e){}}' +
    'return o;};})();</scr' + 'ipt>';

  const hits = [];
  const json = JSON.stringify(cfg).replace(/<\//g, '<\\/');
  const inject = '<script>window.__WEDDING_CONFIG__=' + json + ';</script>';
  html = injectAt(html, '<head>', prelude + inject, 'head', hits);
  /* 用所在目录做 base：/invite、/invite/、/invite/index.html 三种形态
     都能把相对图片解析到 /invite/ 下 */
  html = applyMeta(html, cfg, new URL('.', url.origin + url.pathname).href);

  /* 开启了宾客上传才显示入口 */
  if (cfg.guestUpload) {
    const isInvitePath = url.pathname.indexOf('/invite') === 0;
    const upPage = isInvitePath ? '/invite/upload.html' : '/upload.html';
    const fab = '<a id="wb-guest-up" href="' + upPage + '" style="' +
      'position:fixed;left:16px;bottom:calc(18px + env(safe-area-inset-bottom));z-index:60;' +
      'display:inline-flex;align-items:center;gap:6px;padding:9px 14px;border-radius:999px;' +
      'background:rgba(169,106,112,.92);color:#fff;font:13px/1 system-ui,-apple-system,\'PingFang SC\',sans-serif;' +
      'text-decoration:none;box-shadow:0 6px 18px rgba(169,106,112,.35);backdrop-filter:blur(6px)">' +
      '&#128247; 上传照片</a>';
    html = html.replace(/<\/body>/i, function () { return fab + '</body>'; });
  }

  // 「首页文字」覆盖：把配置里的 i18nOverride 合并进 refer 内部的 I18N 字典。
  // 同样是服务端渲染期替换，refer 源文件一个字都不改。
  try {
    if (cfg.i18nOverride && Object.keys(cfg.i18nOverride).length) {
      const before = html;
      const ov = JSON.stringify(cfg.i18nOverride).replace(/<\//g, '<\\/');
      html = html.replace(/const I18N = (\{[\s\S]*?\n\};)/, function (m, obj) {
        return 'const I18N = (function(b,o){try{Object.keys(o||{}).forEach(function(l)' +
          '{b[l]=Object.assign(b[l]||{},o[l]||{});});}catch(e){}return b;})(' +
          obj.replace(/;\s*$/, '') + ', ' + ov + ');';
      });
      if (html === before) cfgErr = cfgErr || '文案覆盖未生效：请柬模板的 I18N 结构已变化';
      else hits.push('i18n');
    }
  } catch (e) {
    cfgErr = cfgErr || ('文案覆盖注入失败：' + ((e && e.message) || e));
  }

  // 「字体 / 字号 / 配色」：以 <style> 覆盖 :root 变量与根字号，同样不改 refer 源文件
  try {
    const css = styleCSS(cfg.style);
    if (css) html = injectAt(html, '</head>', '<style id="wb-inv-style">' + css + '</style>', 'style', hits, true);
  } catch (e) { /* 样式失败也不影响页面打开 */ }

  // 相册遮层关闭时：隐藏图片上的角标与 "CLICK · 3D VIEW" 提示（放大数据查看器里图片下方的图注不受影响）
  if (cleanAlbum) {
    html = injectAt(html, '</head>', '<style id="wb-inv-clean">' +
      '.gallery3d .ph>span{display:none!important}</style>', 'clean', hits, true);
  }

  // 古风竖排题字：篆体字形（自托管子集）+ 乌丝栏 / 落款章样式
  if (gufengStyle) {
    html = injectAt(html, '</head>', '<style id="wb-inv-gufeng">' + gufengStyle + '</style>', 'gufeng', hits, true);
  }

  /* 配置异常时给出可见反馈：页面顶部角标（肉眼可见）+ 响应头（curl 可查） */
  if (cfgErr) {
    html = html.replace('</head>', '<div id="wb-inv-err" style="position:fixed;left:0;top:0;z-index:99999;' +
      'background:#B5402F;color:#fff;font:12px/1.5 system-ui,sans-serif;padding:6px 10px;max-width:100vw">' +
      '请柬配置未生效：' + cfgErr.replace(/[<>&"]/g, '') + '</div></head>');
  }
  const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
  /* 响应头必须是 ByteString（latin1）：中文直接写进去会让 new Response 抛
     "character ... greater than 255"，整页 500 —— 反而是最需要提示的时候看不到提示。
     所以这里做百分号编码；页面里另外用红条把原文显示出来给人看。 */
  /* 不再把内部错误原文写进响应头（会暴露 D1 绑定/表结构）；页面内红条仍保留给部署者 */
  /* 注入自检头仅排障时开启（INVITE_DEBUG=1）：默认不向公网暴露内部锚点命中信息 */
  if (env.INVITE_DEBUG === '1') headers['x-wb-inject'] = hits.join(',');
  if (gateRefreshCookie) headers['set-cookie'] = gateRefreshCookie;
  if (accessCode) headers['x-robots-tag'] = 'noindex, nofollow';

  return new Response(html, { status: 200, headers });
}
