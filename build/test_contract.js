/* 合同附件：选择私密素材 / 写入支出 / 签名地址预览（模拟在线 API） */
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
      const mk = () => {
        const m = {};
        return {
          getItem: (k) => (k in m ? m[k] : null),
          setItem: (k, v) => { m[k] = String(v); },
          removeItem: (k) => { delete m[k]; },
          clear: () => { Object.keys(m).forEach((k) => delete m[k]); },
          key: (i) => Object.keys(m)[i] || null,
          get length() { return Object.keys(m).length; },
        };
      };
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
  win.S.data.expense = [{ _id: "e1", 事项: "合同测试", 类别: "其他", 预算: 1000, 已花: 0, 待付: 0 }];
  const opened = [];
  win.open = function () {
    const o = { location: { href: "" }, close() {} };
    opened.push(o);
    return o;
  };
  win.LOCAL_FALLBACK = false;
  win.apiFetch = function (p, o) {
    if (p && p.indexOf("/media") === 0) {
      return Promise.resolve({ items: [{ id: "m1", name: "婚庆合同.pdf", kind: "file", visibility: "private", url: "/api/media/file/m1?e=1&s=x" }] });
    }
    return Promise.resolve({ ok: true });
  };

  await chk("支出弹窗显示合同附件入口", async () => {
    win.editExpense("e1");
    await sleep(200);
    assert(doc.getElementById("ct_pick"), "缺少选择/上传按钮");
    assert(doc.querySelector('[data-close]'), "弹窗未打开");
    doc.querySelector('[data-close="1"]').click();
    await sleep(150);
  });

  await chk("素材选择：写入合同附件ID/名称", async () => {
    win.openContractPicker("e1");
    await sleep(350);
    const pick = doc.querySelector('[data-ctpick="m1"]');
    assert(pick, "素材列表缺少条目");
    pick.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(400);
    const e = win.S.data.expense.filter((x) => x._id === "e1")[0];
    assert(e["合同附件ID"] === "m1", "附件ID未写入");
    assert(e["合同附件名"] === "婚庆合同.pdf", "附件名未写入");
  });

  await chk("查看合同：打开签名地址", async () => {
    win.openContract("m1");
    await sleep(400);
    assert(opened.length >= 1, "未打开新窗口");
    assert(opened[0].location.href.indexOf("/api/media/file/m1") >= 0, "地址不对: " + opened[0].location.href);
  });

  await chk("离线模式：提示而不崩溃", async () => {
    win.LOCAL_FALLBACK = true;
    win.openContract("m1");
    await sleep(100);
    assert(doc.body.textContent.indexOf("离线模式") >= 0, "缺少离线提示");
    win.LOCAL_FALLBACK = false;
  });

  await chk("全程无未捕获 JS 错误", () => {
    assert(errors.length === 0, errors.join(" | "));
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
