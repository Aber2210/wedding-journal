/* 离线端到端：后台开启古风题字 → /invite/ 生效（预奏脚本 + 篆体 + 3D 大图） */
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright-core");

const OUT = path.join(__dirname, "shots");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

(async function () {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--no-proxy-server"] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 940 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e.message)));

  /* 1. 后台：登录 → 请柬设置 → 开古风 + 填文案 → 保存（写本机缓存） */
  await page.goto("http://localhost:8080/", { waitUntil: "load" });
  await page.waitForTimeout(800);
  await page.fill("#lockPwd", "8888");
  await page.click("#lockBtn");
  await page.waitForTimeout(900);
  await page.evaluate(() => { location.hash = "#/invadmin/setting"; window.dispatchEvent(new Event("hashchange")); });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    document.getElementById("s_albumText").value = "off";
    document.getElementById("s_gufeng").value = "on";
    document.getElementById("gf_main").value = "梦里挑灯看剑";
    document.getElementById("gf_sub").value = "梦回吹角连营";
    document.getElementById("gf_seal").value = "龙凤双印";
    document.getElementById("gf_sealStyle").value = "zhuibai";
    document.getElementById("gf_font").value = "zhuan";
    document.getElementById("gf_sealWorn").value = "2";
    document.getElementById("_invSave").click();
  });
  await page.waitForTimeout(800);
  const saved = await page.evaluate(() => {
    try {
      const db = JSON.parse(localStorage.getItem("wb_wedding_cache_v1") || "{}");
      const rows = (db.data && db.data.settings) || [];
      const rec = rows.filter((r) => r["键"] === "inviteCfg")[0];
      const cfg = JSON.parse((rec && rec["值"]) || "{}");
      return { albumGufeng: cfg.style && cfg.style.albumGufeng, seal: cfg.gufeng && cfg.gufeng.seal };
    } catch (e) { return { err: String(e) }; }
  });
  console.log("后台保存：", JSON.stringify(saved));

  /* 2. 打开请柬（离线预览）：预奏脚本应注入古风题字 */
  await page.goto("http://localhost:8080/invite/", { waitUntil: "load" });
  await page.waitForTimeout(2500);
  const inv = await page.evaluate(() => {
    const vt = document.querySelector(".gallery3d .ph .vtext");
    const seal = document.querySelector(".gallery3d .ph .seal");
    const sub = document.querySelector(".gallery3d .ph .vcol-sub");
    const gufengStyle = document.getElementById("wb-off-gufeng");
    return {
      hasVtext: !!vt, main: vt && vt.querySelector(".vmain") && vt.querySelector(".vmain").textContent,
      sub: sub && sub.textContent, seal: seal && seal.textContent,
      gufengCSS: !!gufengStyle, fontFace: gufengStyle && gufengStyle.textContent.indexOf("@font-face") >= 0,
      hideClean: !!document.getElementById("wb-off-clean"),
      fontLoaded: document.fonts.check('16px "GufengZhuan"'),
    };
  });
  console.log("离线请柬：", JSON.stringify(inv));
  await page.locator(".gallery3d .ph").first().screenshot({ path: path.join(OUT, "e2e-1-请柬古风.png") });

  /* 3. 3D 大图 */
  await page.locator(".gallery3d .swiper-slide").first().click();
  await page.waitForTimeout(1200);
  const viewer = await page.evaluate(() => {
    const v = document.querySelector(".viewer");
    const vt = v && v.querySelector(".vtext");
    return { open: !!v, main: vt && vt.querySelector(".vmain") && vt.querySelector(".vmain").textContent, seal: vt && vt.querySelector(".seal") && vt.querySelector(".seal").textContent };
  });
  console.log("3D 大图：", JSON.stringify(viewer));
  await page.locator(".viewer-card").screenshot({ path: path.join(OUT, "e2e-2-3D大图.png") });

  /* 4. 关掉开关再开页面：应回到隐藏遮层 */
  await page.keyboard.press("Escape");
  await page.goto("http://localhost:8080/", { waitUntil: "load" });
  await page.waitForTimeout(700);
  if (!(await page.evaluate(() => document.getElementById("app").classList.contains("on")))) {
    await page.fill("#lockPwd", "8888");
    await page.click("#lockBtn");
    await page.waitForTimeout(800);
  }
  await page.evaluate(() => { location.hash = "#/invadmin/setting"; window.dispatchEvent(new Event("hashchange")); });
  await page.waitForTimeout(400);
  await page.evaluate(() => { document.getElementById("s_gufeng").value = "off"; document.getElementById("_invSave").click(); });
  await page.waitForTimeout(700);
  await page.goto("http://localhost:8080/invite/", { waitUntil: "load" });
  await page.waitForTimeout(2000);
  const off = await page.evaluate(() => ({
    hasVtext: !!document.querySelector(".gallery3d .ph .vtext"),
    hideClean: !!document.getElementById("wb-off-clean"),
  }));
  console.log("关闭后：", JSON.stringify(off));

  console.log("页面错误：", errs.length ? errs : "（无）");
  await browser.close();
  const bad = !inv.hasVtext || !inv.gufengCSS || !inv.fontLoaded || inv.hideClean || !viewer.open || !off.hideClean || off.hasVtext || errs.length;
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error("失败：", e.message); process.exit(1); });
