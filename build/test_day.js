/* 婚礼当日指挥台：进入 / 开始 / 完成 / 延后 / 投屏 / 退出（file:// 离线模式） */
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
    win.print = () => {};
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
  win.location.hash = "#/flow";
  win.dispatchEvent(new win.Event("hashchange"));
  await sleep(300);

  await chk("流程页有「进入当日模式」入口", () => {
    assert(doc.getElementById("_dayEnter"), "缺少入口");
    assert(win.S.data.flow.length > 0, "流程种子为空");
  });

  doc.getElementById("_dayEnter").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  await sleep(400);

  await chk("当日模式：时钟 / 当前项 / 后续列表", () => {
    assert(doc.querySelector(".day"), "缺少当日容器");
    assert(/^\d{2}:\d{2}$/.test(doc.getElementById("dayClock").textContent), "时钟格式不对");
    assert(doc.querySelector(".day-title"), "缺少当前项标题");
    assert(doc.querySelectorAll(".day-row").length > 0, "后续列表为空");
    assert(win.S.ui.flowLive === true, "状态未切换");
  });

  await chk("开始当前项：状态=进行中 + 实际开始", async () => {
    const btn = doc.querySelector('[data-dact="start"]');
    assert(btn, "缺少开始按钮");
    btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(400);
    const f = win.S.data.flow.filter((x) => x["状态"] === "进行中")[0];
    assert(f, "没有进行中的环节");
    assert(/^\d{2}:\d{2}$/.test(f["实际开始"]), "实际开始格式不对: " + f["实际开始"]);
  });

  await chk("完成：状态=已完成 + 实际结束 + 自动跟进下一项", async () => {
    const before = doc.querySelector(".day-title").textContent;
    const btn = doc.querySelector('[data-dact="done"]');
    assert(btn, "缺少完成按钮");
    btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(400);
    const f = win.S.data.flow.filter((x) => x["状态"] === "已完成")[0];
    assert(f, "没有已完成的环节");
    assert(/^\d{2}:\d{2}$/.test(f["实际结束"]), "实际结束格式不对");
    assert(doc.querySelector(".day-title").textContent !== before, "完成后未跟进下一项");
  });

  await chk("延后 +10：记录延误分钟并显示徽标", async () => {
    const btn = doc.querySelector('[data-dact="late"]');
    assert(btn, "缺少延后按钮");
    btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(400);
    const f = win.S.data.flow.filter((x) => Number(x["延误分钟"]) > 0)[0];
    assert(f && Number(f["延误分钟"]) === 10, "延误分钟应为 10");
    assert(doc.querySelector(".day-delay"), "缺少延误徽标");
  });

  await chk("投屏模式：隐藏侧栏与列表", async () => {
    doc.getElementById("_dayBig").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(300);
    assert(doc.querySelector(".day").className.indexOf("big") >= 0, "未进入投屏");
    assert(win.getComputedStyle(doc.querySelector(".day-side")).display === "none", "侧栏未隐藏");
  });

  await chk("退出当日模式：回到流程列表", async () => {
    doc.getElementById("_dayExit").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(300);
    assert(!win.S.ui.flowLive, "状态未复位");
    assert(doc.getElementById("_dayEnter"), "未回到流程列表");
  });

  await chk("全程无未捕获 JS 错误", () => {
    assert(errors.length === 0, errors.join(" | "));
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
