/* 分享卡片：按钮/弹窗/自定义内容/二维码开关 冒烟测试（file:// 离线模式） */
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
    /* jsdom 无 canvas：给一个记录型 2d stub */
    const mkCtx = (cv) => ({
      canvas: cv, _ops: [],
      fillRect() {}, fillText() {}, drawImage() {},
      measureText(s) { return { width: String(s).length * 24 }; },
      createLinearGradient() { return { addColorStop() {} }; },
    });
    win.HTMLCanvasElement.prototype.getContext = function () { return mkCtx(this); };
    win.HTMLCanvasElement.prototype.toBlob = function (cb) { cb(null); };
  },
});

const win = dom.window, doc = win.document;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
async function chk(name, fn) {
  try { await fn(); console.log("OK   " + name); pass++; }
  catch (e) { console.log("FAIL " + name + " -> " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }

(async function () {
  await sleep(400);

  await chk("登录进入主应用", () => {
    doc.querySelector("#lockPwd").value = "8888";
    doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    assert(doc.querySelector("#app").classList.contains("on"), "主应用未显示");
  });
  await sleep(700);

  win.location.hash = "#/invadmin/setting";
  win.dispatchEvent(new win.Event("hashchange"));
  await sleep(300);

  await chk("分享与访问组内有「生成分享卡片」按钮", () => {
    assert(doc.querySelector("#invShare"), "分享分组缺失");
    const b = doc.querySelector("#_shareCard");
    assert(b, "生成分享卡片按钮缺失");
    assert(/生成分享卡片/.test(b.textContent), "按钮文案不对: " + b.textContent.trim());
  });

  await chk("点击打开分享卡片弹窗（画布 + 自定义字段 + 二维码开关）", () => {
    doc.querySelector("#_shareCard").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    assert(doc.querySelector("#mask").classList.contains("on"), "弹层未打开");
    assert(doc.querySelector("#sc_canvas"), "卡片画布缺失");
    ["sc_img", "sc_title", "sc_sub", "sc_date", "sc_venue", "sc_foot", "sc_qr"].forEach((id) => {
      assert(doc.getElementById(id), "字段缺失: " + id);
    });
    assert(doc.querySelector("#_scDown") && doc.querySelector("#_scSave"), "下载/保存按钮缺失");
  });

  await chk("未配置新人时标题为空（不回落示例值），画布按 1080x1920 渲染", () => {
    const cv = doc.querySelector("#sc_canvas");
    assert(cv.width === 1080 && cv.height === 1920, "画布尺寸不对: " + cv.width + "x" + cv.height);
    /* 未配置新人姓名时不再回落示例值（Krist & Moana），标题应为空，由用户填写 */
    assert(doc.querySelector("#sc_title").value === "", "未配置新人时不应出现示例标题: " + doc.querySelector("#sc_title").value);
  });

  await chk("改标题即时重绘", async () => {
    const cv = doc.querySelector("#sc_canvas");
    cv.width = 1;
    const t = doc.querySelector("#sc_title");
    t.value = "Krist & Moana · 2026";
    t.dispatchEvent(new win.Event("input", { bubbles: true }));
    await sleep(50);
    assert(cv.width === 1080, "输入后未重绘");
  });

  await chk("二维码默认开启且编码请柬地址", () => {
    assert(doc.querySelector("#sc_qr").checked, "二维码默认应开启");
    const label = doc.querySelector("#sc_qr").closest("label").textContent;
    assert(label.indexOf("invite/index.html") >= 0, "二维码地址不含请柬路径: " + label.trim());
  });

  await chk("勾掉二维码后仍正常渲染", () => {
    const cv = doc.querySelector("#sc_canvas");
    const q = doc.querySelector("#sc_qr");
    q.checked = false;
    q.dispatchEvent(new win.Event("change", { bubbles: true }));
    assert(cv.width === 1080, "切换二维码后未重绘");
  });

  await chk("保存卡片内容写入配置（S.data.settings）", async () => {
    doc.querySelector("#_scSave").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(300);
    const row = (win.S.data.settings || []).find((r) => r["键"] === "inviteCfg");
    assert(row, "inviteCfg 配置行缺失");
    const val = String(row["值"]);
    console.log("      [debug] 值 =", val.slice(0, 200));
    assert(val.indexOf("shareCard") >= 0, "inviteCfg 未含 shareCard");
    assert(val.indexOf("Krist & Moana · 2026") >= 0, "自定义标题未保存");
  });

  await chk("素材面板：离线模式不给上传入口（改成提示）", () => {
    win.invAssetPop("invUrl", "image", doc.body);
    const pop = doc.querySelector(".asset-pop");
    assert(pop, "素材面板未打开");
    assert(!pop.querySelector("#_apFile"), "离线模式不应出现上传按钮");
    assert(!pop.querySelector("#_apUploaded"), "离线模式不应加载已上传列表");
    assert(/离线模式不能上传/.test(pop.textContent), "缺少离线提示文案");
    assert(pop.querySelectorAll("[data-ap]").length > 0, "预置素材仍应可点选");
    pop.remove();
  });

  await sleep(200);
  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  if (errors.length) { console.log("运行时错误："); errors.forEach((e) => console.log("  x " + e)); }
  process.exit(fail || errors.length ? 1 : 0);
})();
