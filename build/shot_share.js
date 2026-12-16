/* 用系统 Edge 真机渲染分享卡片，出图供人工核对（零下载，不拉 Chromium） */
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright-core");

const OUT = path.join(__dirname, "shots");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

(async function () {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e.message)));

  await page.goto("http://localhost:8080/#/invadmin/setting", { waitUntil: "load" });
  await page.waitForTimeout(600);

  /* 登录 */
  await page.fill("#lockPwd", "8888");
  await page.click("#lockBtn");
  await page.waitForTimeout(900);
  await page.evaluate(() => { location.hash = "#/invadmin/setting"; window.dispatchEvent(new Event("hashchange")); });
  await page.waitForSelector("#_shareCard", { timeout: 20000 });
  await page.waitForTimeout(600);

  await page.screenshot({ path: path.join(OUT, "1-请柬设置.png"), fullPage: false });

  /* 打开分享卡片 */
  await page.click("#_shareCard");
  await page.waitForTimeout(400);
  await page.fill("#sc_img", "assets/photos/wed-kiss-petals.jpg");
  await page.dispatchEvent("#sc_img", "input");
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, "2-分享卡片弹窗.png") });

  /* 单独截卡片本体 */
  const el = await page.$("#sc_canvas");
  if (el) await el.screenshot({ path: path.join(OUT, "3-卡片成图.png") });

  /* 导出一份 PNG 到磁盘，确认 toBlob 没被跨域拦 */
  const png = await page.evaluate(() => {
    const cv = document.getElementById("sc_canvas");
    try { return cv.toDataURL("image/png").length; } catch (e) { return "ERR: " + e.message; }
  });
  console.log("toDataURL 长度/结果：", png);

  console.log("页面错误：", errs.length ? errs : "（无）");
  await browser.close();
})().catch((e) => { console.error("截图失败：", e.message); process.exit(1); });
