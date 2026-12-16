/* 宾客沟通：消息模板 / 个性化链接 / 标记已邀请 / 筛选 / 编辑沟通信息（file:// 离线） */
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
  doc.querySelector("#lockPwd").value = "8888";
  doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  await sleep(500);
  win.location.hash = "#/prep/guest";
  win.dispatchEvent(new win.Event("hashchange"));
  await sleep(300);
  win.S.ui.guestView = "comm";
  win.refreshAll();
  await sleep(300);

  await chk("沟通标签与列表", () => {
    assert(doc.querySelector('[data-gv="comm"]'), "缺少沟通标签");
    assert(doc.querySelector(".comm-tbl"), "缺少沟通表格");
    assert(doc.querySelectorAll(".comm-tbl tbody tr[data-cid]").length === win.S.data.guests.length, "行数不对");
    assert(doc.querySelectorAll(".kpi").length === 4, "KPI 数量不对");
  });

  await chk("消息模板：姓名 / 日期 / 地点 / 专属链接", () => {
    const g = win.S.data.guests[0];
    const msg = win.commMessage(g, "invite");
    assert(msg.indexOf(g["姓名"]) >= 0, "缺少姓名");
    assert(msg.indexOf("?to=" + encodeURIComponent(g["姓名"])) >= 0, "缺少专属链接");
    assert(msg.indexOf("婚礼") >= 0, "缺少日期/地点");
    assert(msg.indexOf("{name}") < 0 && msg.indexOf("{link}") < 0, "变量未替换");
  });

  await chk("标记已邀请：写入状态与最后联系", async () => {
    const g = win.S.data.guests.filter((x) => !x["邀请状态"])[0] || win.S.data.guests[0];
    const btn = doc.querySelector('[data-csent="' + g._id + '"]');
    assert(btn, "缺少标记按钮");
    btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(300);
    assert(g["邀请状态"] === "已发", "状态未更新");
    assert(/^\d{4}-\d{2}-\d{2}$/.test(g["最后联系"]), "最后联系未写入");
  });

  await chk("筛选未邀请", async () => {
    const sel = doc.getElementById("commFilter");
    sel.value = "none";
    sel.dispatchEvent(new win.Event("change", { bubbles: true }));
    await sleep(300);
    const expect = win.S.data.guests.filter((x) => (x["邀请状态"] || "未发") === "未发").length;
    assert(doc.querySelectorAll(".comm-tbl tbody tr[data-cid]").length === expect, "未邀请筛选数量不对");
  });

  await chk("编辑沟通信息：交通 / 住宿", async () => {
    const btn = doc.querySelector("[data-cedit]");
    assert(btn, "缺少编辑按钮");
    btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(200);
    assert(doc.getElementById("ce_tr") && doc.getElementById("ce_stay"), "弹窗字段缺失");
    doc.getElementById("ce_tr").value = "高铁";
    doc.getElementById("ce_stay").value = "标间 1 晚";
    doc.getElementById("ce_save").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(400);
    const g = win.S.data.guests.filter((x) => x["交通"] === "高铁")[0];
    assert(g, "交通未保存");
    assert(g["住宿"] === "标间 1 晚", "住宿未保存");
  });

  await chk("生成提醒待办：T-30/T-14/T-7 且不重复", async () => {
    win.S.cfg.wedDate = win.S.cfg.wedDate || "2027-02-15";
    const titles = ["发回执提醒（T-30）", "确认人数与忌口（T-14）", "发交通/住宿指南（T-7）"];
    doc.getElementById("commTasks").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(500);
    const got = win.S.data.tasks.filter((x) => titles.indexOf(x["标题"]) >= 0);
    assert(got.length === 3, "应生成 3 个待办，实际 " + got.length);
    assert(got.every((x) => x["看板"] === "婚礼筹备" && /^\d{4}-\d{2}-\d{2}$/.test(x["截止日期"])), "待办字段不完整");
    doc.getElementById("commTasks").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(400);
    const again = win.S.data.tasks.filter((x) => titles.indexOf(x["标题"]) >= 0);
    assert(again.length === 3, "重复点击后不应新增，实际 " + again.length);
  });

  await chk("全程无未捕获 JS 错误", () => {
    assert(errors.length === 0, errors.join(" | "));
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
