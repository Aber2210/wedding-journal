/* 古风实验页（字体切换 + 阴文斑驳印章）：截图 + 校验 */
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

  await page.goto("http://127.0.0.1:8098/gufeng-vtext/index.html", { waitUntil: "load" });
  await page.waitForTimeout(1800);

  const info = await page.evaluate(() => {
    const vt = document.querySelector(".ph .vtext");
    const seal = document.querySelector(".ph .vtext .seal");
    const cs = (el) => (el ? getComputedStyle(el) : null);
    return {
      fontState: document.getElementById("fontState").textContent,
      sealCls: seal && seal.className,
      sealColor: seal && cs(seal).color,
      sealMask: seal && cs(seal).webkitMaskImage.slice(0, 60),
      sealW: seal && cs(seal).width, sealH: seal && cs(seal).height,
      fontFamily: vt && cs(vt).fontFamily.slice(0, 24),
    };
  });
  console.log("默认（篆书·阴文斑驳）：", JSON.stringify(info, null, 1));
  await page.locator(".ph").first().screenshot({ path: path.join(OUT, "gf2-1-篆书阴文斑驳.png") });

  /* 切换到行楷 */
  await page.selectOption("#f_font", "xingkai");
  await page.waitForTimeout(1200);
  const xk = await page.evaluate(() => {
    const vt = document.querySelector(".ph .vtext");
    return { fam: getComputedStyle(vt).fontFamily.slice(0, 24),
      loaded: document.fonts.check('16px "GufengXingkai"') };
  });
  console.log("行楷：", JSON.stringify(xk));
  await page.locator(".ph").first().screenshot({ path: path.join(OUT, "gf2-2-行楷.png") });

  /* 切换到韶华体 */
  await page.selectOption("#f_font", "shaohua");
  await page.waitForTimeout(1200);
  const sh = await page.evaluate(() => ({ loaded: document.fonts.check('16px "GufengShaohua"') }));
  console.log("韶华体：", JSON.stringify(sh));
  await page.locator(".ph").first().screenshot({ path: path.join(OUT, "gf2-3-韶华体.png") });

  /* 阳文（白底朱字） */
  await page.selectOption("#f_font", "zhuan");
  await page.selectOption("#f_sealStyle", "baizhu");
  await page.waitForTimeout(800);
  await page.locator(".ph").first().screenshot({ path: path.join(OUT, "gf2-4-阳文白底朱字.png") });

  /* 斑驳度浓 */
  await page.selectOption("#f_sealStyle", "zhuibai");
  await page.selectOption("#f_sealWorn", "3");
  await page.waitForTimeout(800);
  const worn = await page.evaluate(() => {
    const seal = document.querySelector(".ph .vtext .seal");
    return { mask: getComputedStyle(seal).webkitMaskImage.slice(0, 40) };
  });
  console.log("斑驳浓：", JSON.stringify(worn));
  await page.locator(".ph").first().screenshot({ path: path.join(OUT, "gf2-5-斑驳浓.png") });

  /* 3D 大图仍正常 */
  await page.click(".swiper-slide");
  await page.waitForTimeout(900);
  const v = await page.evaluate(() => {
    const vt = document.querySelector(".viewer .vtext");
    return { open: !document.getElementById("viewer").hidden,
      seal: vt && vt.querySelector(".seal") && vt.querySelector(".seal").textContent,
      sealCls: vt && vt.querySelector(".seal") && vt.querySelector(".seal").className };
  });
  console.log("3D 大图：", JSON.stringify(v));
  await page.screenshot({ path: path.join(OUT, "gf2-6-3D大图.png") });

  console.log("页面错误：", errs.length ? errs : "（无）");
  await browser.close();
  if (errs.length) process.exit(1);
})().catch((e) => { console.error("失败：", e.message); process.exit(1); });
