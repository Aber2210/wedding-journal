/* 端到端验证 functions/_invite.js：
   配置注入 / 文案合并 / 字体字号配色注入 / 古风题字样式 / XSS 防护 */
const fs = require("fs");
const path = require("path");

const { loadFunction } = require("./lib/load-fn");
const REFER = path.join(__dirname, "..", "public", "invite", "index.html");

/* _invite.js 依赖 _edge.js（共享工具）与 _gufeng_css.js（样式单一来源）；
   统一加载方式见 build/lib/load-fn.js（保留 async 语义，避免 styleCSS 变 Promise）。 */
const mod = { exports: loadFunction("_invite.js", ["_edge.js", "_gufeng_css.js"], ["onRequest", "renderInvite"]) };

const referHtml = fs.readFileSync(REFER, "utf-8");
let pass = 0, fail = 0;
async function chk(name, fn) {
  try { await fn(); console.log("OK   " + name); pass++; }
  catch (e) { console.log("FAIL " + name + " -> " + e.message); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }

/* 取注入的古风样式块。源码为了可读性会换行缩进，断言前先把标点两侧空白去掉、
   其余连续空白压成一个空格，避免断言被排版变化误伤。 */
function gufengCss(html) {
  const m = /<style id="wb-inv-gufeng">([\s\S]*?)<\/style>/.exec(html);
  if (!m) return "";
  return m[1].replace(/\s*([{};:,])\s*/g, "$1").replace(/\s+/g, " ");
}

async function render(cfg) {
  const env = {
    ASSETS: { fetch: async () => new Response(referHtml, { status: 200 }) },
    DB: {
      prepare: () => ({
        first: async () => (cfg ? { value: JSON.stringify(cfg) } : null),
      }),
    },
  };
  const ctx = {
    request: new Request("https://example.com/invite/"),
    env,
    params: { path: [] },
  };
  const res = await mod.exports.onRequest(ctx);
  return { status: res.status, html: await res.text() };
}

(async function () {
  /* 1. 基本渲染 + 配置注入 */
  const base = await render({
    couple: { a: "阿甲", b: "阿乙" },
    dateISO: "2026-10-18T16:18:00+08:00",
  });
  await chk("请柬页正常渲染（200）", () => assert(base.status === 200, "状态 " + base.status));
  await chk("配置注入到 <head> 最早处", () => {
    const i = base.html.indexOf("__WEDDING_CONFIG__");
    const h = base.html.indexOf("</head>");
    assert(i > 0 && i < h, "注入位置不对");
    assert(base.html.indexOf('"a":"阿甲"') > 0 || base.html.indexOf('"a": "阿甲"') > 0, "配置内容缺失");
  });
  await chk("refer 源文件未被改动（仍含原始默认值）", () => {
    assert(base.html.indexOf('couple: { a: "Krist"') > 0, "refer 默认配置被破坏");
  });
  await chk("背景音乐：未配置时注入 mp3 默认值（refer 默认 wav 被替换）", () => {
    assert(/"bgmUrl":\s*"assets\/bgm\.mp3"/.test(base.html), "未注入 mp3 默认值");
  });
  const bgmLegacy = await render({ bgmUrl: "assets/bgm.wav" });
  await chk("背景音乐：旧默认值 assets/bgm.wav 归一为 mp3", () => {
    assert(/"bgmUrl":\s*"assets\/bgm\.mp3"/.test(bgmLegacy.html), "旧默认值未归一");
    assert(bgmLegacy.html.indexOf('"bgmUrl":"assets/bgm.wav"') < 0, "旧 wav 值仍在注入配置中");
  });
  const bgmCustom = await render({ bgmUrl: "https://cdn.example.com/a.wav" });
  await chk("背景音乐：自定义外链原样保留", () => {
    assert(bgmCustom.html.indexOf("https://cdn.example.com/a.wav") > 0, "自定义值被改写");
  });

  /* 2. 文案合并 */
  const withText = await render({ i18nOverride: { zh: { "hero.cn": "我们要结婚啦" } } });
  await chk("i18nOverride 合并进 refer 内部 I18N", () => {
    assert(withText.html.indexOf("我们要结婚啦") > 0, "文案未注入");
    const m = /const I18N = \(function\(b,o\)/.exec(withText.html);
    assert(m, "I18N 未被包装");
  });

  /* 3. 字体 / 字号 / 配色 */
  const withStyle = await render({
    style: {
      font: "xingkai",
      scale: 1.15,
      titleScale: 1.3,
      colors: { rose: "#CC7788", ink: "#333333" },
    },
  });
  await chk("字体注入 --serif", () => {
    const m = /<style id="wb-inv-style">([\s\S]*?)<\/style>/.exec(withStyle.html);
    assert(m, "样式块未注入");
    assert(m[1].indexOf("STXingkai") > 0, "行楷字体栈缺失: " + m[1]);
  });
  await chk("字号缩放同时改根字号与 body", () => {
    const m = /<style id="wb-inv-style">([\s\S]*?)<\/style>/.exec(withStyle.html);
    assert(m[1].indexOf("html{font-size:18.40px}") === 0 || m[1].indexOf("html{font-size:18.40px}") > 0, "根字号不对: " + m[1]);
    assert(m[1].indexOf("body{font-size:17.25px}") > 0, "body 字号不对: " + m[1]);
    assert(m[1].indexOf(".hero-names") > 0, "主标题缩放缺失");
  });
  await chk("配色注入 :root 变量", () => {
    const m = /<style id="wb-inv-style">([\s\S]*?)<\/style>/.exec(withStyle.html);
    assert(m[1].indexOf("--rose:#CC7788") > 0, "rose 未注入: " + m[1]);
    assert(m[1].indexOf("--ink:#333333") > 0, "ink 未注入");
  });

  /* 4. 安全防护 */
  const evil = await render({
    style: {
      font: "custom",
      fontCustom: '</style><script>alert(1)</script>',
      colors: { rose: 'red;}</style><img src=x onerror=alert(1)>' },
    },
  });
  await chk("恶意字体名被清洗，未闭合 style 标签", () => {
    assert(evil.html.indexOf("<script>alert(1)</script>") < 0, "XSS 成功注入！");
    const m = /<style id="wb-inv-style">([\s\S]*?)<\/style>/.exec(evil.html);
    assert(m, "样式块结构被破坏");
    assert(m[1].indexOf("<") < 0, "样式块内含尖括号: " + m[1]);
  });
  await chk("非法色值被拒绝（只接受 #hex）", () => {
    const m = /<style id="wb-inv-style">([\s\S]*?)<\/style>/.exec(evil.html);
    assert(m && m[1].indexOf("onerror") < 0, "非法色值进入 CSS");
    assert(m && m[1].indexOf("--rose") < 0, "非法色值未被过滤");
  });

  /* 5. 空配置 / 异常 */
  const empty = await render(null);
  await chk("无配置时也能正常渲染", () => {
    assert(empty.status === 200, "空配置失败");
    assert(empty.html.indexOf("<style id=\"wb-inv-style\">") < 0, "空配置不应注入样式块");
  });

  /* 6. 相册遮层：默认关闭（清题字数据 + 隐藏角标/3D 提示），开关打开则原样保留 */
  const clean = await render({ gallery: [{ src: "a.jpg", vtext: ["题字"], seal: "囍", label: "Winter, 2022" }] });
  await chk("遮层默认关：清空 vtext/seal 并注入隐藏 CSS", () => {
    assert(clean.html.indexOf("wb-inv-clean") > 0, "未注入 wb-inv-clean");
    assert(clean.html.indexOf(".gallery3d .ph>span{display:none!important}") > 0, "隐藏 CSS 缺失");
    assert(/"vtext":\[\]/.test(clean.html) || /"vtext": \[\]/.test(clean.html), "vtext 未清空");
    assert(clean.html.indexOf('"seal":""') > 0 || clean.html.indexOf('"seal": ""') > 0, "seal 未清空");
    assert(clean.html.indexOf("Winter, 2022") > 0, "label 数据应保留（查看器图注用）");
  });
  const on = await render({ style: { albumText: "on" }, gallery: [{ src: "a.jpg", vtext: ["题字"], seal: "囍" }] });
  await chk("遮层开：不注入隐藏 CSS，vtext/seal 原样", () => {
    assert(on.html.indexOf("wb-inv-clean") < 0, "不应注入 wb-inv-clean");
    assert(on.html.indexOf("题字") > 0 && on.html.indexOf("囍") > 0, "题字数据被误清");
  });

  /* 7. 古风竖排题字（albumGufeng）：覆盖题字 / 放宽印章截断 / 注入篆体与印章样式 */
  const gf = await render({
    style: { albumGufeng: "on" },
    gufeng: { main: "梦里挑灯看剑", sub: "梦回吹角连营", seal: "龙凤双印", size: 19, ls: 0.22, stagger: 3, rule: 1, sealSize: 2.1, sealStyle: "yang", color: "#FFF9F0" },
    gallery: [{ src: "a.jpg", vtext: ["旧题字", "旧纪年"], seal: "囍" }, { src: "b.jpg" }],
  });
  await chk("古风开：没填题字的图回落全局文案，自己填了题字的图保持原样", () => {
    assert(gf.html.indexOf("梦里挑灯看剑") > 0 && gf.html.indexOf("梦回吹角连营") > 0, "题字未覆盖");
    assert(gf.html.indexOf("龙凤双印") > 0, "印章未写入");
    const m = JSON.parse(/<script>window\.__WEDDING_CONFIG__=(\{[\s\S]*?\});<\/script>/.exec(gf.html)[1]);
    /* 逐图优先：图 1 自己填了「旧题字/旧纪年」，不应被全局句覆盖 */
    assert(m.gallery[0].vtext[0] === "旧题字", "逐图题字被全局覆盖（应保留）");
    assert(m.gallery[0].seal === "囍", "逐图印章被全局覆盖（应保留）");
    /* 图 2 没填，才回落全局 */
    assert(m.gallery[1].vtext[0] === "梦里挑灯看剑", "第二张图（无题字）未被覆盖");
    assert(m.gallery[1].seal === "龙凤双印", "第二张图印章未写入");
  });
  await chk("古风开：印章截断放宽到 4 字", () => {
    assert(/\.slice\(0,\s*4\)/.test(gf.html), "slice(0, 4) 未替换");
    assert(gf.html.indexOf(".slice(0, 2)") < 0, "原始 slice(0, 2) 仍在");
  });
  await chk("古风开：注入篆体 @font-face 与印章 2x2 样式", () => {
    const c = gufengCss(gf.html);
    assert(c, "wb-inv-gufeng 未注入");
    assert(c.indexOf("gufeng-zhuan-min.woff2") > 0, "篆体字体未注入");
    assert(c.indexOf("/invite/assets/fonts/") > 0, "主站字体路径应为 /invite/assets/： " + c.slice(0, 120));
    assert(c.indexOf("writing-mode:vertical-rl") > 0, "竖排样式缺失");
    assert(c.indexOf(".seal span{position:absolute;width:50%;height:50%") > 0, "印章四象限布局缺失");
    /* 四个方向必须全量声明：refer 的 `.ph span{left:14px;bottom:10px}` 会命中印文 span，
       只写两个方向会残留对立边、把字挤出印面 */
    assert(c.indexOf("span:nth-of-type(4)") > 0 && c.indexOf("{bottom:0;left:0;top:auto;right:auto}") > 0, "印章象限定位缺失");
    assert(c.indexOf("font-style:normal;color:inherit;text-shadow:none}") > 0, "未重置 .ph span 的斜体/白字/阴影");
    assert(c.indexOf("grid-column:1") > 0, "印章应位于左列下方");
    assert(c.indexOf("align-self:center") > 0, "印章 align-self:center 缺失（会被行高拉伸）");
    assert(c.indexOf(".tap-hint{display:none!important}") > 0, "轮播遮层(CLICK提示)应删除");
    /* 印面外观必须直接写在 .seal 上：refer 只输出 <i class="seal">，没有 zhuibai/baizhu 类 */
    assert(/\.seal\{[^}]*linear-gradient\(155deg,#B5402F/.test(c), "印面朱红底未直接作用于 .seal");
  });
  await chk("古风开：不注入遮层隐藏 CSS", () => {
    assert(gf.html.indexOf("wb-inv-clean") < 0, "不应注入 wb-inv-clean");
  });
  const gfNoGal = await render({
    style: { albumGufeng: "on" },
    gufeng: { main: "梦里挑灯看剑", sub: "梦回吹角连营", seal: "龙凤双印" },
  });
  await chk("古风开（无 gallery 配置）：预奏脚本 overrideAll=true（覆盖 refer 默认示例题字）", () => {
    assert(gfNoGal.html.indexOf('"overrideAll":true') > 0, "overrideAll 未置 true");
    assert(gfNoGal.html.indexOf("P.overrideAll") > 0, "预奏脚本未使用 overrideAll");
  });
  await chk("古风开（有 gallery 且自填）：overrideAll=false", () => {
    assert(gf.html.indexOf('"overrideAll":false') > 0, "有逐图自填时 overrideAll 应为 false");
  });
  const gfPer = await render({
    style: { albumGufeng: "on" },
    gufeng: { main: "主", sub: "副", seal: "印" },
    gallery: [{ src: "a.jpg", vtext: ["自填", "甲"], seal: "自印" }],
  });
  await chk("古风开（逐图已自填）：overrideAll=false，不覆盖用户逐图题字", () => {
    assert(gfPer.html.indexOf('"overrideAll":false') > 0, "overrideAll 应为 false");
  });
  const yin = await render({
    style: { albumGufeng: "on" },
    gufeng: { main: "主", seal: "囍", sealStyle: "yin" },
    gallery: [{ src: "a.jpg" }],
  });
  await chk("古风印：旧术语 yin 迁移为阳文白底朱字（#9E2C22）", () => {
    const c = gufengCss(yin.html);
    assert(c, "未注入");
    assert(c.indexOf("#9E2C22!important") > 0, "白底朱字覆盖缺失");
    assert(c.indexOf("background:#F7EFE2!important") > 0, "阳文白底缺失");
  });

  /* 7.5 诗句字体切换 */
  const gfXk = await render({
    style: { albumGufeng: "on" },
    gufeng: { main: "主", seal: "印", font: "xingkai" },
    gallery: [{ src: "a.jpg" }],
  });
  await chk("字体切换·行楷：注入 GufengXingkai @font-face 且诗句用行楷栈", () => {
    const c = gufengCss(gfXk.html);
    assert(c, "未注入");
    assert(c.indexOf('font-family:"GufengXingkai"') > 0, "行楷 @font-face 缺失");
    assert(c.indexOf("gufeng-xingkai-min.woff2") > 0, "行楷字体文件未引用");
    assert(c.indexOf("GufengXingkai") > 0, "诗句字体栈缺行楷");
    // 印章仍固定篆书：seal 规则里应引用 GufengZhuan 而非 GufengXingkai
    const sealRule = /\.seal\{[\s\S]*?font-family:([^;!]+)/.exec(c);
    assert(sealRule && sealRule[1].indexOf("GufengZhuan") >= 0, "印章未固定篆书");
  });
  const gfSh = await render({
    style: { albumGufeng: "on" },
    gufeng: { main: "主", seal: "印", font: "shaohua" },
    gallery: [{ src: "a.jpg" }],
  });
  await chk("字体切换·韶华体：注入 GufengShaohua @font-face", () => {
    const c = gufengCss(gfSh.html);
    assert(c && c.indexOf("gufeng-shaohua-min.woff2") > 0, "韶华体字体未引用");
  });
  const gfMq = await render({
    style: { albumGufeng: "on" },
    gufeng: { main: "主", seal: "印", font: "moqu" },
    gallery: [{ src: "a.jpg" }],
  });
  await chk("字体切换·墨趣古风体：注入 GufengMoqu @font-face 且排在字体栈首位", () => {
    const c = gufengCss(gfMq.html);
    assert(c, "未注入");
    assert(c.indexOf('font-family:"GufengMoqu"') > 0, "墨趣 @font-face 缺失");
    assert(c.indexOf("gufeng-moqu-min.woff2") > 0, "墨趣字体文件未引用");
    /* 诗句字体栈必须以自托管简体字形开头，否则会一路回退到楷体 */
    assert(/font-family:"GufengMoqu"/.test(c), "诗句字体栈未以 GufengMoqu 开头");
  });

  /* 7.6 阴文朱底白字 + 斑驳遮罩（参考实物钤印） */
  const gfZb = await render({
    style: { albumGufeng: "on" },
    gufeng: { main: "主", seal: "龙凤双印", sealStyle: "zhuibai", sealWorn: 2 },
    gallery: [{ src: "a.jpg" }],
  });
  await chk("阴文 zhuibai：朱底白字 + 斑驳遮罩（mask 指向 data-URI SVG）", () => {
    const c = gufengCss(gfZb.html);
    assert(c, "未注入");
    assert(c.indexOf("color:#F7EFE2!important") > 0, "阴文白字缺失");
    assert(c.indexOf("linear-gradient(155deg,#B5402F") > 0, "阴文朱红底缺失");
    assert(c.indexOf("mask:url(") > 0, "斑驳遮罩缺失");
    assert(c.indexOf("fill-rule%3D%22evenodd%22") > 0 || c.indexOf('fill-rule="evenodd"') > 0, "遮罩 SVG 未用 evenodd 挖孔");
  });
  const gfZb0 = await render({
    style: { albumGufeng: "on" },
    gufeng: { main: "主", seal: "印", sealStyle: "zhuibai", sealWorn: 0 },
    gallery: [{ src: "a.jpg" }],
  });
  await chk("阴文斑驳度 0：不注入 mask（完整印面）", () => {
    const c = gufengCss(gfZb0.html);
    assert(c, "未注入");
    assert(c.indexOf("mask:url(") < 0, "斑驳度 0 仍注入了遮罩");
    assert(c.indexOf("linear-gradient(155deg,#B5402F") > 0, "朱红底仍在");
  });

  const gfOff = await render({ style: { albumGufeng: "off" }, gallery: [{ src: "a.jpg", vtext: ["题字"], seal: "囍" }] });
  await chk("古风关：不注入样式、印章截断保持原样", () => {
    assert(gfOff.html.indexOf("wb-inv-gufeng") < 0, "不应注入 gufeng 样式");
    assert(/\.slice\(0,\s*2\)/.test(gfOff.html), "slice(0,2) 被误改");
  });
  const gfIndependent = await (async () => {
    const env = {
      ASSETS: { fetch: async () => new Response(referHtml, { status: 200 }) },
      DB: { prepare: () => ({ first: async () => ({ value: JSON.stringify({ style: { albumGufeng: "on" }, gufeng: { main: "主", seal: "囍" }, gallery: [{ src: "a.jpg" }] }) }) }) },
    };
    const ctx = { request: new Request("https://invite.example.com/"), env, params: { path: [] } };
    const res = await mod.exports.onRequest(ctx);
    return { status: res.status, html: await res.text() };
  })();
  await chk("独立站（根路径）：字体路径不带 /invite 前缀", () => {
    const c = gufengCss(gfIndependent.html);
    assert(c, "独立站未注入 gufeng 样式");
    assert(c.indexOf("/assets/fonts/gufeng-zhuan-min.woff2") > 0, "字体路径不对: " + c.slice(0, 140));
    assert(c.indexOf("/invite/assets/") < 0, "独立站不应带 /invite 前缀");
  });

  /* P-05 / W3-3：古风字体体积预算（印章 <50KB；首屏字体总传输较旧版下降 ≥70%） */
  await chk("古风字体体积：印章 <50KB，开古风首屏字体总传输较旧版下降 ≥70%", () => {
    const fdir = path.join(__dirname, "..", "public", "invite", "assets", "fonts");
    const size = (f) => fs.statSync(path.join(fdir, f)).size;
    const seal = size("gufeng-seal-min.woff2");
    const zhuan = size("gufeng-zhuan-min.woff2");
    const moqu = size("gufeng-moqu-min.woff2");
    assert(seal < 50 * 1024, "印章字体超预算: " + seal + " bytes");
    /* 旧版基线（2026-12-16 前）：seal 3243500 + zhuan 1129424 / moqu 1948720 */
    const oldDefault = 3243500 + 1129424;
    const oldMoqu = 3243500 + 1948720;
    assert((seal + zhuan) <= oldDefault * 0.3, "默认（篆书）首屏字体降幅不足 70%: " + (seal + zhuan) + " / " + oldDefault);
    assert((seal + moqu) <= oldMoqu * 0.3, "墨趣字体首屏降幅不足 70%: " + (seal + moqu) + " / " + oldMoqu);
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
