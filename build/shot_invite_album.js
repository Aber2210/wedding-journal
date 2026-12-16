/* 验证时光相册的古风题字 + 印章斑驳遮罩：截图活动 slide 与印章特写 */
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

  /* 后台：开启古风（上一次 e2e 结束时关掉了） */
  await page.goto("http://localhost:8080/", { waitUntil: "load" });
  await page.waitForTimeout(800);
  if (!(await page.evaluate(() => document.getElementById("app") && document.getElementById("app").classList.contains("on")))) {
    await page.fill("#lockPwd", "8888");
    await page.click("#lockBtn");
    await page.waitForTimeout(900);
  }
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
  await page.waitForTimeout(700);

  /* 请柬：滚动到时光相册，截活动 slide 与印章特写 */
  await page.goto("http://localhost:8080/invite/", { waitUntil: "load" });
  await page.waitForTimeout(2500);
  const info = await page.evaluate(() => {
    const g = document.querySelector(".gallery3d");
    if (g) g.scrollIntoView({ block: "center" });
    const active = document.querySelector(".gallery3d .swiper-slide-active") ||
      document.querySelector(".gallery3d .swiper-slide");
    return { found: !!g, activeFound: !!active };
  });
  console.log("定位：", JSON.stringify(info));
  await page.waitForTimeout(1600);
  await page.screenshot({ path: path.join(OUT, "inv-album-1-整节.png") });
  const active = page.locator(".gallery3d .swiper-slide-active").first();
  await active.screenshot({ path: path.join(OUT, "inv-album-2-活动slide.png") });
  const seal = page.locator(".gallery3d .swiper-slide-active .seal").first();
  const sealBox = await seal.boundingBox();
  console.log("印章盒：", JSON.stringify(sealBox));
  if (sealBox) {
    await page.screenshot({
      path: path.join(OUT, "inv-album-3-印章特写.png"),
      clip: { x: sealBox.x - 20, y: sealBox.y - 20, width: sealBox.width + 40, height: sealBox.height + 40 },
    });
  }
  /* 3D 大图里的印章 */
  await page.locator(".gallery3d .swiper-slide-active").click();
  await page.waitForTimeout(1200);
  await page.locator(".viewer-card").screenshot({ path: path.join(OUT, "inv-album-4-3D大图.png") });

  console.log("页面错误：", errs.length ? errs : "（无）");
  await browser.close();
})().catch((e) => { console.error("失败：", e); process.exit(1); });
