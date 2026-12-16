/* 验证本轮四处改动：相册无遮层 / Console 无条形图+3D字样+按日统计 */
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright-core");

const OUT = path.join(__dirname, "shots");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

(async function () {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e.message)));

  /* 1. 请柬页：时光相册无遮层 */
  await page.goto("http://localhost:8080/invite/", { waitUntil: "load" });
  await page.waitForTimeout(3500);
  /* 滚到相册区触发 Reveal */
  await page.evaluate(() => {
    const g = document.getElementById("gallery3d-root") || document.querySelector(".gallery3d");
    if (g) g.scrollIntoView({ block: "center" });
  });
  await page.waitForTimeout(2500);
  const overlay = await page.evaluate(() => {
    const ph = document.querySelector(".gallery3d .ph");
    if (!ph) return { found: false };
    const vis = [];
    ph.querySelectorAll(":scope > span").forEach((s) => {
      if (getComputedStyle(s).display !== "none") vis.push(s.className || s.textContent.trim().slice(0, 12));
    });
    return { found: true, visibleSpans: vis };
  });
  console.log("相册遮层检查：", JSON.stringify(overlay));
  const gal = await page.$(".gallery3d");
  if (gal) await gal.screenshot({ path: path.join(OUT, "4-相册无遮层.png") });

  /* 2. Console：地理分布无条形图/3D字样，无按日统计 */
  await page.goto("http://localhost:8080/invite/admin.html?token=krist-wedding-2026", { waitUntil: "load" });
  await page.waitForTimeout(1500);
  /* 点左侧「地理与出席」导航 */
  const navs = await page.$$eval("nav a, .nav a, aside a", (as) => as.map((a) => ({ t: a.textContent.trim(), id: a.id })));
  console.log("导航项：", JSON.stringify(navs).slice(0, 400));
  const clicked = await page.evaluate(() => {
    const as = [...document.querySelectorAll("a, button")];
    const t = as.find((a) => /地理/.test(a.textContent));
    if (t) { t.click(); return t.textContent.trim(); }
    return null;
  });
  console.log("点击导航：", clicked);
  await page.waitForTimeout(3000);
  const geo = await page.evaluate(() => {
    const bar = document.querySelector(".geo-bar-wrap");
    const h3 = document.querySelector("#view-geo .card-head h3");
    const attend = document.getElementById("chAttend");
    const attendCard = attend && attend.closest(".card");
    return {
      barHidden: !bar || getComputedStyle(bar).display === "none",
      title: h3 ? h3.textContent : null,
      attendHidden: !attendCard || getComputedStyle(attendCard).display === "none",
    };
  });
  console.log("Console 检查：", JSON.stringify(geo));
  await page.screenshot({ path: path.join(OUT, "5-Console地理与出席.png") });

  console.log("页面错误：", errs.length ? errs : "（无）");
  await browser.close();
})().catch((e) => { console.error("截图失败：", e.message); process.exit(1); });
