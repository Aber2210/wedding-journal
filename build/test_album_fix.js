/* 相册题字修复验证（跑在 wrangler pages dev 8799，真实 functions 代码）
   三种配置状态：
     ① 空配置        -> 不应出现 refer 默认题字「林间初逢光照处」与「囍」印
     ② 古风竖排开    -> 6 张图全部换成小篆题字 + 印章（崇羲小篆 GufengSeal + 斑驳遮罩）
     ③ 逐图题字开    -> 每张图显示各自配置里的题字/印章 */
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
const results = [];
function rec(id, name, pass, detail) {
  results.push({ id, name, pass, detail: detail || "" });
  console.log((pass ? "OK   " : "FAIL ") + id + " " + name + (!pass && detail ? "  | " + detail : ""));
}
async function api(p, opt, token) {
  const h = Object.assign({ "content-type": "application/json" }, token ? { authorization: "Bearer " + token } : {});
  const r = await fetch(B + p, Object.assign({ headers: h }, opt));
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const GUFENG = {
  main: "梦里挑灯看剑", sub: "梦回吹角连营", seal: "龙凤双印",
  font: "zhuan", sealStyle: "zhuibai", sealWorn: 2,
  size: 19, stagger: 3, rule: 1, ls: 0.22, sealSize: 2.1, color: "#FFF9F0",
};
const PER_IMAGE = {
  gallery: [
    { src: "assets/photos/wed-couple-backlit.jpg", label: "T1", pos: "50% 30%", vtext: ["第一张景句测试", "甲辰春"], seal: "印一" },
    { src: "assets/photos/wed-kiss-petals.jpg", label: "T2", pos: "50% 25%", vtext: ["第二张景句测试", "乙巳夏"], seal: "印二" },
    { src: "assets/photos/wed-ceremony-balloons.jpg", label: "T3", pos: "50% 45%", vtext: ["第三张景句测试", "丙午秋"], seal: "印三" },
    { src: "assets/photos/wed-gold-rings.jpg", label: "T4", pos: "45% 55%", vtext: ["第四张景句测试", "丁未冬"], seal: "印四" },
    { src: "assets/photos/wed-pink-bouquet.jpg", label: "T5", pos: "35% 45%", vtext: ["第五张景句测试", "戊申"], seal: "印五" },
    { src: "assets/photos/wed-lakeside-chairs.jpg", label: "T6", pos: "50% 55%", vtext: ["第六张景句测试", "己酉春"], seal: "印六" },
  ],
};

(async function () {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
  const init = await api("/api/auth/init", { method: "POST", body: JSON.stringify({ token: E2E_BOOT, name: "测试员", pwd: "test1234" }) });
  const login = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ pwd: "test1234" }) });
  const token = login.body.token;
  if (!token) { console.log("无法登录：", init.body, login.body); process.exit(1); }

  const browser = await chromium.launch(browserLaunchOptions());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 940 } })).newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e.message)));

  async function putAndOpen(cfg, tag, waitMs) {
    const put = await api("/api/invite/config", { method: "PUT", body: JSON.stringify({ config: cfg }) }, token);
    if (put.status !== 200) console.log("保存失败", put.body);
    await page.goto(B + "/invite/", { waitUntil: "load" });
    await page.waitForTimeout(waitMs || 3500);
    await page.evaluate(() => { const g = document.querySelector(".gallery3d"); if (g) g.scrollIntoView({ block: "center" }); });
    await page.waitForTimeout(1200);
    return page.evaluate(() => {
      const slides = Array.from(document.querySelectorAll(".gallery3d .swiper-slide"));
      const seals = Array.from(document.querySelectorAll(".gallery3d .ph .vtext .seal"));
      const seal0 = seals[0];
      return {
        slides: slides.length,
        vtextCount: document.querySelectorAll(".gallery3d .ph .vtext").length,
        vmain: Array.from(document.querySelectorAll(".gallery3d .ph .vtext .vmain")).map((x) => x.textContent),
        vsub: Array.from(document.querySelectorAll(".gallery3d .ph .vcol-sub")).map((x) => x.textContent),
        seal: seals.map((x) => x.textContent),
        sealFont: seal0 ? getComputedStyle(seal0).fontFamily : "",
        sealMask: seal0 ? (getComputedStyle(seal0).webkitMaskImage || getComputedStyle(seal0).maskImage || "") : "",
        bodyHasOldText: document.body.textContent.indexOf("林间初逢光照处") >= 0,
        gufengStyle: !!document.getElementById("wb-inv-gufeng"),
        cleanStyle: !!document.getElementById("wb-inv-clean"),
        prelude: !!document.getElementById("wb-inv-prelude"),
      };
    });
  }

  /* ① 空配置 */
  let r = await putAndOpen({}, "空");
  console.log("  ① 空配置：", JSON.stringify({ slides: r.slides, vtext: r.vtextCount, seal: r.seal.length, 旧文字: r.bodyHasOldText, 拦截脚本: r.prelude }));
  rec("1-1", "空配置：不再显示 refer 默认题字", !r.bodyHasOldText, "仍出现「林间初逢光照处」");
  rec("1-2", "空配置：不渲染任何 vtext", r.vtextCount === 0, "vtext=" + r.vtextCount);
  rec("1-3", "空配置：不渲染囍印", r.seal.length === 0, "seal=" + r.seal.length);
  rec("1-4", "空配置：注入拦截脚本与隐藏样式", r.prelude && r.cleanStyle, "");

  /* ② 古风竖排开（小篆题字 + 印章） */
  r = await putAndOpen({ style: { albumText: "off", albumGufeng: "on" }, gufeng: GUFENG }, "古风", 4500);
  console.log("  ② 古风开：", JSON.stringify({ slides: r.slides, vmain: r.vmain[0], sub: r.vsub[0], seal: r.seal[0], 字体: r.sealFont.slice(0, 40), 遮罩: r.sealMask.slice(0, 40) }));
  rec("2-1", "古风开：6 张图全部渲染题字", r.vtextCount === 6, "vtext=" + r.vtextCount);
  rec("2-2", "古风开：主句覆盖全部图片", r.vmain.length === 6 && r.vmain.every((x) => x === "梦里挑灯看剑"), JSON.stringify(r.vmain));
  rec("2-3", "古风开：次句覆盖全部图片", r.vsub.every((x) => x === "梦回吹角连营"), JSON.stringify(r.vsub));
  rec("2-4", "古风开：印章=龙凤双印（4 字不再被截断）", r.seal.length === 6 && r.seal.every((x) => x.indexOf("龙凤双印") >= 0), JSON.stringify(r.seal.slice(0, 3)));
  rec("2-5", "古风开：印章用崇羲小篆 GufengSeal", r.sealFont.indexOf("GufengSeal") >= 0, r.sealFont);
  rec("2-6", "古风开：阴文斑驳遮罩已应用", r.sealMask.indexOf("data:image/svg+xml") >= 0, r.sealMask.slice(0, 60));
  rec("2-7", "古风开：不再出现 refer 默认题字", !r.bodyHasOldText, "");
  rec("2-8", "古风开：注入古风样式块", r.gufengStyle, "");
  await page.locator(".gallery3d .swiper-slide-active").first().screenshot({ path: path.join(OUT, "fix-古风小篆.png") }).catch(() => {});

  /* ③ 逐图题字 */
  r = await putAndOpen(Object.assign({ style: { albumText: "on", albumGufeng: "off" } }, PER_IMAGE), "逐图");
  console.log("  ③ 逐图：", JSON.stringify({ vmain: r.vmain.slice(0, 3), seal: r.seal.slice(0, 3) }));
  /* Coverflow 是循环轮播，DOM 顺序会被旋转，按「题字-印章」配对校验（不看索引） */
  const pairs = await page.evaluate(() => Array.from(document.querySelectorAll(".gallery3d .ph .vtext"))
    .map(function (v) {
      const m = v.querySelector(".vmain"), s = v.querySelector(".vcol-sub"), k = v.querySelector(".seal");
      return { main: m && m.textContent, sub: s && s.textContent, seal: k && k.textContent };
    }));
  const want = ["第一张景句测试|甲辰春|印一", "第二张景句测试|乙巳夏|印二", "第三张景句测试|丙午秋|印三",
    "第四张景句测试|丁未冬|印四", "第五张景句测试|戊申|印五", "第六张景句测试|己酉春|印六"];
  const got = pairs.map((p) => p.main + "|" + p.sub + "|" + p.seal).sort();
  rec("3-1", "逐图题字：6 张图的景句/纪年/印章全部按配置渲染",
    JSON.stringify(got) === JSON.stringify(want.slice().sort()), JSON.stringify(got));
  rec("3-2", "逐图题字：不出现 refer 默认题字", !r.bodyHasOldText, "");
  rec("3-3", "逐图题字：不使用古风全局文案（未串到古风分支）",
    !pairs.some((p) => p.main === "梦里挑灯看剑"), JSON.stringify(pairs.map((p) => p.main)));
  rec("3-4", "逐图题字：不注入古风样式", !r.gufengStyle, "");
  await page.locator(".gallery3d .swiper-slide-active").first().screenshot({ path: path.join(OUT, "fix-逐图题字.png") }).catch(() => {});

  console.log("页面错误：", errs.length ? errs : "（无）");
  await browser.close();
  const fail = results.filter((x) => !x.pass).length;
  console.log("\n===== 相册题字修复验证：" + (results.length - fail) + " 通过 / " + fail + " 失败 =====");
  if (fail) results.filter((x) => !x.pass).forEach((x) => console.log("  失败 " + x.id + " " + x.name + "  " + x.detail));
  process.exit(fail || errs.length ? 1 : 0);
})().catch((e) => { console.error("脚本失败：", e); process.exit(1); });
