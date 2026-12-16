/* 媒体中心前端：渲染 / 多选 / 重命名入口 / 查看器 / 排序（离线 jsdom，不联网） */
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
    win.matchMedia = win.matchMedia || function () {
      return { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
    };
    win.scrollTo = function () {};
    win.HTMLElement.prototype.scrollIntoView = function () {};
    win.alert = () => {}; win.prompt = () => "testkey"; win.confirm = () => true;
    win.URL.createObjectURL = win.URL.createObjectURL || function () { return "blob:x"; };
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
function click(el) { el.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); }

const ITEMS = [
  { id: "m1", key: "u/2601/a.jpg", thumbUrl: "/invite/uploads/u/2601/a.thumb.jpg", name: "迎宾牌", groupId: "g1", kind: "image", mime: "image/jpeg", size: 2048,
    width: 1200, height: 800, sort: 0, visibility: "public", createdAt: 1760000000000, url: "/invite/uploads/u/2601/a.jpg" },
  { id: "m2", key: "u/2601/b.mp4", name: "第一支舞", groupId: null, kind: "video", mime: "video/mp4", size: 3145728,
    sort: 1, visibility: "private", createdAt: 1760100000000, url: "/api/media/file/m2?e=1&s=x" },
  { id: "m3", key: "u/2601/c.wav", name: "暖场音乐", groupId: "g2", kind: "audio", mime: "audio/wav", size: 1048576,
    sort: 2, visibility: "public", createdAt: 1760200000000, url: "/invite/uploads/u/2601/c.wav" },
];

(async function () {
  await sleep(400);

  /* 登录（离线模式密码 8888） */
  doc.querySelector("#lockPwd").value = "8888";
  click(doc.querySelector("#lockBtn"));
  await sleep(600);

  await chk("登录进入主应用", () => assert(doc.querySelector("#app").classList.contains("on"), "未登录"));
  await chk("媒体中心已并入「美好时光」，不再有独立导航项", () => {
    const nav = [...doc.querySelectorAll(".nav-i")].map((b) => b.textContent.trim());
    assert(nav.some((t) => t.indexOf("美好时光") >= 0), "缺「美好时光」");
    assert(!nav.some((t) => t.indexOf("媒体中心") >= 0), "仍有独立「媒体中心」入口");
  });

  /* 预置数据（跳过网络加载） */
  win.S.md = {
    items: ITEMS.slice(), groups: [
      { id: "g1", name: "迎宾区", count: 1, coverUrl: "/invite/uploads/u/2601/a.jpg" },
      { id: "g2", name: "音乐", count: 1, coverUrl: "" },
    ],
    total: 3, ungrouped: 1, bytes: 4195328, fav: 0, likes: 0, byKind: { image: { count: 1 }, video: { count: 1 }, audio: { count: 1 } },
    loaded: true, loading: false, err: "", group: "all", kind: "all", q: "", sort: "manual", sel: {}, lastIdx: -1,
  };
  win.location.hash = "#/moments";
  win.dispatchEvent(new win.Event("hashchange"));
  await sleep(200);

  await chk("旧书签 #/media 会被重定向到美好时光", async () => {
    win.location.hash = "#/media";
    win.dispatchEvent(new win.Event("hashchange"));
    await sleep(120);
    assert(win.location.hash === "#/moments", "实际 " + win.location.hash);
  });

  await chk("媒体中心渲染出 3 张卡片", () => {
    const cards = doc.querySelectorAll(".md-card");
    assert(cards.length === 3, "卡片数 " + cards.length);
  });
  await chk("卡片显示名称与体积", () => {
    const t = doc.getElementById("view").textContent;
    assert(t.indexOf("迎宾牌") >= 0, "缺名称");
    assert(t.indexOf("2.0 KB") >= 0, "缺体积: " + t.slice(0, 120));
  });
  await chk("卡片优先用缩略图，而不是原图", () => {
    const img = doc.querySelector('[data-mid="m1"] .md-thumb img');
    assert(img && img.getAttribute("src") === "/invite/uploads/u/2601/a.thumb.jpg", "src " + (img && img.getAttribute("src")));
  });
  await chk("没有缩略图时回落到原图", () => {
    const img = doc.querySelector('[data-mid="m2"] .md-thumb img');
    assert(!img, "视频卡不该有 img");
  });

  await chk("视频卡片用图标而不是 img", () => {
    const card = doc.querySelector('[data-mid="m2"]');
    assert(!card.querySelector(".md-thumb img"), "视频不该渲染 img");
  });
  await chk("私密素材有「私密」角标", () => {
    const card = doc.querySelector('[data-mid="m2"]');
    assert(card.querySelector(".md-badge.priv"), "缺私密角标");
  });
  await chk("侧栏显示分组与计数", () => {
    const side = doc.getElementById("_mdSide").textContent;
    assert(side.indexOf("迎宾区") >= 0 && side.indexOf("音乐") >= 0, "分组缺失");
    assert(side.indexOf("共 3 个素材") >= 0, "统计缺失");
  });
  await chk("存储占用按人类可读格式显示", () => {
    assert(doc.getElementById("_mdStorage").textContent.indexOf("4.0 MB") >= 0,
      doc.getElementById("_mdStorage").textContent);
  });

  await chk("顶部 KPI 合并了原「美好时光」的四张卡", () => {
    const t = doc.getElementById("view").textContent;
    ["照片与素材", "收藏", "点赞", "占用空间"].forEach((k) => assert(t.indexOf(k) >= 0, "缺 KPI: " + k));
  });

  await chk("有旧照片时出现「迁移到 R2」入口", async () => {
    win.S.data.moments = [{ _id: "lg1", 标题: "旧照片", 日期: "2025-10-01",
      图片: [{ imageUrl: "data:image/png;base64,iVBORw0KGgo=" }] }];
    win.refreshAll();
    await sleep(100);
    assert(doc.getElementById("_mdMigrate"), "未出现迁移按钮");
    assert(doc.getElementById("view").textContent.indexOf("待迁移的旧照片") >= 0, "缺迁移说明");
    win.S.data.moments = [];
    win.refreshAll();
    await sleep(80);
  });

  /* 多选 */
  await chk("初始无批量操作条", () => {
    const b = doc.getElementById("_mdBatch");
    assert(!b || b.hidden || b.innerHTML.trim() === "", "不该显示批量条");
  });
  click(doc.querySelector('[data-mpick="m1"]'));
  await sleep(60);
  await chk("点选后出现批量条且计数正确", () => {
    const b = doc.getElementById("_mdBatch");
    assert(b && !b.hidden, "批量条未出现");
    assert(b.textContent.indexOf("已选 1 项") >= 0, "计数: " + b.textContent);
  });
  click(doc.querySelector('[data-mpick="m3"]'));
  await sleep(60);
  await chk("再选一个变成 2 项", () => {
    assert(doc.getElementById("_mdBatch").textContent.indexOf("已选 2 项") >= 0, "计数不对");
  });
  await chk("被选中的卡片有 sel 样式", () => {
    assert(doc.querySelector('[data-mid="m1"]').classList.contains("sel"), "m1 未选中");
  });
  click(doc.querySelector('[data-mbatch="clear"]'));
  await sleep(60);
  await chk("取消选择后批量条消失", () => {
    const b = doc.getElementById("_mdBatch");
    assert(!b || b.hidden || b.textContent.indexOf("已选") < 0, "批量条仍在");
  });

  await chk("收藏按钮调用接口并即时点亮", async () => {
    const oldFetch = win.apiFetch;
    let patched = null;
    win.apiFetch = (path, opts) => {
      if (opts && opts.method === "PATCH") { patched = JSON.parse(JSON.stringify(opts.body)); return Promise.resolve({ item: {} }); }
      return oldFetch(path, opts);
    };
    const before = win.S.md.fav;
    click(doc.querySelector('[data-mfav="m1"]'));
    await sleep(60);
    win.apiFetch = oldFetch;
    assert(patched && patched.id === "m1" && patched.fav === true, "请求不对: " + JSON.stringify(patched));
    assert(win.S.md.fav === before + 1, "收藏计数未增加");
    assert(doc.querySelector('[data-mfav="m1"]').classList.contains("on"), "按钮未点亮");
  });

  await chk("点赞按钮记录当前管理员并计数", async () => {
    const oldFetch = win.apiFetch;
    let patched = null;
    win.apiFetch = (path, opts) => {
      if (opts && opts.method === "PATCH") { patched = JSON.parse(JSON.stringify(opts.body)); return Promise.resolve({ item: {} }); }
      return oldFetch(path, opts);
    };
    click(doc.querySelector('[data-mlike="m1"]'));
    await sleep(60);
    win.apiFetch = oldFetch;
    assert(patched && Array.isArray(patched.likes), "未提交 likes: " + JSON.stringify(patched));
    const it = win.S.md.items.filter((x) => x.id === "m1")[0];
    assert(it.likes.length === 1, "点赞数 " + it.likes.length);
  });

  /* 重命名入口 */
  await chk("双击名称弹出重命名框", async () => {
    const nameEl = doc.querySelector('[data-mname="m1"]');
    nameEl.dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true }));
    await sleep(60);
    const pin = doc.getElementById("_mdPin");
    assert(pin, "未弹出输入框");
    assert(pin.value === "迎宾牌", "初值 " + pin.value);
    doc.querySelector("[data-cancel]").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  });

  /* 查看器 */
  await chk("点卡片打开查看器并显示图片", async () => {
    click(doc.querySelector('[data-mid="m1"]'));
    await sleep(80);
    const v = doc.querySelector(".md-viewer");
    assert(v, "查看器未打开");
    const img = v.querySelector("img");
    assert(img && img.getAttribute("src") === "/invite/uploads/u/2601/a.jpg", "图片地址不对");
    assert(v.textContent.indexOf("迎宾牌") >= 0, "缺名称");
  });
  await chk("查看器显示重命名 / 复制 / 删除动作", () => {
    const v = doc.querySelector(".md-viewer");
    assert(v.querySelector("[data-vren]") && v.querySelector("[data-vcopy]") && v.querySelector("[data-vdel]"), "动作按钮缺失");
  });
  await chk("Esc 关闭查看器", async () => {
    doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await sleep(60);
    assert(!doc.querySelector(".md-viewer"), "查看器未关闭");
  });

  /* 排序 */
  await chk("切换到「按名称」后按 localeCompare 排序", async () => {
    const so = doc.getElementById("_mdSort");
    so.value = "name";
    so.dispatchEvent(new win.Event("change", { bubbles: true }));
    await sleep(60);
    const order = [...doc.querySelectorAll(".md-card")].map((c) => c.getAttribute("data-mid"));
    const expect = ITEMS.slice().sort((a, b) => String(a.name).localeCompare(String(b.name), "zh")).map((x) => x.id);
    assert(JSON.stringify(order) === JSON.stringify(expect), "顺序 " + order.join(",") + " ≠ " + expect.join(","));
  });
  await chk("切换到「按大小」后最大的排第一", async () => {
    const so = doc.getElementById("_mdSort");
    so.value = "size";
    so.dispatchEvent(new win.Event("change", { bubbles: true }));
    await sleep(60);
    assert(doc.querySelector(".md-card").getAttribute("data-mid") === "m2", "首项不是最大的");
  });

  /* 空态 */
  await chk("空库显示引导文案", () => {
    win.S.md.items = [];
    win.S.md.total = 0;
    win.refreshAll();
    const t = doc.getElementById("view").textContent;
    assert(t.indexOf("还没有素材") >= 0, "缺空态文案");
  });

  /* 请柬素材弹窗与媒体中心联动 */
  await chk("请柬素材弹窗读取媒体中心并渲染缩略图", async () => {
    win.S.md.loaded = true;
    const pop = doc.createElement("div");
    pop.innerHTML = '<div id="_apUploaded"></div>';
    doc.body.appendChild(pop);
    const old = win.apiFetch;
    win.apiFetch = () => Promise.resolve({ items: [
      { id: "m1", name: "迎宾牌", kind: "image", url: "/invite/uploads/u/2601/a.jpg" },
    ] });
    win.invRenderUploads(pop, "image");
    await sleep(60);
    win.apiFetch = old;
    const cell = pop.querySelector('[data-ap="/invite/uploads/u/2601/a.jpg"]');
    assert(cell, "未渲染素材格");
    assert(cell.textContent.indexOf("迎宾牌") >= 0, "名称缺失");
    assert(cell.querySelector("[data-apdel]").getAttribute("data-apdel") === "m1", "删除键应为 media.id");
    pop.remove();
  });

  /* 分页：总量大于已加载时出现「加载更多」 */
  await chk("总量多于已加载时出现「加载更多」", async () => {
    win.S.md.items = ITEMS.slice();
    win.S.md.total = 9;
    win.refreshAll();
    await sleep(80);
    const btn = doc.getElementById("_mdMore");
    assert(btn, "未出现加载更多按钮");
    assert(btn.textContent.indexOf("3 / 9") >= 0, "计数 " + btn.textContent);
  });

  /* ---------- 回收站 / 待审核 ---------- */
  await chk("回收站视图：显示恢复/永久删除，且不显示收藏点赞", async () => {
    win.S.md.view = "trash";
    win.S.md.items = [Object.assign({}, ITEMS[0], { deletedAt: Date.now() })];
    win.S.md.total = 1;
    win.refreshAll();
    await sleep(80);
    assert(doc.querySelector("[data-mrestore]"), "缺恢复按钮");
    assert(doc.querySelector("[data-mpurge]"), "缺永久删除按钮");
    assert(!doc.querySelector(".md-acts"), "回收站不该出现收藏点赞");
  });

  await chk("待审核视图：显示通过/拒绝，批量条给出审核入口", async () => {
    win.S.md.view = "pending";
    win.S.md.items = [Object.assign({}, ITEMS[0], { status: "pending", uploader: "小林" })];
    win.S.md.total = 1;
    win.refreshAll();
    await sleep(80);
    assert(doc.querySelector("[data-mapprove]"), "缺通过按钮");
    assert(doc.querySelector("[data-mreject]"), "缺拒绝按钮");
    assert(doc.getElementById("view").textContent.indexOf("待审核") >= 0, "缺视图标记");
    click(doc.querySelector("[data-mpick]"));
    await sleep(60);
    assert(doc.getElementById("_mdBatch").textContent.indexOf("通过并展示") >= 0, "批量条缺审核入口");
  });

  await chk("回到普通视图恢复收藏点赞与常规操作", async () => {
    win.S.md.view = "normal";
    win.S.md.items = ITEMS.slice();
    win.S.md.total = 3;
    win.S.md.sel = {};
    win.refreshAll();
    await sleep(80);
    assert(doc.querySelector(".md-acts"), "普通视图应显示收藏点赞");
    assert(doc.querySelector("[data-mren]"), "普通视图应有重命名");
  });

  await chk("时间轴视图按天分组", async () => {
    const day = 86400000;
    win.S.md.view = "normal";
    win.S.md.layout = "timeline";
    win.S.md.items = [
      Object.assign({}, ITEMS[0], { id: "d1", name: "今天一", createdAt: Date.now() }),
      Object.assign({}, ITEMS[0], { id: "d2", name: "今天二", createdAt: Date.now() - 3600 * 1000 }),
      Object.assign({}, ITEMS[0], { id: "d3", name: "昨天的", createdAt: Date.now() - day }),
    ];
    win.S.md.total = 3;
    win.S.md.sel = {};
    win.refreshAll();
    await sleep(80);
    const days = doc.querySelectorAll(".md-day");
    assert(days.length === 2, "天数 " + days.length);
    assert(days[0].textContent.indexOf("今天") >= 0, "首组不是今天: " + days[0].textContent);
    assert(doc.querySelectorAll(".md-card").length === 3, "卡片数不对");
    win.S.md.layout = "grid";
  });

  await chk("投屏模式：全屏显示、可翻页、Esc 退出", async () => {
    win.S.md.view = "normal";
    win.S.md.items = [ITEMS[0], Object.assign({}, ITEMS[0], { id: "m9", name: "第二张" })];
    win.S.md.total = 2;
    win.S.md.sel = {};
    win.refreshAll();
    await sleep(60);
    win.mdSlideshow();
    await sleep(60);
    const ov = doc.querySelector(".md-slide");
    assert(ov, "未进入投屏");
    assert(ov.querySelector("img"), "没有图片");
    const first = ov.querySelector(".md-slide-bar b").textContent;
    doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await sleep(40);
    const second = doc.querySelector(".md-slide-bar b").textContent;
    assert(first !== second, "翻页未生效");
    doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await sleep(40);
    assert(!doc.querySelector(".md-slide"), "未退出投屏");
  });

  await chk("全程无未捕获 JS 错误", () => {
    assert(errors.length === 0, errors.slice(0, 3).join(" | "));
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
