/* 预算实况与现金流：待付登记 / KPI / 到期筛选 / 标记已付（file:// 离线） */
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
}
function isoPlus(days) {
  const d = new Date(Date.now() + days * 86400000);
  return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
}

(async function () {
  await sleep(400);
  doc.querySelector("#lockPwd").value = "8888";
  doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  await sleep(500);
  win.location.hash = "#/prep/budget";
  win.dispatchEvent(new win.Event("hashchange"));
  await sleep(400);

  await chk("待付款 KPI 与现金流卡片存在", () => {
    assert(doc.getElementById("cashWrap"), "缺少现金流卡片");
    const k = [...doc.querySelectorAll(".kpi .k-l")].map((x) => x.textContent);
    assert(k.indexOf("待支付") >= 0, "缺少待支付 KPI");
  });

  await chk("新增待付：写入待付/付款日/支付方式", async () => {
    doc.getElementById("_addE").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(250);
    setVal("e_n", "婚庆尾款");
    setVal("e_due", "5000");
    setVal("e_pd", isoPlus(10));
    setVal("e_pm", "银行转账");
    setVal("e_cno", "HT-001");
    doc.getElementById("_save").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(500);
    const e = win.S.data.expense.filter((x) => x["事项"] === "婚庆尾款")[0];
    assert(e && Number(e["待付"]) === 5000, "待付未保存");
    assert(e["付款日"] === isoPlus(10), "付款日未保存");
    assert(e["支付方式"] === "银行转账", "支付方式未保存");
  });

  await chk("KPI 待支付与到期状态", () => {
    const vals = [...doc.querySelectorAll(".kpi .k-v")].map((x) => x.textContent);
    assert(vals[2].indexOf("5,000") >= 0, "待支付 KPI 不对: " + vals[2]);
    const row = doc.querySelector('.cash-tbl tr[data-cashpay], .cash-tbl [data-cashpay]');
    assert(row, "现金流行缺失");
    assert(doc.querySelector(".cash-tbl").textContent.indexOf("10 天后") >= 0, "到期状态不对");
  });

  await chk("逾期筛选", async () => {
    doc.getElementById("_addE").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(200);
    setVal("e_n", "逾期尾款");
    setVal("e_due", "200");
    setVal("e_pd", isoPlus(-2));
    doc.getElementById("_save").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(500);
    const sel = doc.getElementById("cashFilter");
    sel.value = "overdue";
    sel.dispatchEvent(new win.Event("change", { bubbles: true }));
    await sleep(300);
    assert(doc.querySelectorAll(".cash-tbl [data-cashpay]").length === 1, "逾期筛选数量不对");
    assert(doc.querySelector(".cash-tbl").textContent.indexOf("逾期 2 天") >= 0, "逾期状态不对");
  });

  await chk("标记已付：待付清零、并入已花、清空付款日", async () => {
    const btn = doc.querySelector('[data-cashpay]');
    assert(btn, "缺少标记已付按钮");
    btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(200);
    const ok = doc.getElementById("_ok");
    assert(ok, "确认弹窗未出现");
    ok.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(400);
    const e = win.S.data.expense.filter((x) => x["事项"] === "逾期尾款")[0];
    assert(Number(e["待付"]) === 0, "待付未清零");
    assert(Number(e["已花"]) === 200, "已花未并入: " + e["已花"]);
    assert(!e["付款日"], "付款日未清空");
  });

  await chk("分期付款节点：保存 / 现金流展开 / 逐笔标记", async () => {
    doc.getElementById("_addE").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(200);
    setVal("e_n", "分期合同");
    let rows = doc.querySelectorAll("[data-node]");
    rows[0].querySelector("[data-nn]").value = "定金";
    rows[0].querySelector("[data-na]").value = "1000";
    rows[0].querySelector("[data-nd]").value = isoPlus(5);
    doc.getElementById("e_nodeAdd").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    rows = doc.querySelectorAll("[data-node]");
    rows[1].querySelector("[data-nn]").value = "尾款";
    rows[1].querySelector("[data-na]").value = "2000";
    rows[1].querySelector("[data-nd]").value = isoPlus(15);
    doc.getElementById("_save").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(500);
    win.S.ui.cashFilter = "all"; win.refreshAll(); await sleep(250);
    const e = win.S.data.expense.filter((x) => x["事项"] === "分期合同")[0];
    assert(e, "分期支出未保存");
    const ns = win.expenseNodes(e);
    assert(ns.length === 2, "节点数不对: " + ns.length);
    assert(Number(e["待付"]) === 0, "有节点时待付应清零");
    assert(doc.querySelectorAll("[data-nodepay]").length === 2, "现金流未展开为 2 笔");
    const btn = doc.querySelector("[data-nodepay]");
    btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(200);
    doc.getElementById("_ok").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(400);
    const ns2 = win.expenseNodes(e);
    assert(ns2.filter((x) => x.p).length === 1, "节点未标记已付");
    assert(Number(e["已花"]) === 1000, "节点已付未并入已花: " + e["已花"]);
  });

  await chk("合同文本识别：提取定金/尾款金额与日期", () => {
    const ns = win.parseContractText("合同签订后支付定金 ¥10,000（2026-12-01）；尾款 20,000 元，2027-01-15 前付清。");
    assert(ns.length === 2, "节点数不对: " + ns.length);
    assert(ns[0].n === "定金" && Number(ns[0].a) === 10000 && ns[0].d === "2026-12-01", "定金解析不对");
    assert(ns[1].n === "尾款" && Number(ns[1].a) === 20000 && ns[1].d === "2027-01-15", "尾款解析不对");
  });

  await chk("全程无未捕获 JS 错误", () => {
    assert(errors.length === 0, errors.join(" | "));
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
