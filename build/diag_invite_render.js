/* 诊断 v2：等字体就绪 -> 定位 Home,2023 slide -> 量印章/tap-hint -> 截图 */
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright-core");
const B = "http://127.0.0.1:8799";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const OUT = path.join(__dirname, "shots");
(async function () {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--no-proxy-server"] });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 940 }, deviceScaleFactor: 2 })).newPage();
  await page.goto(B + "/invite/", { waitUntil: "load" });
  await page.waitForTimeout(4000);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1500);
  await page.evaluate(() => { const g = document.querySelector(".gallery3d"); if (g) g.scrollIntoView({ block: "center" }); });
  await page.waitForTimeout(800);
  /* 用分页圆点切到第 5 张（Home, 2023） */
  for (let i = 0; i < 6; i++) {
    const label = await page.evaluate(() => { const a = document.querySelector(".gallery3d .swiper-slide-active .ph > span"); return a ? a.textContent : ""; });
    if (label.indexOf("2023") >= 0) break;
    await page.evaluate(() => {
      const bullets = document.querySelectorAll(".gallery3d .swiper-pagination-bullet");
      const cur = Array.from(bullets).findIndex((b) => b.classList.contains("swiper-pagination-bullet-active"));
      if (bullets[cur + 1]) bullets[cur + 1].click();
    });
    await page.waitForTimeout(900);
  }
  const d = await page.evaluate(() => {
    const act = document.querySelector(".gallery3d .swiper-slide-active .ph");
    const seal = act && act.querySelector(".seal");
    const hint = act && act.querySelector(".tap-hint");
    const out = { label: act && act.querySelector("span") && act.querySelector("span").textContent };
    if (act) { const r = act.getBoundingClientRect(); out.slide = [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }
    if (hint) { const r = hint.getBoundingClientRect(); out.hint = { rel: [Math.round(r.left - out.slide[0]), Math.round(r.top - out.slide[1])], size: [Math.round(r.width), Math.round(r.height)] }; }
    if (seal) {
      const cells = Array.from(seal.querySelectorAll("span")).map((s) => { const r = s.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
      const sr = seal.getBoundingClientRect();
      out.seal = { rect: [Math.round(sr.width), Math.round(sr.height)], cells, loaded: document.fonts.check('16px "GufengSeal"') };
    }
    return out;
  });
  console.log(JSON.stringify(d));
  const act = page.locator(".gallery3d .swiper-slide-active").first();
  await act.screenshot({ path: path.join(OUT, "fix2-请柬slide.png") });
  const sealEl = page.locator(".gallery3d .swiper-slide-active .seal").first();
  const sb = await sealEl.boundingBox();
  if (sb) await page.screenshot({ path: path.join(OUT, "fix2-印章特写.png"), clip: { x: sb.x - 6, y: sb.y - 6, width: sb.width + 12, height: sb.height + 12 } });
  await browser.close();
})().catch((e) => { console.error("失败：", e); process.exit(1); });
