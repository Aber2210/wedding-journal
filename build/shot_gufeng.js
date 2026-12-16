/* 古风竖排题字实验页：截图 + 结构校验 */
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright-core");

const OUT = path.join(__dirname, "shots");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

(async function () {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--no-proxy-server"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e.message)));
  page.on("console", (m) => { if (m.type() === "error") errs.push("console: " + m.text()); });

  await page.goto("http://127.0.0.1:8099/lab/gufeng-vtext/index.html", { waitUntil: "load" });
  await page.waitForTimeout(1500);

  const info = await page.evaluate(() => {
    const vt = document.querySelector(".ph .vtext");
    const main = document.querySelector(".ph .vtext .vmain");
    const sub = document.querySelector(".ph .vtext .vcol-sub");
    const seal = document.querySelector(".ph .vtext .seal");
    const cs = (el) => (el ? getComputedStyle(el) : null);
    return {
      fontState: document.getElementById("fontState").textContent,
      slides: document.querySelectorAll(".swiper-slide").length,
      vtextCount: document.querySelectorAll(".ph .vtext").length,
      mainText: main && main.textContent,
      mainWM: main && cs(main).writingMode,
      mainCol: main && cs(main).gridColumnStart + "/" + cs(main).gridRowStart,
      subText: sub && sub.textContent,
      subCol: sub && cs(sub).gridColumnStart + "/" + cs(sub).gridRowStart,
      subMarginTop: sub && cs(sub).marginTop,
      ruleBorder: sub && cs(sub).borderRightWidth + " " + cs(sub).borderRightColor,
      sealText: seal && seal.textContent,
      sealGridCol: seal && cs(seal).gridColumnStart + "/" + cs(seal).gridRowStart,
      sealBg: seal && cs(seal).backgroundImage.slice(0, 40),
      fontFamily: vt && cs(vt).fontFamily.slice(0, 30),
      fontLoaded: document.fonts.check('16px "GufengZhuan"'),
    };
  });
  console.log("题字结构：", JSON.stringify(info, null, 1));
  await page.screenshot({ path: path.join(OUT, "gf-1-相册.png") });
  await page.locator(".ph").first().screenshot({ path: path.join(OUT, "gf-2-单图特写.png") });

  /* 3D 大图 */
  await page.click(".swiper-slide");
  await page.waitForTimeout(900);
  const v = await page.evaluate(() => {
    const vt = document.querySelector(".viewer .vtext");
    return {
      open: !document.getElementById("viewer").hidden,
      hasVtext: !!vt,
      main: vt && vt.querySelector(".vmain") && vt.querySelector(".vmain").textContent,
      seal: vt && vt.querySelector(".seal") && vt.querySelector(".seal").textContent,
    };
  });
  console.log("3D 大图：", JSON.stringify(v));
  await page.screenshot({ path: path.join(OUT, "gf-3-3D大图.png") });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  /* 编辑：改文案 + 印章 + 阴文 + 界格线 */
  await page.fill("#f_main", "醉里挑灯看剑");
  await page.fill("#f_seal", "囍");
  await page.selectOption("#f_rule", "1");
  await page.selectOption("#f_sealStyle", "yin");
  await page.waitForTimeout(600);
  const edited = await page.evaluate(() => {
    const vt = document.querySelector(".ph .vtext");
    return {
      main: vt.querySelector(".vmain").textContent,
      seal: vt.querySelector(".seal").textContent,
      sealCls: vt.querySelector(".seal").className,
      rule: getComputedStyle(vt.querySelector(".vcol-sub")).borderRightWidth,
    };
  });
  console.log("编辑后：", JSON.stringify(edited));
  await page.locator(".ph").first().screenshot({ path: path.join(OUT, "gf-4-编辑后.png") });
  await page.screenshot({ path: path.join(OUT, "gf-5-面板.png") });

  console.log("页面错误：", errs.length ? errs : "（无）");
  await browser.close();
})().catch((e) => { console.error("失败：", e.message); process.exit(1); });
