/* 离线写队列：合并 / 回放 / 4xx 丢弃 / 网络错误保留（file:// 下直接测队列逻辑） */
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
function clearQ() { win.localStorage.removeItem(win.QUEUE_KEY); }

(async function () {
  await sleep(400);
  clearQ();

  await chk("同一记录的多次更新合并为一条", () => {
    win.enqueueOp({ op: "upd", key: "flow", recordId: "r1", data: { 状态: "进行中" }, ts: 1 });
    win.enqueueOp({ op: "upd", key: "flow", recordId: "r1", data: { 实际开始: "10:00" }, ts: 2 });
    assert(win.queueCount() === 1, "应合并为 1 条，实际 " + win.queueCount());
    const q = win.readQueue()[0];
    assert(q.data["状态"] === "进行中" && q.data["实际开始"] === "10:00", "合并字段缺失");
  });

  await chk("applyQueueToData：更新 / 新增 / 删除", () => {
    win.S.data.flow = [{ _id: "r1", 事项: "测试环节", 状态: "未开始" }];
    win.enqueueOp({ op: "add", key: "flow", id: "q1", data: { 事项: "暂存新增" }, ts: 3 });
    win.enqueueOp({ op: "del", key: "flow", recordId: "q1", ts: 4 });
    win.applyQueueToData();
    assert(win.S.data.flow.filter((x) => x._id === "r1")[0]["状态"] === "进行中", "更新未应用");
    assert(!win.S.data.flow.some((x) => x._id === "q1"), "新增后又删除应不存在");
  });

  await chk("flushQueue：按 add / upd / del 顺序回放", async () => {
    clearQ();
    const calls = [];
    win.apiFetch = function (p, o) { calls.push({ p: p, m: (o && o.method) || "GET", b: o && o.body }); return Promise.resolve({ ok: true }); };
    win.LOCAL_FALLBACK = false;
    win.enqueueOp({ op: "add", key: "flow", id: "q2", data: { 事项: "新增" }, ts: 5 });
    win.enqueueOp({ op: "upd", key: "flow", recordId: "r1", data: { 状态: "已完成" }, ts: 6 });
    win.enqueueOp({ op: "del", key: "flow", recordId: "q2", ts: 7 });
    const ok = await win.flushQueue();
    assert(ok === true, "回放未完成");
    assert(win.queueCount() === 0, "队列未清空");
    assert(calls.length === 3, "请求数不对: " + calls.length);
    assert(calls[0].m === "POST" && calls[0].b.tbl === "flow", "add 请求不对");
    assert(calls[1].m === "PUT" && calls[1].b.id === "r1", "upd 请求不对");
    assert(calls[2].m === "DELETE" && calls[2].p.indexOf("id=q2") >= 0, "del 请求不对");
  });

  await chk("updRow 弱网失败：本地保留 + 自动入队 + 徽标提示", async () => {
    clearQ();
    win.LOCAL_FALLBACK = false;
    win.apiFetch = function () { return Promise.reject(new Error("network down")); };
    win.S.data.flow = [{ _id: "rq", 事项: "弱网环节", 状态: "未开始" }];
    await win.updRow("flow", "rq", { 状态: "进行中" });
    assert(win.S.data.flow[0]["状态"] === "进行中", "本地改动被回滚");
    assert(win.queueCount() === 1, "未入队，实际 " + win.queueCount());
    const badge = doc.getElementById("syncBadge");
    assert(badge && badge.textContent.indexOf("待同步") >= 0, "徽标未提示待同步");
    win.apiFetch = function () { return Promise.resolve({ ok: true }); };
    await win.flushQueue();
    assert(win.queueCount() === 0, "恢复后未清空队列");
  });

  await chk("4xx 校验错误：丢弃并继续", async () => {
    clearQ();
    win.apiFetch = function () { return Promise.reject(Object.assign(new Error("bad request"), { status: 400 })); };
    win.enqueueOp({ op: "upd", key: "flow", recordId: "r1", data: { 状态: "进行中" }, ts: 8 });
    await win.flushQueue();
    assert(win.queueCount() === 0, "4xx 应丢弃，实际剩余 " + win.queueCount());
  });

  await chk("401 会话过期：保留队列等待重新登录", async () => {
    clearQ();
    win.apiFetch = function () { return Promise.reject(Object.assign(new Error("unauthorized"), { status: 401 })); };
    win.enqueueOp({ op: "upd", key: "flow", recordId: "r1", data: { 状态: "进行中" }, ts: 10 });
    await win.flushQueue();
    assert(win.queueCount() === 1, "401 应保留，实际 " + win.queueCount());
    clearQ();
  });

  await chk("网络错误：保留队列等待重试", async () => {
    clearQ();
    win.apiFetch = function () { return Promise.reject(new Error("network down")); };
    win.enqueueOp({ op: "upd", key: "flow", recordId: "r1", data: { 状态: "进行中" }, ts: 9 });
    await win.flushQueue();
    assert(win.queueCount() === 1, "网络错误应保留，实际 " + win.queueCount());
    clearQ();
    win.LOCAL_FALLBACK = true;
  });

  await chk("Web Locks 可用时使用跨标签页互斥", async () => {
    clearQ();
    win.LOCAL_FALLBACK = false;
    let names = [];
    Object.defineProperty(win.navigator, "locks", { value: { request: function (n, o, cb) { names.push(n); return cb(); } }, configurable: true });
    win.apiFetch = function () { return Promise.resolve({ ok: true }); };
    await win.enqueueOp({ op: "upd", key: "flow", recordId: "r1", data: { 状态: "进行中" }, ts: 11 });
    const ok = await win.flushQueue();
    assert(ok === true && names.indexOf("wb_wedding_queue_flush") >= 0, "未走 Web Locks: " + names.join(","));
    assert(win.queueCount() === 0, "队列未清空");
  });

  await chk("回退租约：其他标签持锁时跳过", async () => {
    clearQ();
    win.LOCAL_FALLBACK = false;
    Object.defineProperty(win.navigator, "locks", { value: undefined, configurable: true });
    win.localStorage.setItem(win.Q_LOCK_KEY, JSON.stringify({ owner: "other-tab", exp: Date.now() + 10000 }));
    win.enqueueOp({ op: "upd", key: "flow", recordId: "r1", data: { 状态: "进行中" }, ts: 12 });
    const r1 = await win.flushQueue();
    assert(r1 === false && win.queueCount() === 1, "持锁时不应重放");
    win.localStorage.removeItem(win.Q_LOCK_KEY);
    const r2 = await win.flushQueue();
    assert(r2 === true && win.queueCount() === 0, "释放锁后应重放");
  });

  await chk("入队锁：Web Locks 串行写入", async () => {
    clearQ();
    let called = 0;
    Object.defineProperty(win.navigator, "locks", { value: { request: function (n, o, cb) { called++; return cb(); } }, configurable: true });
    await win.enqueueOp({ op: "upd", key: "flow", recordId: "r1", data: { 状态: "已完成" }, ts: 13 });
    assert(called === 1 && win.queueCount() === 1, "入队未走锁或未写入");
    clearQ();
  });

  win.LOCAL_FALLBACK = true;
  await chk("全程无未捕获 JS 错误", () => {
    assert(errors.length === 0, errors.join(" | "));
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
