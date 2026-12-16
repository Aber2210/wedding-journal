/* 人情簿：新增 / 汇总 / 掩码 / 筛选 / 搜索 / 删除（file:// 离线模式） */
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
function setVal(id, v) {
  const el = doc.getElementById(id);
  assert(el, "找不到 #" + id);
  el.value = v;
  el.dispatchEvent(new win.Event("input", { bubbles: true }));
  el.dispatchEvent(new win.Event("change", { bubbles: true }));
  return el;
}
function addGift(name, amount, side) {
  doc.getElementById("giftAdd").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  setVal("gf_name", name);
  setVal("gf_amount", amount);
  doc.getElementById("gf_side").value = side;
  doc.getElementById("gf_save").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
}

(async function () {
  await sleep(400);

  doc.querySelector("#lockPwd").value = "8888";
  doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  await sleep(500);
  win.location.hash = "#/prep/gifts";
  win.dispatchEvent(new win.Event("hashchange"));
  await sleep(400);

  await chk("人情簿入口与空状态", () => {
    assert(doc.getElementById("giftAdd"), "缺少添加入口");
    assert(doc.querySelector(".empty"), "空状态未显示");
    assert(doc.body.textContent.indexOf("人情簿") >= 0, "侧栏缺少人情簿");
    assert(doc.querySelectorAll("#giftFilter option").length === 5, "筛选项数量不对");
  });

  await chk("新增一笔：默认掩码显示", async () => {
    addGift("测试宾客", "1000", "男方");
    await sleep(400);
    assert(doc.querySelectorAll(".gift-tbl tbody tr[data-gid]").length === 1, "未渲染行");
    assert(doc.querySelector(".kpi .k-v").textContent === "¥ ••••", "默认应掩码");
    assert(doc.getElementById("giftMask").textContent.indexOf("显示金额") >= 0, "掩码按钮文案不对");
  });

  await chk("显示金额：二次确认后可见", async () => {
    doc.getElementById("giftMask").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(120);
    const ok = doc.getElementById("_ok");
    assert(ok, "确认弹窗未出现");
    ok.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(300);
    assert(doc.querySelector(".kpi .k-v").textContent === "¥ 1,000", "金额未显示");
    assert(doc.querySelector(".gift-tbl .gift-money").textContent.indexOf("1,000") >= 0, "表格金额未显示");
  });

  await chk("第二笔 + 汇总（总额 / 男方 / 女方）", async () => {
    addGift("女方宾客", "500", "女方");
    await sleep(400);
    const k = [...doc.querySelectorAll(".kpi .k-v")].map((x) => x.textContent);
    assert(doc.querySelectorAll(".gift-tbl tbody tr[data-gid]").length === 2, "行数不对");
    assert(k[0] === "¥ 1,500", "总额不对: " + k[0]);
    assert(k[1] === "¥ 1,000", "男方不对: " + k[1]);
    assert(k[1] && k[2] === "2 笔", "待回礼 KPI 不对");
  });

  await chk("筛选待回礼 + 搜索", async () => {
    const sel = doc.getElementById("giftFilter");
    sel.value = "return";
    sel.dispatchEvent(new win.Event("change", { bubbles: true }));
    await sleep(300);
    assert(doc.querySelectorAll(".gift-tbl tbody tr[data-gid]").length === 2, "筛选后行数不对");
    const q = doc.getElementById("giftQ");
    q.value = "女方宾客";
    q.dispatchEvent(new win.Event("input", { bubbles: true }));
    await sleep(200);
    const vis = [...doc.querySelectorAll(".gift-tbl tbody tr[data-gid]")].filter((x) => x.style.display !== "none");
    assert(vis.length === 1, "搜索应只剩 1 行，实际 " + vis.length);
    q.value = "";
    q.dispatchEvent(new win.Event("input", { bubbles: true }));
  });

  await chk("对账：系统现金合计 / 差额计算 / 保存快照", async () => {
    doc.getElementById("giftRecon").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(200);
    const cash = doc.getElementById("gr_cash");
    assert(cash, "对账弹窗未出现");
    assert(doc.body.textContent.indexOf("1,500") >= 0, "系统现金合计不对");
    cash.value = "1490";
    cash.dispatchEvent(new win.Event("input", { bubbles: true }));
    await sleep(100);
    assert(doc.getElementById("gr_cash_diff").textContent.indexOf("缺少") >= 0, "未提示缺少");
    doc.getElementById("gr_non").value = "0";
    doc.getElementById("gr_non").dispatchEvent(new win.Event("input", { bubbles: true }));
    doc.getElementById("gr_save").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(400);
    const saved = JSON.parse(win.getKV("giftRecon", "{}"));
    assert(saved.cashDiff === -10, "保存的现金差额应为 -10，实际 " + saved.cashDiff);
    assert(doc.body.textContent.indexOf("上次对账") >= 0, "页面未显示上次对账");
  });

  await chk("删除一笔", async () => {
    const del = doc.querySelector("[data-gdel]");
    assert(del, "缺少删除按钮");
    del.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(120);
    const ok = doc.getElementById("_ok");
    assert(ok, "删除确认未出现");
    ok.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(400);
    assert(doc.querySelectorAll(".gift-tbl tbody tr[data-gid]").length === 1, "删除后行数不对");
  });

  await chk("从出席宾客补录：带出姓名/分组/桌号", async () => {
    const g = win.S.data.guests[0];
    g["出席状态"] = "出席";
    win.refreshAll();
    await sleep(300);
    const fill = doc.getElementById("giftFill");
    assert(fill, "缺少补录入口");
    fill.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(200);
    const btn = doc.querySelector('[data-gfill="' + g._id + '"]');
    assert(btn, "补录名单缺少该宾客");
    btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(250);
    assert(doc.getElementById("gf_name").value === g["姓名"], "姓名未带出");
    doc.getElementById("gf_amount").value = "800";
    doc.getElementById("gf_save").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(400);
    const rec = win.S.data.gifts.filter((x) => x["宾客ID"] === g._id)[0];
    assert(rec && Number(rec["金额"]) === 800, "补录未写入宾客ID/金额");
    doc.getElementById("giftFill").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(200);
    assert(!doc.querySelector('[data-gfill="' + g._id + '"]'), "已登记宾客不应再出现在补录名单");
    doc.querySelector(".modal [data-close]") && doc.querySelector(".modal [data-close]").click();
  });

  await chk("全程无未捕获 JS 错误", () => {
    assert(errors.length === 0, errors.join(" | "));
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
