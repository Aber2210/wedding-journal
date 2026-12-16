/* 放大检查 _tmSeats select 箭头位置 + 桌详情弹层完整度 */
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright-core");

const OUT = path.join(__dirname, "shots");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

(async function () {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--no-proxy-server"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 940 } });
  await page.goto("http://localhost:8080/", { waitUntil: "load" });
  await page.waitForTimeout(800);
  await page.fill("#lockPwd", "8888");
  await page.click("#lockBtn");
  await page.waitForTimeout(900);
  await page.evaluate(() => { location.hash = "#/prep/guest"; window.dispatchEvent(new Event("hashchange")); });
  await page.waitForTimeout(500);
  await page.evaluate(() => { S.ui.guestView = "seat"; refreshAll(); });
  await page.waitForTimeout(400);
  await page.click('.table-card[data-tb="1"]');
  await page.waitForTimeout(400);
  await page.click("#_tmEdit");
  await page.waitForTimeout(400);
  const sel = page.locator("#_tmSeats");
  await sel.screenshot({ path: path.join(OUT, "sel-zoom.png") });
  const box = await sel.boundingBox();
  console.log("select box:", JSON.stringify(box));
  const info = await page.evaluate(() => {
    const s = document.getElementById("_tmSeats");
    const cs = getComputedStyle(s);
    return { appearance: cs.appearance, bgPos: cs.backgroundPosition, bgSize: cs.backgroundSize, bgImage: cs.backgroundImage.slice(0, 60) };
  });
  console.log("computed:", JSON.stringify(info));
  await page.screenshot({ path: path.join(OUT, "edit-modal-full.png") });
  /* 浏览态弹层完整度：包裹层是否超出可视区 */
  await page.click("#_tmCollapse");
  await page.waitForTimeout(300);
  const fit = await page.evaluate(() => {
    const w = document.querySelector("#modal .tm-wrap");
    const m = document.getElementById("modal");
    const b = document.querySelector("#modal .modal-b");
    return {
      wrapH: w.offsetHeight, wrapW: w.offsetWidth,
      bodyH: b.clientHeight, scrollH: b.scrollHeight,
      overflowY: b.scrollHeight > b.clientHeight,
      modalH: m.offsetHeight, winH: innerHeight,
    };
  });
  console.log("fit:", JSON.stringify(fit));
  await page.screenshot({ path: path.join(OUT, "browse-modal-full.png") });
  /* 选宾客弹窗宽度 */
  await page.click('.tm-seat[data-tmseat="3"]');
  await page.waitForTimeout(400);
  const pk = await page.evaluate(() => {
    const m = document.getElementById("modal");
    return { w: m.offsetWidth, cls: m.className };
  });
  console.log("pickGuest:", JSON.stringify(pk));
  await page.screenshot({ path: path.join(OUT, "pick-guest.png") });
  await browser.close();
})().catch((e) => { console.error("失败：", e.message); process.exit(1); });
