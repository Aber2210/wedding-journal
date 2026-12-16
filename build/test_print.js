/* 打印中心：模板生成、分页结构、金额隐私、XSS 转义（file:// 离线模式） */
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
function count(hay, needle) { return hay.split(needle).length - 1; }

(async function () {
  await sleep(400);
  doc.querySelector("#lockPwd").value = "8888";
  doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  await sleep(500);
  win.location.hash = "#/print";
  win.dispatchEvent(new win.Event("hashchange"));
  await sleep(300);

  await chk("打印中心：5 个模板卡片", () => {
    assert(doc.querySelectorAll(".print-card").length === 5, "模板卡片数不对");
    assert(doc.body.textContent.indexOf("打印中心") >= 0, "缺少标题");
    assert(doc.querySelector('[data-pprint="flow"]'), "缺少流程单打印按钮");
  });

  await chk("流程单：标题、事项、负责人电话、勾选列", () => {
    const h = win.printBuildFlow({ phone: true, note: true });
    assert(h.indexOf("婚礼流程单") >= 0, "缺少标题");
    assert(h.indexOf(win.S.data.flow[0]["事项"]) >= 0, "缺少首个事项");
    assert(h.indexOf("负责人") >= 0, "缺少负责人列");
    assert(h.indexOf("☐") >= 0, "缺少勾选列");
    assert(h.indexOf("@page") >= 0 && h.indexOf("A4") >= 0, "缺少 A4 样式");
  });

  await chk("流程单：HTML 被转义，不产生可执行标签", () => {
    win.S.data.flow.push({ _id: "xss1", 事项: '<img src=x onerror="alert(1)">', 时间: "12:00", 阶段: "仪式", 排序: 999 });
    const h = win.printBuildFlow({});
    assert(h.indexOf('<img src=x') < 0, "存在未转义标签");
    assert(h.indexOf("&lt;img") >= 0, "未按 HTML 实体输出");
  });

  await chk("桌卡：每桌一张，4 张一页", () => {
    const n = win.tableDefs().length;
    const h = win.printBuildTables({ seats: true });
    assert(count(h, 'class="pcard"') === n, "桌卡数量不对");
    assert(h.indexOf("囍") >= 0, "缺少囍字");
    assert(h.indexOf("座") >= 0, "缺少座位数");
    assert(count(h, 'class="grid2 page"') === Math.ceil(n / 4), "分页数不对");
  });

  await chk("席位卡：仅已排座宾客，8 张一页", () => {
    const g = win.S.data.guests[0];
    g["桌号"] = "1"; g["座位号"] = 2;
    const h = win.printBuildSeatCards({ tableNo: true });
    assert(count(h, 'class="scard"') === 1, "席位卡数量不对");
    assert(h.indexOf(g["姓名"]) >= 0, "缺少宾客姓名");
    assert(h.indexOf("2 号座") >= 0, "缺少座位号");
  });

  await chk("礼簿：默认隐藏金额，勾选后显示合计", () => {
    win.S.data.gifts.push({ _id: "g1", 姓名: "礼簿测试", 归属: "男方", 分组: "朋友", 金额: 1000, 形式: "现金", 时间: "2026-11-17", 回礼: "未回", 感谢: "未感谢", 排序: 1 });
    const off = win.printBuildGifts({ amounts: false });
    assert(off.indexOf("金额已隐藏") >= 0, "隐藏态缺少提示");
    assert(off.indexOf("1,000") < 0, "隐藏态泄露金额");
    const on = win.printBuildGifts({ amounts: true });
    assert(on.indexOf("1,000") >= 0, "未显示金额");
    assert(on.indexOf("合计") >= 0, "未显示合计");
  });

  await chk("签到表：按分组、含签名列", () => {
    const h = win.printBuildCheckin({});
    assert(h.indexOf("签到表") >= 0, "缺少标题");
    assert(h.indexOf("签名") >= 0, "缺少签名列");
    assert(h.indexOf("桌号") >= 0, "缺少桌号列");
  });

  await chk("全程无未捕获 JS 错误", () => {
    assert(errors.length === 0, errors.join(" | "));
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
