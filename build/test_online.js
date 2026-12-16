/* 在线态：/api 可用时必须走服务端鉴权，不能被误判成离线。
   （防止 probeBackend 写错导致线上永远离线） */
const fs = require("fs");
const path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");

const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf-8");
const errors = [];
const vc = new VirtualConsole();
vc.on("jsdomError", (e) => {
  if (/Not implemented: navigation/.test(e.message)) return;
  errors.push("jsdomError: " + (e.stack || e.message));
});
vc.on("error", (...a) => errors.push("console.error: " + a.join(" ")));

const calls = [];
const dom = new JSDOM(html, {
  runScripts: "dangerously",
  pretendToBeVisual: true,
  url: "https://wedding.pages.dev/index.html",
  virtualConsole: vc,
  beforeParse(win) {
    require("./_authstub")(win);
    // mock 一个可用的后端（jsdom 没有 Response，用 duck-typed 响应对象）
    const res = (status, obj) => Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(typeof obj === "string" ? obj : JSON.stringify(obj)),
      json: () => Promise.resolve(typeof obj === "string" ? JSON.parse(obj) : obj),
    });
    win.fetch = function (url, opts) {
      const u = String(url), m = (opts && opts.method) || "GET";
      calls.push(m + " " + u);
      const json = (obj) => res(200, obj);
      // 故意返回空列表：模拟 D1 刚建好、还没 init 管理员
      if (u.indexOf("/api/auth/admins") >= 0) return json({ admins: [] });
      if (u.indexOf("/api/auth/login") >= 0) {
        const body = JSON.parse((opts && opts.body) || "{}");
        if (body.pwd === "right-pwd") return json({ token: "tok-123", user: { id: "owner", name: "主人家" } });
        if (body.pwd === "net-fail") return Promise.reject(new Error("Failed to fetch"));
        return res(401, { error: "密码错误" });
      }
      if (u.indexOf("/api/data") >= 0) return json({ rows: [] });
      if (u.indexOf("/api/invite/config") >= 0) return json({ config: {} });
      return json({});
    };
    try { win.localStorage.getItem("__t"); } catch (e) {
      const mk = () => { const m = {}; return {
        getItem: (k) => (k in m ? m[k] : null),
        setItem: (k, v) => { m[k] = String(v); },
        removeItem: (k) => { delete m[k]; },
        clear: () => Object.keys(m).forEach((k) => delete m[k]),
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
  await sleep(700);

  await chk("/api 可用 -> 判定为在线模式", () => {
    assert(win.LOCAL_FALLBACK === false, "被误判为离线");
    assert(calls.some((c) => c.indexOf("/api/auth/admins") >= 0), "未探测后端");
  });

  await chk("在线但无管理员 -> 显示 /api/auth/init 引导", () => {
    const p = doc.querySelector("#adminPick");
    assert(p && p.textContent.indexOf("服务端还没有管理员") >= 0, "未显示初始化引导");
    assert(p.textContent.indexOf("/api/auth/init") >= 0, "未给出 init 命令");
  });

  await chk("锁屏提示「已连接服务端」", () => {
    const h = doc.querySelector("#lockHint");
    assert(h && h.textContent.indexOf("已连接服务端") >= 0, "提示不对: " + (h && h.textContent));
    assert(h.textContent.indexOf("8888") < 0, "在线态不应提示默认密码");
  });

  await chk("错误密码被服务端拒绝（不进入应用）", () => {
    doc.querySelector("#lockPwd").value = "8888";
    doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    assert(!doc.querySelector("#app").classList.contains("on"), "错误密码竟然进去了");
  });

  await sleep(500);

  await chk("网络异常不计为密码错误（不增加本地锁定计数）", async () => {
    const before = Number(win.localStorage.getItem("wb_wedding_fail") || 0);
    doc.querySelector("#lockPwd").value = "net-fail";
    doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(250);
    const after = Number(win.localStorage.getItem("wb_wedding_fail") || 0);
    assert(after === before, "网络异常被计成密码错误: " + before + " -> " + after);
    assert(!doc.querySelector("#app").classList.contains("on"), "异常时不应进入应用");
    const errTxt = (doc.querySelector("#lockErr") || {}).textContent || "";
    assert(errTxt.indexOf("密码错误") < 0, "提示不应写成密码错误: " + errTxt);
  });

  await chk("正确密码经 /api/auth/login 登录并拿到 token", () => {
    doc.querySelector("#lockPwd").value = "right-pwd";
    doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  });

  await sleep(700);

  await chk("登录后进入主应用，token 存 sessionStorage", () => {
    assert(doc.querySelector("#app").classList.contains("on"), "未进入主应用");
    assert(win.sessionStorage.getItem("wb_wedding_token") === "tok-123", "token 未落 sessionStorage");
  });

  await chk("在线态请柬地址为 /invite/", async () => {
    win.location.hash = "#/invadmin/setting";
    win.dispatchEvent(new win.Event("hashchange"));
    await sleep(200);   // 配置改为异步加载
    const u = doc.querySelector("#invUrl");
    assert(u && u.value === "https://wedding.pages.dev/invite/", "地址不对: " + (u && u.value));
  });

  await chk("设置页无后台入口，数据页仅有 Console 按钮", () => {
    win.location.hash = "#/invadmin/data";
    win.dispatchEvent(new win.Event("hashchange"));
    const inv = [...doc.querySelectorAll("[data-invadmin]")];
    assert(inv.length === 1, "数据页 Console 入口应恰有 1 个: " + inv.length);
    win.location.hash = "#/invadmin/setting";
    win.dispatchEvent(new win.Event("hashchange"));
    const links = [...doc.querySelectorAll('a[href$="admin.html"]'), ...doc.querySelectorAll("[data-invadmin]")];
    assert(links.length === 0, "设置页不应有后台入口: " + links.length);
  });

  await chk("在线态素材面板提供上传入口", () => {
    win.invAssetPop("invUrl", "image", doc.body);
    const pop = doc.querySelector(".asset-pop");
    assert(pop, "素材面板未打开");
    assert(pop.querySelector("#_apFile"), "在线态应有上传按钮");
    assert(pop.querySelector("#_apUploaded"), "在线态应有已上传列表区");
    assert(pop.querySelectorAll("[data-ap]").length > 0, "预置素材仍应可点选");
    pop.remove();
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  if (errors.length) { console.log("运行时错误："); errors.forEach((e) => console.log("  x " + e)); }
  process.exit(fail || errors.length ? 1 : 0);
})();
