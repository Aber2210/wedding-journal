/* 复现「静态预览/本地 http 打开」场景：
   协议是 http 但 /api 不存在 —— 必须回落离线，否则登录 404、请柬 404。
   这正是用户反馈「默认管理员密码进不去 / 请柬页打不开」的根因。 */
const fs = require("fs");
const path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");

const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf-8");
const errors = [];
const vc = new VirtualConsole();
vc.on("jsdomError", (e) => {
  // 页面内 location.href 跳转在 jsdom 里是未实现的导航，忽略
  if (/Not implemented: navigation/.test(e.message)) return;
  errors.push("jsdomError: " + (e.stack || e.message));
});
vc.on("error", (...a) => errors.push("console.error: " + a.join(" ")));

const dom = new JSDOM(html, {
  runScripts: "dangerously",
  pretendToBeVisual: true,
  url: "http://localhost:8080/index.html", // 关键：http 协议，但后端不存在
  virtualConsole: vc,
  beforeParse(win) {
    require("./_authstub")(win);
    // 模拟「/api 不存在」：任何 fetch 都返回 404（jsdom 没有 Response，用 duck-typed 对象）
    win.fetch = function () {
      return Promise.resolve({
        ok: false,
        status: 404,
        text: () => Promise.resolve("not found"),
        json: () => Promise.resolve({}),
      });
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
  await sleep(600); // 等 probeBackend 的 2.5s 超时器之前先跑完（404 会立即返回）

  await chk("http 协议但 /api 404 -> 自动回落离线", () => {
    assert(win.LOCAL_FALLBACK === true, "未回落离线，LOCAL_FALLBACK=" + win.LOCAL_FALLBACK);
  });

  await chk("锁屏显示模式提示（含默认密码）", () => {
    const h = doc.querySelector("#lockHint");
    assert(h && h.style.display !== "none", "提示未显示");
    const t = h.textContent;
    assert(t.indexOf("离线模式") >= 0, "未提示离线模式: " + t);
    assert(t.indexOf("8888") >= 0, "未提示默认密码: " + t);
  });

  await chk("默认密码 8888 可以登录", () => {
    doc.querySelector("#lockPwd").value = "8888";
    doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    assert(doc.querySelector("#app").classList.contains("on"), "登录失败，主应用未显示");
  });

  await sleep(700);

  await chk("离线请柬地址指向 refer 文件而非 /invite/", async () => {
    win.location.hash = "#/invadmin/setting";
    win.dispatchEvent(new win.Event("hashchange"));
    await sleep(120);   // 请柬配置改为异步加载，需等一帧再断言
    const u = doc.querySelector("#invUrl");
    assert(u, "请柬地址输入框缺失");
    assert(u.value === "invite/index.html", "地址应为 invite/index.html，实际 " + u.value);
    const body = doc.body.textContent;
    assert(body.indexOf("部署到 Cloudflare 后") >= 0, "缺少离线模式说明");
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

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  if (errors.length) { console.log("运行时错误："); errors.forEach((e) => console.log("  x " + e)); }
  process.exit(fail || errors.length ? 1 : 0);
})();
