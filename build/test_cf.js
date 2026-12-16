/* CF 版冒烟：以 file:// 加载（离线模式），验证锁屏/登录/请柬后台/多主题不报错 */
const fs = require("fs");
const path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");

const FILE = path.join(__dirname, "..", "public", "index.html");
const html = fs.readFileSync(FILE, "utf-8");

const errors = [];
const vc = new VirtualConsole();
vc.on("jsdomError", (e) => errors.push("jsdomError: " + (e.stack || e.message)));
vc.on("error", (...a) => errors.push("console.error: " + a.join(" ")));

const dom = new JSDOM(html, {
  runScripts: "dangerously",
  pretendToBeVisual: true,
  url: "file:///C:/Users/Admin/WorkBuddy/2026-09-05-18-00-01/wedding-cf/public/index.html",
  virtualConsole: vc,
  beforeParse(win) {
    require("./_authstub")(win);
    // file:// 在 jsdom 是 opaque origin，localStorage 不可用，这里补一个内存版
    try { win.localStorage.getItem("__t"); }
    catch (e) {
      const mk = () => { const m = {}; return {
        getItem: (k) => (k in m ? m[k] : null),
        setItem: (k, v) => { m[k] = String(v); },
        removeItem: (k) => { delete m[k]; },
        clear: () => { Object.keys(m).forEach((k) => delete m[k]); },
        key: (i) => Object.keys(m)[i] || null,
        get length() { return Object.keys(m).length; },
      }; };
      Object.defineProperty(win, "localStorage", { value: mk(), configurable: true });
      Object.defineProperty(win, "sessionStorage", { value: mk(), configurable: true });
    }
    win.matchMedia = win.matchMedia || function () {
      return { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
    };
    win.scrollTo = function () {};
    win.HTMLElement.prototype.scrollIntoView = function () {};
    win.alert = () => {}; win.prompt = () => "testkey"; win.confirm = () => true;
  },
});

const win = dom.window, doc = win.document;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
async function chk(name, fn) {
  try { await fn(); console.log("OK   " + name); pass++; }
  catch (e) { console.log("FAIL " + name + " -> " + e.message); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }

(async function () {
  await sleep(400);

  await chk("启动进入锁屏（离线模式）", () => {
    assert(doc.querySelector("#gateLock").classList.contains("on"), "锁屏未显示");
    assert(win.LOCAL_FALLBACK === true, "file:// 应处于离线模式，实际 " + win.LOCAL_FALLBACK);
  });

  await chk("正确密码登录进入主应用", () => {
    doc.querySelector("#lockPwd").value = "8888";
    doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    assert(doc.querySelector("#app").classList.contains("on"), "主应用未显示");
  });

  await sleep(700);

  await chk("请柬后台：请柬设置子页（含分享与分组）", async () => {
    win.location.hash = "#/invadmin/setting";
    win.dispatchEvent(new win.Event("hashchange"));
    await sleep(120);   // 配置改为异步加载，等加载完成后再断言
    const t = doc.body.textContent;
    assert(doc.querySelector("#invShare"), "分享分组缺失");
    assert(t.indexOf("请柬设置") >= 0, "侧栏缺少请柬设置");
    assert(t.indexOf("基本信息") >= 0 && t.indexOf("首页主视觉") >= 0, "设置分组缺失");
    assert(doc.querySelector("#invUrl"), "分享链接缺失");
  });

  await chk("请柬设置：素材库可点选并回填", () => {
    const btns = doc.querySelectorAll("[data-apick]");
    assert(btns.length >= 3, "素材按钮数量不足: " + btns.length);
    const btn = doc.querySelector('[data-apick="c_photo"]');
    assert(btn, "主照片素材按钮缺失");
    btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    const pop = doc.querySelector(".asset-pop");
    assert(pop, "素材面板未弹出");
    const item = pop.querySelector("[data-ap]");
    assert(item, "素材项缺失");
    item.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    const el = doc.querySelector("#c_photo");
    assert(el && String(el.value).indexOf("assets/photos/") === 0, "素材未回填: " + (el && el.value));
    assert(!doc.querySelector(".asset-pop"), "面板未关闭");
  });

  await chk("请柬设置：相册可按媒体分组引用 + 宾客上传开关", () => {
    assert(doc.getElementById("c_galgroup"), "缺相册来源下拉");
    assert(doc.getElementById("c_guestUp"), "缺宾客上传开关");
    assert(doc.getElementById("c_guestMod"), "缺审核开关");
    assert(doc.getElementById("c_guestGroup"), "缺宾客上传分组");
    assert(String(doc.getElementById("c_galgroup").innerHTML).indexOf("手动列表") >= 0, "相册来源缺默认项");
  });

  await chk("请柬设置：字体与排版 / 外观配色", () => {
    assert(doc.querySelector("#s_font"), "字体下拉缺失");
    assert(doc.querySelectorAll("#s_font option").length >= 6, "字体选项不足");
    assert(doc.querySelector("#s_scale") && doc.querySelector("#s_titleScale"), "字号字段缺失");
    assert(doc.querySelector("#s_cream") && doc.querySelector("#s_ink"), "配色字段缺失");
    assert(doc.querySelectorAll("[data-cfor]").length === 6, "取色块数量不对: " + doc.querySelectorAll("[data-cfor]").length);
  });

  // 以 refer 源码里的 I18N 为唯一事实来源，避免手改表后与 refer 脱节
  const referSrc = fs.readFileSync(path.join(__dirname, "..", "public", "invite", "index.html"), "utf-8");
  const i18nSrc = /const I18N = (\{[\s\S]*?\n\};)/.exec(referSrc);
  const REFER_I18N = eval("(" + i18nSrc[1].replace(/;\s*$/, "") + ")");
  const REF_N = Object.keys(REFER_I18N.zh).length;

  await chk("文案面板：每个 key 都在 refer 里且确有渲染入口", () => {
    const mine = [];
    win.INV_I18N_GROUPS.forEach((g) => g.ks.forEach((p) => mine.push(p[0])));
    const extra = mine.filter((k) => !(k in REFER_I18N.zh));
    assert(extra.length === 0, "面板里有 refer 不认识的 key: " + extra.join(","));
    /* PM-03 回归：面板里不允许存在"改了不生效"的死配置。
       每个 key 必须在请柬源码里能找到对应的 T("key") 调用（故事三章是拼接生成的）。 */
    const DYN = /^story\.ch[1-3]\.(t|p|q)$/;
    const dead = mine.filter((k) => !DYN.test(k) && referSrc.indexOf('T("' + k + '"') < 0);
    assert(dead.length === 0, "面板里有未渲染的文案 key: " + dead.join(","));
    assert(mine.length === win.INV_TEXT_TOTAL, "面板条数与 INV_TEXT_TOTAL 不一致");
    assert(doc.querySelectorAll("[data-tk]").length === win.INV_TEXT_TOTAL, "渲染条数不对");
  });

  await chk("请柬设置：文案全量渲染 + 中英切换 + 搜索过滤", () => {
    assert(doc.querySelectorAll('[id^="t_zh_"]').length === win.INV_TEXT_TOTAL, "中文文案 id 数不对");
    doc.querySelector("#_invLgEn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    assert(win.S.ui.invLang === "en", "切英文失败");
    assert(doc.querySelectorAll('[id^="t_en_"]').length === win.INV_TEXT_TOTAL, "英文文案条数不对");
    doc.querySelector("#_invLgZh").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    assert(win.S.ui.invLang === "zh", "切回中文失败");
    const q = doc.querySelector("#_invTxtQ");
    q.value = "落款";
    q.dispatchEvent(new win.Event("input", { bubbles: true }));
    const shown = [...doc.querySelectorAll("[data-tk]")].filter((f) => f.style.display !== "none");
    assert(shown.length === 1, "搜索「落款」应只剩 1 条，实际 " + shown.length);
    q.value = "";
    q.dispatchEvent(new win.Event("input", { bubbles: true }));
  });

  await chk("邀请函后台入口已收编：设置页无后台入口，数据页仅有 Console 按钮", () => {
    win.location.hash = "#/invadmin/data";
    win.dispatchEvent(new win.Event("hashchange"));
    const inv = [...doc.querySelectorAll("[data-invadmin]")];
    assert(inv.length === 1, "数据页 Console 入口应恰有 1 个: " + inv.length);
    assert(/Console/.test(inv[0].textContent), "入口文案应含 Console: " + inv[0].textContent.trim());
    win.location.hash = "#/invadmin/setting";
    win.dispatchEvent(new win.Event("hashchange"));
    const links = [...doc.querySelectorAll('a[href$="admin.html"]'), ...doc.querySelectorAll("[data-invadmin]")];
    assert(links.length === 0, "设置页不应有后台入口: " + links.length);
  });

  (() => {
    doc.querySelector("#s_scale").value = "1.15";
    doc.querySelector("#s_rose").value = "#CC7788";
    doc.querySelector("#t_zh_hero_cn").value = "我们要结婚啦";
    doc.querySelector("#_invSave").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  })();

  await sleep(500);

  await chk("保存后配置含字体 / 配色 / 文案", () => {
    const c = win.S.invCfg || {};
    assert(c.style && Number(c.style.scale) === 1.15, "字号未保存: " + JSON.stringify(c.style));
    assert(c.style && c.style.colors && c.style.colors.rose === "#CC7788", "配色未保存");
    assert(c.i18nOverride && c.i18nOverride.zh && c.i18nOverride.zh["hero.cn"] === "我们要结婚啦", "文案未保存");
  });

  await chk("请柬设置：生成分享卡片旁有「打开请柬入口」", () => {
    win.location.hash = "#/invadmin/setting";
    win.dispatchEvent(new win.Event("hashchange"));
    const sc = doc.getElementById("_shareCard");
    const open = doc.getElementById("_openInvite");
    assert(sc && open, "按钮缺失");
    const row = sc.parentElement;
    assert(row === open.parentElement, "两个按钮不在同一行");
    assert(/打开请柬入口/.test(open.textContent), "文案不对: " + open.textContent.trim());
    assert(/invite/.test(open.getAttribute("href")), "链接不对: " + open.getAttribute("href"));
    assert(open.getAttribute("target") === "_blank", "应新标签打开");
  });

  await chk("请柬设置：古风竖排题字可配置且随保存写入配置", () => {
    win.location.hash = "#/invadmin/setting";
    win.dispatchEvent(new win.Event("hashchange"));
    assert(doc.getElementById("s_gufeng"), "古风开关缺失");
    ["gf_main", "gf_sub", "gf_seal", "gf_sealStyle", "gf_size", "gf_stagger"].forEach((id) => {
      assert(doc.getElementById(id), "字段缺失: " + id);
    });
    doc.getElementById("s_gufeng").value = "on";
    doc.getElementById("gf_main").value = "梦里挑灯看剑";
    doc.getElementById("gf_sub").value = "梦回吹角连营";
    doc.getElementById("gf_seal").value = "龙凤双印";
    doc.getElementById("gf_sealStyle").value = "yang";
    doc.getElementById("_invSave").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  });

  await sleep(400);

  await chk("保存后配置含古风题字数据", () => {
    const c = win.S.invCfg || {};
    assert(c.style && c.style.albumGufeng === "on", "albumGufeng 未保存: " + JSON.stringify(c.style));
    assert(c.gufeng && c.gufeng.main === "梦里挑灯看剑" && c.gufeng.sub === "梦回吹角连营", "题字未保存");
    assert(c.gufeng.seal === "龙凤双印", "印章未保存");
  });

  await chk("请柬后台：请柬数据子页（回执+祝福）", () => {
    win.location.hash = "#/invadmin/data";
    win.dispatchEvent(new win.Event("hashchange"));
    const t = doc.body.textContent;
    assert(t.indexOf("回执与祝福") >= 0, "回执与祝福未渲染");
    assert(doc.querySelector("#invBody"), "回执区缺失");
  });

  await chk("设置：云端备份卡片可用", async () => {
    win.location.hash = "#/settings";
    win.dispatchEvent(new win.Event("hashchange"));
    await sleep(150);
    assert(doc.getElementById("_backupNow"), "缺备份按钮");
    assert(doc.getElementById("_backupList"), "缺备份列表容器");
  });

  await chk("设置-外观：多主题配色可选", () => {
    win.location.hash = "#/settings";
    win.dispatchEvent(new win.Event("hashchange"));
    const picks = doc.querySelectorAll("[data-ac]");
    assert(picks.length >= 4, "主题配色数量不足: " + picks.length);
    picks[1].dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    assert(doc.documentElement.getAttribute("data-accent") === "rose", "切换主题未生效: " + doc.documentElement.getAttribute("data-accent"));
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  if (errors.length) { console.log("运行时错误："); errors.forEach((e) => console.log("  x " + e)); }
  process.exit(fail || errors.length ? 1 : 0);
})();
