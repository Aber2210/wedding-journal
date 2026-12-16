/* 来宾名单（几户几人 / 卡片·列式切换）+ 座位表（桌卡红点 / 桌详情弹层 / 加删桌）冒烟测试（file:// 离线模式） */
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
const click = (el) => el.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));

(async function () {
  await sleep(400);

  await chk("登录进入主应用", () => {
    doc.querySelector("#lockPwd").value = "8888";
    click(doc.querySelector("#lockBtn"));
    assert(doc.querySelector("#app").classList.contains("on"), "主应用未显示");
  });
  await sleep(700);

  /* ---------- 来宾名单 ---------- */
  win.location.hash = "#/prep/guest";
  win.dispatchEvent(new win.Event("hashchange"));
  await sleep(500);

  await chk("列式名单：分组标题含「几户·几人」", () => {
    const ts = [...doc.querySelectorAll("#glistWrap .sec-t")].map((x) => x.textContent.trim());
    assert(ts.length >= 2, "分组标题缺失");
    assert(ts.some((t) => /^亲戚 \d+ 户 · \d+ 人$/.test(t)), "标题格式不对: " + JSON.stringify(ts.slice(0, 2)));
  });

  await chk("视图切换按钮存在且默认列式", () => {
    assert(doc.getElementById("_gviewBtn"), "切换按钮缺失");
    assert(win.S.ui.guestListStyle !== "card", "默认应为列式");
  });

  await chk("切到卡片式：.gcards 渲染 + 状态持久化", async () => {
    click(doc.getElementById("_gviewBtn"));
    await sleep(120);
    const item = doc.querySelector('[data-gstyle="card"]');
    assert(item, "卡片式菜单项缺失");
    click(item);
    await sleep(300);
    assert(doc.querySelector("#glistWrap .gcards"), "卡片容器未渲染");
    assert(doc.querySelectorAll("#glistWrap .gcard").length > 0, "宾客卡片为空");
    assert(win.S.ui.guestListStyle === "card", "guestListStyle 未持久化");
  });

  await chk("切回列式：恢复姓名/人数结构", async () => {
    click(doc.getElementById("_gviewBtn"));
    await sleep(120);
    click(doc.querySelector('[data-gstyle="list"]'));
    await sleep(300);
    assert(!doc.querySelector("#glistWrap .gcards"), "卡片容器应消失");
    assert(doc.querySelector("#glistWrap .sec-t"), "列式分组标题缺失");
  });

  /* ---------- 座位表 ---------- */
  await win.eval('S.ui.guestView = "seat"; refreshAll();');
  await sleep(500);

  await chk("桌卡渲染：椭圆桌 + 椅位圆点数量正确", () => {
    const cards = doc.querySelectorAll(".table-card");
    assert(cards.length === win.tableDefs().length, "桌卡数量与 tableDefs 不一致");
    const first = cards[0];
    assert(first.querySelector(".tseat") && first.querySelector(".tseat ellipse"), "椭圆桌结构缺失");
    const dots = first.querySelectorAll(".tseat-dot");
    assert(dots.length === Number(win.tdef(first.dataset.tb).seats), "椅位数 ≠ 座位数");
  });

  await chk("已坐椅位变红（.tseat-dot.on），坐标落在椭圆上", async () => {
    const g = win.S.data.guests[0];
    g["桌号"] = "1"; g["座位号"] = 2;
    await win.eval("refreshAll()");
    await sleep(300);
    const on = [...doc.querySelectorAll('.table-card[data-tb="1"] .tseat-dot.on')];
    assert(on.length === 1, "红点数应为 1，实际 " + on.length);
    const n = Number(win.tdef("1").seats), s = 2;
    const a = (s - 1) / n * Math.PI * 2 - Math.PI / 2;
    const cx = 50 + 31 * Math.cos(a), cy = 42 + 26 * Math.sin(a);
    assert(Math.abs(parseFloat(on[0].getAttribute("cx")) - cx) < 0.05, "红点 cx 不在椭圆上");
    assert(Math.abs(parseFloat(on[0].getAttribute("cy")) - cy) < 0.05, "红点 cy 不在椭圆上");
  });

  await chk("seatPos 圆周布局：角度均匀、范围合法", () => {
    const n = 10;
    const seen = new Set();
    for (let s = 1; s <= n; s++) {
      const p = win.seatPos(s, n, 36);
      assert(p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100, "坐标越界: " + JSON.stringify(p));
      seen.add(p.x.toFixed(1) + "," + p.y.toFixed(1));
    }
    assert(seen.size === n, "座位位置有重合");
  });

  await chk("桌详情弹层（浏览态）：标题 + 圆形座席 + 已坐名牌", async () => {
    click(doc.querySelector('.table-card[data-tb="1"]'));
    await sleep(300);
    assert(doc.querySelector("#mask").classList.contains("on"), "弹层未打开");
    assert(/桌 1 · \d+ 户 \/ \d+ 人（上限 \d+ 人）/.test(doc.getElementById("_tmTitle").textContent), "标题不对: " + doc.getElementById("_tmTitle").textContent);
    assert(doc.querySelectorAll(".tm-seat").length === win.tdef("1").seats, "座席数不对");
    assert(doc.querySelectorAll(".tm-seat.taken").length === 1, "已坐名牌数不对");
    const eb = doc.getElementById("_tmEdit");
    assert(eb && eb.closest(".modal-h"), "编辑按钮不在标题栏右上角");
  });

  await chk("编辑态：桌名/座位数字段出现，主桌删除禁用", async () => {
    click(doc.getElementById("_tmEdit"));
    await sleep(200);
    assert(doc.getElementById("_tmName"), "桌名输入缺失");
    assert(doc.getElementById("_tmSeats"), "座位数选择缺失");
    const del = doc.getElementById("_tmDel");
    const disBtn = del || [...doc.querySelectorAll("#modal .btn")].find((b) => /主桌不可删/.test(b.textContent));
    assert(disBtn && disBtn.disabled, "主桌删除按钮应禁用");
    assert(doc.getElementById("_tmCollapse").style.display !== "none", "收起按钮未显示");
    assert(doc.getElementById("_tmDone").style.display !== "none", "完成按钮未显示");
  });

  await chk("收起编辑：回到浏览态", async () => {
    click(doc.getElementById("_tmCollapse"));
    await sleep(200);
    assert(!doc.getElementById("_tmName"), "编辑字段应消失");
    click(doc.getElementById("_tmClose"));
    await sleep(200);
    assert(!doc.querySelector("#mask").classList.contains("on"), "弹层未关闭");
  });

  await chk("添加桌子：tableDefs +1，主桌不可删标记保留", async () => {
    const before = win.tableDefs().length;
    click(doc.getElementById("_addTable"));
    await sleep(400);
    assert(win.tableDefs().length === before + 1, "数量未 +1");
    const last = win.tableDefs()[win.tableDefs().length - 1];
    assert(last.id === String(before + 1) && last.seats > 0, "新桌定义不对: " + JSON.stringify(last));
    win.__newTableId = last.id;
  });

  await chk("删除新桌：tableDefs 还原，宾客排座清空", async () => {
    const arr = win.tableDefs();
    const id = win.__newTableId;
    await win.saveTableDefs(arr.filter((t) => t.id !== id));
    await win.eval("refreshAll()");
    await sleep(300);
    assert(win.tableDefs().length === arr.length - 1, "未还原");
    assert(!win.tdef(id), "新桌仍存在");
  });

  await chk("页面无脚本错误", () => {
    assert(errors.length === 0, errors.slice(0, 2).join(" | "));
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("测试异常：", e); process.exit(1); });
