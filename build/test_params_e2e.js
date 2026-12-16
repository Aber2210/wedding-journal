/* 请柬参数逐项端到端测试：wrangler pages dev (8799) 上跑真实 functions 代码。
   流程：API 初始化/登录 → PUT 全量测试配置 → 打开 /invite/ 逐项断言 → 截图 → 输出报告 */
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright-core");

const B = process.env.E2E_BASE || "http://127.0.0.1:8799";
/* 运行环境可配置：本地 Windows 默认 Edge；CI 用 Playwright 自带 Chromium（不设 E2E_CHROMIUM 即可） */
const E2E_BOOT = process.env.E2E_BOOTSTRAP_TOKEN || "e2e-bootstrap-token-0123456789";
const EDGE_DEFAULT = "C:////Program Files (x86)////Microsoft////Edge////Application////msedge.exe";
function browserLaunchOptions() {
  const opts = { headless: true, args: ["--no-proxy-server"] };
  const exe = process.env.E2E_CHROMIUM || (process.platform === "win32" && fs.existsSync(EDGE_DEFAULT) ? EDGE_DEFAULT : "");
  if (exe) opts.executablePath = exe;
  return opts;
}
const OUT = path.join(__dirname, "shots");

const TEST_CFG = {
  couple: { a: "测试郎", b: "测试娘" },
  dateISO: "2027-01-01T10:00:00+08:00",
  lang: "zh",
  venue: "测试地点·临时工棚",
  amap: { lng: 120.5, lat: 30.5, name: "测试导航点" },
  photo: "assets/photos/wed-kiss-petals.jpg",
  heroBg: { url: "assets/photos/wed-gold-rings.jpg", dim: 0.7, blur: 4 },
  heroShape: { type: "rings", opacity: 0.3, scale: 1.5, y: 0 },
  /* 背景音乐故意指向 story.mp4（区别于默认 bgm.wav，证明注入生效） */
  bgmUrl: "assets/story.mp4",
  storyVideo: { sources: ["assets/story.mp4", "assets/bgm.wav"], poster: "assets/photos/wed-pink-bouquet.jpg" },
  gallery: [
    { src: "assets/photos/wed-couple-backlit.jpg", label: "T1, 2019", pos: "50% 30%", vtext: ["第一张景句测试", "甲辰春"], seal: "印一" },
    { src: "assets/photos/wed-kiss-petals.jpg", label: "T2, 2020", pos: "50% 25%", vtext: ["第二张景句测试", "乙巳夏"], seal: "印二" },
    { src: "assets/photos/wed-ceremony-balloons.jpg", label: "T3, 2021", pos: "50% 45%", vtext: ["第三张景句测试", "丙午秋"], seal: "印三" },
    { src: "assets/photos/wed-gold-rings.jpg", label: "T4, 2022", pos: "45% 55%", vtext: ["第四张景句测试", "丁未冬"], seal: "印四" },
    { src: "assets/photos/wed-pink-bouquet.jpg", label: "T5, 2023", pos: "35% 45%", vtext: ["第五张景句测试", "戊申"], seal: "印五" },
    { src: "assets/photos/wed-lakeside-chairs.jpg", label: "T6, 2026", pos: "50% 55%", vtext: ["第六张景句测试", "己酉春"], seal: "印六" }
  ],
  storyImages: [
    { src: "assets/photos/wed-rings-bouquet.jpg", pos: "45% 35%", cap: "测试图注甲" },
    { src: "assets/photos/wed-rings-hands.jpg", pos: "40% 45%", cap: "测试图注乙" },
    { src: "assets/photos/wed-kiss-petals.jpg", pos: "50% 30%", cap: "测试图注丙" }
  ],
  style: {
    font: "kai", fontCustom: "", scale: 1.2, titleScale: 1.5,
    albumText: "on", albumGufeng: "off",
    colors: { cream: "#FFFDE7", pink: "#FF80AB", rose: "#D81B60", roseDeep: "#880E4F", sage: "#7CB342", ink: "#263238" }
  },
  i18nOverride: { zh: { "hero.cn": "测试主标题", "section.gallery.title": "测试相册标题" } }
};

const results = [];
function rec(id, name, pass, detail) {
  results.push({ id, name, pass, detail: detail || "" });
  console.log((pass ? "OK   " : "FAIL ") + id + " " + name + (detail && !pass ? "  | " + detail : ""));
}
async function api(p, opt, token) {
  const h = Object.assign({ "content-type": "application/json" }, token ? { authorization: "Bearer " + token } : {});
  const r = await fetch(B + p, Object.assign({ headers: h }, opt));
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

(async function () {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

  /* ---------- 1. API 链路：初始化 -> 登录 -> 保存配置 ---------- */
  const init = await api("/api/auth/init", { method: "POST", body: JSON.stringify({ token: E2E_BOOT, name: "测试员", pwd: "test1234" }) });
  rec("A0", "API 初始化管理员", init.status === 200 && init.body.ok === true, JSON.stringify(init.body));
  const login = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ pwd: "test1234" }) });
  const token = login.body && login.body.token;
  rec("A1", "API 登录拿会话 token", !!token, JSON.stringify(login.body));
  const put = await api("/api/invite/config", { method: "PUT", body: JSON.stringify({ config: TEST_CFG }) }, token);
  rec("A2", "API 保存请柬配置", put.status === 200 && put.body.ok === true, JSON.stringify(put.body));
  const get = await api("/api/invite/config");
  const gotCfg = Object.assign({}, get.body.config);
  delete gotCfg.rev;            /* 服务端并发版本号，不属于用户配置内容 */
  delete gotCfg.hasAccessCode;  /* 匿名读取时服务端附加的门禁存在标记 */
  rec("A3", "API 回读配置一致", JSON.stringify(gotCfg) === JSON.stringify(TEST_CFG), "");

  /* ---------- 2. 浏览器逐项断言 ---------- */
  const browser = await chromium.launch(browserLaunchOptions());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 940 } })).newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e.message)));
  await page.goto(B + "/invite/", { waitUntil: "load" });
  await page.waitForTimeout(4500); /* three.js 主视觉加载 */

  const C = await page.evaluate(() => {
    const o = {};
    const CFG = window.__WEDDING_CONFIG__ || {};
    o.cfg = CFG;
    /* 主视觉 */
    const heroNames = document.querySelector(".hero-names");
    o.heroNames = heroNames && heroNames.textContent;
    o.heroShapeType = CFG.heroShape && CFG.heroShape.type;
    o.heroShapeOpacity = CFG.heroShape && CFG.heroShape.opacity;
    o.heroShapeScale = CFG.heroShape && CFG.heroShape.scale;
    const photoLayer = document.querySelector("[style*='background-image']") ||
      Array.from(document.querySelectorAll("div")).find((d) => (d.getAttribute("style") || "").indexOf("wed-gold-rings") >= 0);
    o.heroBgApplied = !!Array.from(document.querySelectorAll("div,img")).find((d) => (d.getAttribute("style") || "").indexOf("wed-gold-rings") >= 0);
    o.heroBgBlur = photoLayer ? (photoLayer.getAttribute("style") || "").match(/blur\(([^)]*)\)/) : null;
    const heroSection = document.querySelector(".hero") || document.body;
    o.canvasPresent = !!document.querySelector("canvas");
    /* 基本信息 */
    o.dateISO = CFG.dateISO;
    o.venueInDom = document.body.textContent.indexOf("测试地点·临时工棚") >= 0;
    /* 导航按钮由 CFG.amap 的经纬度渲染（按钮点击时拼高德链接），名称不一定直接进 DOM 文本 */
    o.amapCfgOk = !!(CFG.amap && Number(CFG.amap.lng) === 120.5 && Number(CFG.amap.lat) === 30.5 && CFG.amap.name === "测试导航点");
    o.navBtn = !!document.querySelector(".btn-nav");
    /* 主照片 */
    const invitePhoto = document.querySelector(".invite-photo");
    o.photoSrc = invitePhoto && invitePhoto.getAttribute("src");
    /* 文案覆盖 */
    o.heroCn = document.body.textContent.indexOf("测试主标题") >= 0;
    o.galleryTitle = Array.from(document.querySelectorAll(".block-head .en")).some((x) => x.textContent.indexOf("测试相册标题") >= 0);
    /* 相册：Swiper 循环会调整 DOM 顺序，按「主句-次句-印章」配对校验，不依赖索引 */
    o.vtextPairs = Array.from(document.querySelectorAll(".gallery3d .ph .vtext")).map(function (v) {
      const m = v.querySelector(".vmain"), s2 = v.querySelector(".vcol-sub"), k = v.querySelector(".seal");
      return { main: m && m.textContent, sub: s2 && s2.textContent, seal: k && k.textContent };
    });
    o.slideCount = document.querySelectorAll(".gallery3d .swiper-slide").length;
    /* 字体与排版 */
    o.rootFontSize = getComputedStyle(document.documentElement).fontSize;
    const sty = document.getElementById("wb-inv-style");
    o.styleCSS = sty ? sty.textContent : "";
    o.bodyFont = getComputedStyle(document.body).fontFamily;
    /* 配色 */
    o.roseVar = getComputedStyle(document.documentElement).getPropertyValue("--rose").trim();
    o.creamVar = getComputedStyle(document.documentElement).getPropertyValue("--cream").trim();
    /* 音乐视频 */
    o.bgmCfg = CFG.bgmUrl;
    const vid = document.querySelector("video");
    o.videoSrc = vid ? (vid.currentSrc || vid.src || (vid.querySelector("source") || {}).src || "") : "";
    /* 故事视频的占位海报是 .story-photo 的 CSS background-image（不是 video[poster]） */
    const sp = document.querySelector(".story-photo");
    o.storyPhotoBg = sp ? (sp.style.backgroundImage || "") : "";
    o.videoPoster = vid ? (vid.getAttribute("poster") || "") : "";
    /* 故事配图 */
    o.storyCap = document.body.textContent.indexOf("测试图注甲") >= 0;
    return o;
  });

  /* 主视觉与图案（shader 类，靠配置注入 + 截图双重验证） */
  rec("B1", "新郎/新娘名 -> Hero 主标题", C.heroNames && C.heroNames.indexOf("测试郎") >= 0 && C.heroNames.indexOf("测试娘") >= 0, String(C.heroNames));
  rec("B2", "heroShape.type=rings（3D 图案切换）", C.heroShapeType === "rings" && C.canvasPresent, "type=" + C.heroShapeType);
  rec("B3", "heroShape.opacity=0.3 注入", C.heroShapeOpacity === 0.3, String(C.heroShapeOpacity));
  rec("B4", "heroShape.scale=1.5 注入", C.heroShapeScale === 1.5, String(C.heroShapeScale));
  rec("B5", "heroBg.url 背景图应用", !!C.heroBgApplied, "");
  rec("B6", "heroBg.blur=4px 滤镜", !!(C.heroBgBlur && String(C.heroBgBlur[1]).indexOf("4") === 0), String(C.heroBgBlur && C.heroBgBlur[1]));
  rec("B7", "heroBg.dim=0.7 注入", C.cfg.heroBg && C.cfg.heroBg.dim === 0.7, String(C.cfg.heroBg && C.cfg.heroBg.dim));
  rec("B8", "heroShape.type 写入运行时配置", C.cfg.heroShape && C.cfg.heroShape.type === "rings", "");

  /* 基本信息 */
  rec("C1", "dateISO 覆盖（倒计时目标）", C.dateISO === "2027-01-01T10:00:00+08:00", String(C.dateISO));
  rec("C2", "婚礼地点覆盖", !!C.venueInDom, "");
  rec("C3", "地图经纬度/名称写入运行时配置", !!C.amapCfgOk, JSON.stringify(C.cfg.amap));
  rec("C4", "导航按钮按坐标渲染", !!C.navBtn, "");
  rec("C5", "主照片 photo 覆盖", C.photoSrc && C.photoSrc.indexOf("wed-kiss-petals") >= 0, String(C.photoSrc));

  /* 文案覆盖 */
  rec("D1", "i18n 覆盖 hero.cn=测试主标题", !!C.heroCn, "");
  rec("D2", "i18n 覆盖 section.gallery.title", !!C.galleryTitle, "");

  /* 相册与故事配图 */
  const firstPair = (C.vtextPairs || []).find((p) => p.main === "第一张景句测试") || {};
  rec("E1", "相册第 1 张景句（右列）", firstPair.main === "第一张景句测试", JSON.stringify(C.vtextPairs && C.vtextPairs.map((p) => p.main)));
  rec("E2", "相册第 1 张纪年（左列）", firstPair.sub === "甲辰春", String(firstPair.sub));
  rec("E3", "相册第 1 张印章", !!firstPair.seal && firstPair.seal.indexOf("印一") >= 0, String(firstPair.seal));
  rec("E4", "相册 6 张全部注入", C.slideCount >= 6, String(C.slideCount));
  rec("E5", "故事配图图注覆盖", !!C.storyCap, "");

  /* 字体与排版 */
  rec("F1", "字体预设 kai（楷体栈）", C.bodyFont.indexOf("KaiTi") >= 0, String(C.bodyFont).slice(0, 80));
  rec("F2", "字号 scale=1.2 -> html 19.2px", String(C.rootFontSize).indexOf("19.2") === 0 && /19\.2/.test(C.styleCSS), String(C.rootFontSize) + " / " + C.styleCSS.slice(0, 80));
  rec("F3", "主标题 titleScale=1.5", C.styleCSS.indexOf("*1.5") >= 0, "");

  /* 配色 */
  rec("G1", "配色 --rose=#D81B60", C.roseVar.toUpperCase() === "#D81B60", C.roseVar);
  rec("G2", "配色 --cream=#FFFDE7", C.creamVar.toUpperCase() === "#FFFDE7", C.creamVar);

  /* 音乐视频 */
  rec("H1", "bgmUrl 覆盖注入（story.mp4）", C.bgmCfg === "assets/story.mp4", String(C.bgmCfg));
  rec("H2", "故事视频源注入", C.videoSrc && C.videoSrc.indexOf("story.mp4") >= 0, String(C.videoSrc).slice(0, 90));
  rec("H3", "视频占位图注入（.story-photo 背景）", String(C.storyPhotoBg).indexOf("wed-pink-bouquet") >= 0, String(C.storyPhotoBg));

  /* ---------- 3. 截图 ---------- */
  await page.screenshot({ path: path.join(OUT, "params-1-主视觉.png") });
  await page.evaluate(() => { const g = document.querySelector(".gallery3d"); if (g) g.scrollIntoView({ block: "center" }); });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, "params-2-时光相册.png") });
  await page.evaluate(() => { const v = Array.from(document.querySelectorAll("h2, .venue-name")).find((x) => x.textContent.indexOf("测试地点") >= 0 || x.textContent.indexOf("导航") >= 0); if (v) v.scrollIntoView({ block: "center" }); });
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(OUT, "params-3-地点信息.png") });

  console.log("页面错误：", errs.length ? errs : "（无）");
  await browser.close();

  const fail = results.filter((r) => !r.pass).length;
  console.log("\n========== 结果汇总：" + (results.length - fail) + " 通过 / " + fail + " 失败 ==========");
  if (fail) results.filter((r) => !r.pass).forEach((r) => console.log("  失败项 " + r.id + " " + r.name + "  " + r.detail));
  process.exit(fail || errs.length ? 1 : 0);
})().catch((e) => { console.error("脚本失败：", e); process.exit(1); });
