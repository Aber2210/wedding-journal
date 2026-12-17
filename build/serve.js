/**
 * 本地预览服务器（零依赖，只用 Node 内置模块）
 *
 * 为什么必须有它：请柬（refer）用了 <script type="module"> + importmap 加载
 * three.mjs / htm.mjs，而 ES module 在 file:// 下会被浏览器 CORS 策略直接拦截，
 * 页面会一直停在 loading。用 file:// 双击打开是看不了请柬的，必须走 http。
 *
 * 用法：node build/serve.js   然后浏览器打开 http://localhost:8080/
 */
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "public");
/* 端口优先级：命令行第 1 个参数 > 环境变量 PORT > 8080。
   8080 被别的进程占了又不方便杀时，可以 `node build/serve.js 8099` 换个端口。 */
const PORT = Number(process.argv[2]) || Number(process.env.PORT) || 8080;

/* .mjs 必须是 JS MIME，否则浏览器拒绝执行 module */
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};

/* ------------------------------------------------------------------
 * /api 的本地 mock
 * 本地没有 Workers/D1，邀请函后台（refer admin）一请求 /api 就 404，
 * 输什么 token 都进不去。这里给一份最小实现，让后台在本地能正常打开，
 * 数据为空（不塞假数据，免得和真实回执混在一起）。
 * ---------------------------------------------------------------- */
/* 本地预览每次启动随机生成令牌，避免"固定默认口令"被同网段设备利用；
   需要固定值时可显式设置 ADMIN_TOKEN 环境变量。 */
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || require("crypto").randomBytes(12).toString("hex");
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, authorization",
  "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
};
function sendJson(res, status, body, extra) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...CORS,
    ...(extra || {}),
  });
  res.end(JSON.stringify(body));
}
function handleApi(req, res, pathname) {
  if (req.method === "OPTIONS") { res.writeHead(204, CORS); res.end(); return true; }

  const group = (pathname.split("/")[2] || "").toLowerCase();
  const u = new URL(req.url, "http://localhost");

  /* 鉴权相关一律 404。
     婚礼记主应用用 GET /api/auth/admins 探测后端是否存在 —— 这里返回 404，
     它就会正确回落离线模式（默认密码 8888），而不是误以为"在线但没管理员"。 */
  if (group === "health") { sendJson(res, 200, { ok: true, db: true, r2: true, mock: true }); return true; }
  if (group === "auth") {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8", ...CORS });
    res.end("404 (本地 mock 不提供鉴权接口)");
    return true;
  }

  const token = u.searchParams.get("token") || "";
  if (token !== ADMIN_TOKEN) {
    sendJson(res, 403, { ok: false, error: "token 不正确（请使用启动时控制台打印的 token）" });
    return true;
  }

  switch (group) {
    case "stats":
      sendJson(res, 200, {
        ok: true,
        summary: { rsvpCount: 0, attendYes: 0, guestCount: 0, visitCount: 0 },
        rsvps: [], visits: [],
      });
      return true;
    case "feed": sendJson(res, 200, { ok: true, feed: [] }); return true;
    case "geo": sendJson(res, 200, { ok: true, geo: [] }); return true;
    case "config": sendJson(res, 200, { ok: true, config: {} }); return true;
    case "visit-del": sendJson(res, 200, { ok: true, deleted: 0 }); return true;
    case "push-test":
    case "push-custom": sendJson(res, 200, { ok: true, note: "本地 mock，未真正推送" }); return true;
    default: sendJson(res, 200, { ok: true }); return true;
  }
}

/* ------------------------------------------------------------------
 * 离线预览的观感对齐（与线上 _invite.js / _admin.js 注入保持一致）
 * 线上请柬/Console 的 HTML 由 Pages Functions 渲染时注入调整；
 * 本地预览直接回静态文件，若不补同样的调整，就会"本地看得到、线上看不到"：
 *   - 请柬：相册遮层默认关闭（图片上不叠题字/印章/角标/CLICK·3D VIEW）
 *   - Console：去竖向条形图、去「3D 地图」字样、去「出席意向 · 按日统计」
 * 只改返回的 HTML，不动 public/ 里的源文件。
 * ---------------------------------------------------------------- */
const mediaMock = require("./mock-media");

const ADMIN_FIX = '<style>.geo-bar-wrap{display:none!important}</style>' +  '<script>(function(){var g=false,a=false,n=40;' +
  'function fix(){' +
  'var v=document.getElementById("view-geo");' +
  'if(v&&!g){var h=v.querySelector(".card-head h3");if(h&&h.textContent.indexOf("3D")>=0)h.textContent="访客地理分布";g=true}' +
  'var c=document.getElementById("chAttend");' +
  'if(c){var d=c.closest?c.closest(".card"):null;if(d)d.style.display="none";' +
  'var r=c.closest?c.closest(".pie-row"):null;if(r)r.style.gridTemplateColumns="1fr";a=true}' +
  'if((!g||!a)&&n-->0)setTimeout(fix,300);}' +
  'fix();})();</script>';

/* 相册遮层 / 古风竖排题字 的离线预奏脚本（与线上 _invite.js 行为一致）。
   样式构建器 __BUILD_CSS_SRC__ 在启动时替换为 functions/_gufeng_css.js 的函数源码，
   保证线上 / 本地用同一份 lab 样式（单一来源，勿在此处手写样式）。 */
let OFF_ALBUM_PRELUDE = String.raw`(function(){
var buildCss=__BUILD_CSS_SRC__;
var A=Object.assign,done=false;
Object.assign=function(){var out=A.apply(this,arguments);
if(!done&&out&&out.gallery&&out.couple){done=true;Object.assign=A;try{apply(out)}catch(e){}}
return out;};
function n(v,d){var x=parseFloat(v);return isNaN(x)?d:x;}
function readCfg(){
try{var raw=localStorage.getItem("wb_wedding_cache_v1");if(!raw)return null;
var db=JSON.parse(raw);var rows=(db.data&&db.data.settings)||[];
for(var i=0;i<rows.length;i++)if(rows[i]&&rows[i]["键"]==="inviteCfg"){try{return JSON.parse(rows[i]["值"]||"{}")}catch(e){return null}}
}catch(e){}return null;}
function apply(merged){
var stored=readCfg()||{};
var st={};Object.assign(st,merged.style||{},stored.style||{});
var cfg={gallery:merged.gallery||stored.gallery||[],style:st};
var gf=(st.albumGufeng==="on"&&stored.gufeng)?stored.gufeng:null;
var hasCustomGallery=(stored.gallery||[]).some(function(x){return !!(x&&((Array.isArray(x.vtext)&&x.vtext.filter(Boolean).length)||(x.seal&&String(x.seal).trim())));});
function addStyle(id,css){var s=document.createElement("style");s.id=id;s.textContent=css;document.head.appendChild(s);}
if(!gf&&st.albumText!=="on"){
addStyle("wb-off-clean",".gallery3d .ph>span{display:none!important}");
(cfg.gallery||[]).forEach(function(x){x.vtext=[];x.seal="";});return;}
if(gf){
(cfg.gallery||[]).forEach(function(x){var vt=(x.vtext||[]).filter(Boolean);if(!hasCustomGallery||!vt.length){x.vtext=[gf.main||"",gf.sub||""];}if(!hasCustomGallery||!x.seal){x.seal=gf.seal||"";}});
var SEAL_FF="'GufengSeal','GufengZhuan','Jingfeng_ZSKSS','JFZSKSealScript','\u5d07\u7fb2\u7bc6\u9ad4','\u971e\u9d6c\u7bc6\u66f8','FZXiaoZhuanTi','\u6c49\u4eea\u7bc6\u4e66\u7e41','STKaiti','KaiTi',serif";
/* 诗句字体栈：GufengZhuan 必须在最前（简体码位齐全）。
   旧实现用 SEAL_FF（GufengSeal 在前，只收繁体）→ 简体字缺字回退成楷体。与 _invite.js 保持一致 */
var POEM_FF="'GufengZhuan','Jingfeng_ZSKSS','JFZSKSealScript','\u5d07\u7fb2\u7bc6\u9ad4','\u971e\u9d6c\u7bc6\u66f8','FZXiaoZhuanTi','\u6c49\u4eea\u7bc6\u4e66\u7e41','GufengSeal','STKaiti','KaiTi',serif";
var MOQU_FF="'GufengMoqu','GufengZhuan','STKaiti','KaiTi',serif";
var FACES={zhuan:{fam:"GufengZhuan",file:"gufeng-zhuan-min.woff2",ff:POEM_FF},
moqu:{fam:"GufengMoqu",file:"gufeng-moqu-min.woff2",ff:MOQU_FF},
xingkai:{fam:"GufengXingkai",file:"gufeng-xingkai-min.woff2",ff:"'GufengXingkai','HYXingKaiF','\u6c49\u4eea\u884c\u6977\u7e41','\u7ecf\u5178\u884c\u6977\u7e41','STXingkai','STKaiti','KaiTi',serif"},
shaohua:{fam:"GufengShaohua",file:"gufeng-shaohua-min.woff2",ff:"'GufengShaohua','PingFang SC','Microsoft YaHei',system-ui,sans-serif"}};
var fp=FACES[gf.font]||FACES.zhuan;
function wornMask(worn){worn=n(worn,2);if(worn<=0)return"";var seed=20260906;
function r(){seed=(seed*9301+49297)%233280;return seed/233280;}
var d="M0 0H100V100H0Z",i,x,y,rad;
for(i=Math.round(worn*7);i>0;i--){x=(4+r()*92).toFixed(1);y=(4+r()*92).toFixed(1);rad=(.9+r()*2.1).toFixed(2);d+="M"+x+" "+y+"a"+rad+" "+rad+" 0 1 0 .02 0z";}
for(i=Math.round(worn*3);i>0;i--){var e=Math.floor(r()*4);rad=(1+r()*2.4).toFixed(2);
x=e===1?100:(e===3?0:(r()*100).toFixed(1));y=e===0?0:((e===2||e===1)?(r()*100).toFixed(1):100);
d+="M"+x+" "+y+"a"+rad+" "+rad+" 0 1 0 .02 0z";}
var svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none"><path d="'+d+'" fill="#fff" fill-rule="evenodd"/></svg>';
return "data:image/svg+xml;charset=utf-8,"+encodeURIComponent(svg);}
var sealStyle=String(gf.sealStyle||"zhuibai");
if(sealStyle==="yin")sealStyle="baizhu";else if(sealStyle==="yang")sealStyle="zhuibai";
var css=buildCss({fontFaces:"@font-face{font-family:'GufengZhuan';src:url('assets/fonts/gufeng-zhuan-min.woff2') format('woff2');font-weight:400;font-style:normal;font-display:swap}@font-face{font-family:'GufengSeal';src:url('assets/fonts/gufeng-seal-min.woff2') format('woff2');font-weight:400;font-style:normal;font-display:swap}"+(fp.fam!=="GufengZhuan"?"@font-face{font-family:'"+fp.fam+"';src:url('assets/fonts/"+fp.file+"') format('woff2');font-weight:400;font-style:normal;font-display:swap}":""),
fontFF:fp.ff,size:n(gf.size,19),ls:n(gf.ls,0.22),color:gf.color||"#FFF9F0",stagger:n(gf.stagger,3),rule:n(gf.rule,1),sealFF:SEAL_FF,sealSize:n(gf.sealSize,2.1),sealStyle:sealStyle,maskURI:sealStyle==="zhuibai"?wornMask(gf.sealWorn!=null?gf.sealWorn:2):""});
addStyle("wb-off-gufeng",css);}
}})();`;

/* 本地保存的整份请柬配置（主应用保存时 POST /__localcfg 同步过来）；
   STYLE_CSS 复用线上 functions/_invite.js 导出的同款实现，避免本地/线上两处漂移 */
let LOCAL_CFG = {};
let STYLE_CSS = null;

function transformOfflineHtml(filePath, html, url) {
  const norm = path.resolve(filePath);
  if (norm === path.join(ROOT, "invite", "index.html")) {
    /* refer 把印章截断为 2 字；离线也放宽到 4（古风题字的 2x2 印章用）。
       未命中说明 refer 模板已变化，必须提示而不是静默失效 */
    const beforeSlice = html;
    let out = html.replace(/\.slice\(0,\s*2\)/, ".slice(0, 4)");
    if (out === beforeSlice) console.warn("[serve] 印章放宽（slice(0,2)→slice(0,4)）未命中 refer 模板，古风四字印可能只显示两字");

    /* 与线上 _invite.js 同序：先注入整份配置，
       refer 的 Object.assign(默认值, window.__WEDDING_CONFIG__ || {}) 会用它们覆盖默认值。 */
    let head = "";
    if (LOCAL_CFG && Object.keys(LOCAL_CFG).length) {
      /* 与线上 _invite.js 一致：旧默认背景音乐指向转码后的 mp3 */
      const cfgOut = Object.assign({}, LOCAL_CFG);
      if (!cfgOut.bgmUrl || cfgOut.bgmUrl === "assets/bgm.wav") cfgOut.bgmUrl = "assets/bgm.mp3";
      head += '<script>window.__WEDDING_CONFIG__=' +
        JSON.stringify(cfgOut).replace(/<\//g, "<\\/") + ";</scr" + "ipt>";
    }
    /* 预奏脚本：应用 相册遮层隐藏 / 古风竖排题字，与线上 _invite.js 行为一致 */
    head += '<script id="wb-off-album">' + OFF_ALBUM_PRELUDE + "</scr" + "ipt>";
    out = out.replace("<head>", "<head>" + head);

    /* 字体 / 字号 / 配色：复用线上同一份 styleCSS（单一来源，避免两处漂移） */
    try {
      if (STYLE_CSS && LOCAL_CFG && LOCAL_CFG.style) {
        const css = STYLE_CSS(LOCAL_CFG.style);
        if (css) out = out.replace("</head>", '<style id="wb-off-style">' + css + "</style></head>");
      }
    } catch (e) { /* 样式失败不影响页面打开 */ }

    /* 文案覆盖（页脚等）：与线上 _invite.js 同一套 I18N 合并方式 */
    try {
      const ov = LOCAL_CFG && LOCAL_CFG.i18nOverride;
      if (ov && Object.keys(ov).length) {
        out = out.replace(/const I18N = (\{[\s\S]*?\n\};)/, function (m, obj) {
          return "const I18N = (function(b,o){try{Object.keys(o||{}).forEach(function(l)" +
            "{b[l]=Object.assign(b[l]||{},o[l]||{});});}catch(e){}return b;})(" +
            obj.replace(/;\s*$/, "") + ", " + JSON.stringify(ov).replace(/<\//g, "<\\/") + ");";
        });
      }
    } catch (e) { /* 合并失败不影响页面打开 */ }
    return out;
  }
  if (norm === path.join(ROOT, "invite", "admin.html")) {
    let out = html;
    /* 与线上 _admin.js 一致：?token= 写入 localStorage 免密，并从地址栏抹掉 */
    const t = ((url && url.searchParams.get("token")) || "").replace(/[^0-9A-Za-z_\-.]/g, "").slice(0, 128);
    if (t) {
      out = out
        .replace("<head>", '<head><script>(function(){try{localStorage.setItem("wed-admin-token",' + JSON.stringify(t) + ');}catch(e){}})();</script>')
        .replace("</head>", '<script>(function(){try{history.replaceState(null,"",location.pathname);}catch(e){}})();</script></head>');
    }
    return out.replace("</head>", ADMIN_FIX + "</head>");
  }
  return html;
}

const server = http.createServer((req, res) => {
  let pathname, url;
  try {
    url = new URL(req.url, "http://localhost");
    pathname = decodeURIComponent(url.pathname);
  } catch (e) {
    res.writeHead(400); res.end("bad request"); return;
  }

  /* 媒体中心走内存 mock：本地就能上传、分组、拖动、删除，不必每次部署验证 */
  /* 本地 mock：备份接口只回一个假结果，方便点通 UI */
  if (pathname.indexOf("/api/backup") === 0) {
    const items = [];
    sendJson(res, 200, req.method === "POST"
      ? { ok: true, key: "b/backup-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json", size: 20480, counts: { records: 0, media: 0 } }
      : { ok: true, items: items });
    return;
  }
  if (pathname.indexOf("/api/media") === 0) {
    mediaMock.handleApi(req, res, pathname, url.search).catch(function (e) {
      res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
    });
    return;
  }
  if (pathname.indexOf("/invite/uploads/") === 0) { mediaMock.serveFile(req, res, pathname); return; }

  if (pathname.indexOf("/api/") === 0) { handleApi(req, res, pathname); return; }

  /* 主应用在本地保存请柬配置时，把整份配置同步过来。
     没有这一步，本地 /invite/ 只会用 refer 默认值 —— 后台改了名字/3D/页脚全都看不到效果。 */
  if (pathname === "/__localcfg" && req.method === "POST") {
    let raw = "";
    req.on("data", function (c) { raw += c; if (raw.length > 2e6) req.destroy(); });
    req.on("end", function () {
      try { LOCAL_CFG = (JSON.parse(raw) || {}).config || {}; } catch (e) { /* 忽略坏数据 */ }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", ...CORS });
      res.end(JSON.stringify({ ok: true, keys: Object.keys(LOCAL_CFG).length }));
    });
    return;
  }

  let filePath = path.join(ROOT, pathname);

  // 目录 -> index.html
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, "index.html");
  }
  // 无扩展名且文件不存在 -> 试 .html（让 /invite 也能用）
  if (!fs.existsSync(filePath) && !path.extname(filePath)) {
    const withHtml = filePath + ".html";
    if (fs.existsSync(withHtml)) filePath = withHtml;
  }

  // 越权保护
  if (!path.resolve(filePath).startsWith(ROOT)) {
    res.writeHead(403); res.end("forbidden"); return;
  }

  fs.readFile(filePath, (err, buf) => {
    if (err) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("404 " + pathname);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    let body = buf;
    if (ext === ".html") {
      try { body = Buffer.from(transformOfflineHtml(filePath, buf.toString("utf-8"), url), "utf-8"); } catch (e) { /* 转换失败就回原文件 */ }
    }
    let mtime = "";
    try { mtime = fs.statSync(filePath).mtime.toISOString(); } catch (e) { /* 忽略 */ }
    res.writeHead(200, {
      "content-type": MIME[ext] || "application/octet-stream",
      // 本地预览一律不缓存：改完刷新即可生效，避免"改了没反应"
      "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
      "pragma": "no-cache",
      "expires": "0",
      // 排障用：Network 里能看到这条响应对应的文件与磁盘修改时间
      "x-wb-src": path.relative(ROOT, filePath).replace(/\\/g, "/"),
      "x-wb-mtime": mtime,
      // 本地预览放宽，免得 module / fetch 被拦
      "access-control-allow-origin": "*",
    });
    res.end(body);
  });
});

/* 预奏脚本里的样式构建器来自 functions/_gufeng_css.js（ESM，单一来源），
   启动时把函数源码内嵌进预奏脚本，再开始监听。 */
Promise.all([
  import("../functions/_gufeng_css.js"),
  import("../functions/_invite.js"),
])
  .then(function (mods) {
    OFF_ALBUM_PRELUDE = OFF_ALBUM_PRELUDE.replace("__BUILD_CSS_SRC__", mods[0].buildGufengCss.toString());
    STYLE_CSS = mods[1].styleCSS;
    /* 只监听回环地址：局域网内其他设备无法访问本地 mock 后台 */
    server.listen(PORT, "127.0.0.1", onListening);
  })
  .catch((e) => {
    console.error("加载 functions/_gufeng_css.js 或 functions/_invite.js 失败：", e);
    process.exit(1);
  });

function onListening() {
  console.log("");
  console.log("  婚礼记 · 本地预览已启动");
  console.log("  ------------------------------------------");
  console.log("  主应用(后台)   http://localhost:" + PORT + "/");
  console.log("  电子请柬       http://localhost:" + PORT + "/invite/");
  console.log("  邀请函后台     http://localhost:" + PORT + "/invite/admin.html");
  console.log("  ------------------------------------------");
  console.log("  管理后台登录密码：8888（离线模式）");
  console.log("  邀请函后台 token：" + ADMIN_TOKEN);
  console.log("  ------------------------------------------");
  console.log("  本地 /api 是 mock：邀请函后台能打开，但数据为空（不塞假数据）；");
  console.log("  请柬页使用主应用保存时同步的配置（POST /__localcfg）；未保存过则用 refer 默认值。");
  console.log("  停止：Ctrl + C");
  console.log("");
}
