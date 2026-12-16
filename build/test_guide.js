/* 参会指南：设置项保存 / 文案面板扩展 / 请柬页渲染入口（file:// 离线） */
const fs = require("fs");
const path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");

const FILE = path.join(__dirname, "..", "public", "index.html");
const INVITE = path.join(__dirname, "..", "public", "invite", "index.html");
const html = fs.readFileSync(FILE, "utf-8");
const inviteSrc = fs.readFileSync(INVITE, "utf-8");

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
}

(async function () {
  await sleep(400);
  doc.querySelector("#lockPwd").value = "8888";
  doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  await sleep(500);
  win.location.hash = "#/invadmin/setting";
  win.dispatchEvent(new win.Event("hashchange"));
  await sleep(500);

  await chk("参会指南设置组存在，文案面板扩到 70 条", () => {
    assert(doc.getElementById("c_guideOn"), "缺少参会指南开关");
    assert(doc.getElementById("c_guideTraffic"), "缺少交通字段");
    assert(win.INV_TEXT_TOTAL === 70, "文案条数应为 70，实际 " + win.INV_TEXT_TOTAL);
    assert(doc.querySelectorAll("[data-tk]").length === 70, "文案面板渲染条数不对");
  });

  await chk("配置备份：导出/导入入口与校验", () => {
    assert(doc.getElementById("_invExport"), "缺少导出按钮");
    assert(doc.getElementById("_invImport"), "缺少导入按钮");
    assert(win.validateInvConfig({ a: 1 }), "对象应通过校验");
    assert(!win.validateInvConfig([]) && !win.validateInvConfig(null), "数组/null 不应通过");
  });

  await chk("配置历史：去重留档与恢复", () => {
    assert(doc.getElementById("_invHist"), "缺少配置历史按钮");
    win.localStorage.removeItem(win.INV_CFG_HIST_KEY);
    win.pushCfgHistory({ a: 1 });
    win.pushCfgHistory({ a: 1 });
    assert(win.loadCfgHistory().length === 1, "重复配置未去重");
    win.pushCfgHistory({ a: 2 });
    const arr = win.loadCfgHistory();
    assert(arr.length === 2 && arr[0].json.indexOf("2") >= 0, "历史顺序不对");
    assert(win.restoreCfgHistory(1).a === 1, "恢复内容不对");
  });

  await chk("保存参会指南到请柬配置", async () => {
    setVal("c_guideOn", "on");
    setVal("c_guideTitle", "参会指南 · 测试");
    setVal("c_guideTraffic", "自驾导航至酒店；地下车库免费停车。");
    setVal("c_guideHotel", "协议酒店：湖畔酒店，报新人名字。");
    setVal("c_guideDress", "建议浅色正装，避免纯白。");
    setVal("c_guideGift", "您的到来就是最好的礼物。");
    setVal("c_guideTrafficImg", "assets/photos/wed-lakeside-chairs.jpg");
    setVal("c_guideTrafficVideo", "assets/story.mp4");
    setVal("c_guideTrafficGallery", "assets/photos/a.jpg\nassets/photos/b.jpg");
    setVal("c_guideTitleEn", "Guest Guide");
    setVal("c_guideTrafficEn", "Parking is free.");
    setVal("c_guideHotelEn", "Ask for our room block.");
    doc.getElementById("_invSave").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(600);
    const g = win.S.invCfg.guide || {};
    assert(g.on === "on", "开关未保存");
    assert(g.traffic.indexOf("地下车库") >= 0, "交通未保存");
    assert(g.hotel.indexOf("协议酒店") >= 0, "住宿未保存");
    assert(g.trafficEn === "Parking is free.", "英文交通未保存");
    assert(g.trafficImg.indexOf("wed-lakeside") >= 0, "交通配图未保存");
    assert(g.trafficVideo === "assets/story.mp4", "交通视频未保存");
    assert(g.trafficGallery.indexOf("b.jpg") >= 0, "交通图集未保存");
    assert(g.galleryHistory && typeof g.galleryHistory === "object", "图集历史未随配置保存");
  });

  await chk("请柬页包含参会指南渲染入口与标签", () => {
    assert(inviteSrc.indexOf("CFG.guide") >= 0, "请柬页未读取 CFG.guide");
    assert(inviteSrc.indexOf('T("guide.traffic")') >= 0, "缺少交通标签");
    assert(inviteSrc.indexOf('T("guide.hotel")') >= 0, "缺少住宿标签");
    assert(inviteSrc.indexOf('k + "En"') >= 0, "缺少英文回退逻辑");
    assert(inviteSrc.indexOf("guide-img") >= 0, "缺少指南配图样式");
    assert(inviteSrc.indexOf("guide-video") >= 0, "缺少指南视频渲染");
    assert(inviteSrc.indexOf("guide-media") >= 0, "缺少指南图集渲染");
    assert(inviteSrc.indexOf('id="guide"') >= 0, "缺少 guide 区块");
  });

  await chk("图集管理：封面置顶并写回文本", async () => {
    win.openGalleryManager("c_guideTrafficGallery");
    await sleep(200);
    const rows = doc.querySelectorAll(".gm-row");
    assert(rows.length === 2, "图集行数不对: " + rows.length);
    doc.querySelector('[data-gcover="1"]').dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(150);
    doc.getElementById("gm_apply").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(150);
    const lines = doc.getElementById("c_guideTrafficGallery").value.split(String.fromCharCode(10)).filter(Boolean);
    assert(lines[0].indexOf("b.jpg") >= 0, "封面未置顶: " + lines.join(","));
  });

  await chk("图集拖拽排序辅助函数", () => {
    const l = ["a", "b", "c"];
    win.moveGalleryItem(l, 0, 2);
    assert(l.join(",") === "b,c,a", "排序结果不对: " + l.join(","));
  });

  await chk("图集批量上传：离线提示", async () => {
    win.openGalleryManager("c_guideTrafficGallery");
    await sleep(150);
    assert(doc.body.textContent.indexOf("离线模式不能上传") >= 0, "缺少离线提示");
    assert(!doc.getElementById("gm_up"), "离线不应显示上传按钮");
  });

  await chk("图集多选删除：勾选后移除并写回", async () => {
    win.openGalleryManager("c_guideTrafficGallery");
    await sleep(150);
    const boxes = doc.querySelectorAll("[data-gsel]");
    assert(boxes.length === 2, "图集行数不对");
    boxes[1].checked = true;
    doc.getElementById("gm_del").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(150);
    assert(doc.querySelectorAll(".gm-row").length === 1, "未删除选中行");
    doc.getElementById("gm_apply").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await sleep(150);
    const lines = doc.getElementById("c_guideTrafficGallery").value.split(String.fromCharCode(10)).filter(Boolean);
    assert(lines.length === 1, "写回行数不对: " + lines.length);
  });

  await chk("图集导出：按钮与 JSON 载荷", async () => {
    win.openGalleryManager("c_guideTrafficGallery");
    await sleep(150);
    assert(doc.getElementById("gm_export"), "缺少导出按钮");
    const p = win.galleryExportPayload("c_guideTrafficGallery", ["a.jpg", "", "b.jpg"]);
    assert(p.field === "c_guideTrafficGallery", "字段名不对");
    assert(p.images.length === 2 && p.images[1] === "b.jpg", "导出图片不对");
  });

  await chk("图集导入：解析 images 数组", () => {
    const imgs = win.galleryImportImages({ images: ["a.jpg", "", "b.jpg", 123] });
    assert(imgs.length === 3 && imgs[1] === "b.jpg", "导入解析不对: " + JSON.stringify(imgs));
    assert(win.galleryImportImages({}).length === 0, "无 images 应为空");
  });

  await chk("图集历史：去重留档与读取", () => {
    win.localStorage.removeItem(win.GAL_HIST_KEY);
    win.saveGalleryHistory("f", "a.jpg" + String.fromCharCode(10) + "b.jpg");
    win.saveGalleryHistory("f", "a.jpg" + String.fromCharCode(10) + "b.jpg");
    let hs = win.galleryHistoryFor("f");
    assert(hs.length === 1, "重复留档未去重: " + hs.length);
    assert(hs[0].images.length === 2, "历史图片数不对");
    win.saveGalleryHistory("f", "c.jpg");
    hs = win.galleryHistoryFor("f");
    assert(hs.length === 2 && hs[0].images[0] === "c.jpg", "历史顺序不对");
  });

  await chk("图集历史合并：云端到本机", () => {
    win.localStorage.removeItem(win.GAL_HIST_KEY);
    win.mergeGalleryHistory({ f: [{ at: 1, images: ["cloud.jpg"] }] });
    const hs = win.galleryHistoryFor("f");
    assert(hs.length === 1 && hs[0].images[0] === "cloud.jpg", "云端历史未合并");
  });

  await chk("图集历史清理：按字段清空", () => {
    win.clearGalleryHistory("f");
    win.saveGalleryHistory("f", "a.jpg");
    assert(win.galleryHistoryFor("f").length === 1, "准备数据失败");
    win.clearGalleryHistory("f");
    assert(win.galleryHistoryFor("f").length === 0, "清空失败");
  });

  await chk("配置体积：字节统计与格式化", () => {
    const sz = win.configSizeInfo({ a: "x".repeat(1000) });
    assert(sz.cfgBytes > 1000, "配置体积统计不对");
    assert(sz.level === "ok", "小配置不应告警");
    assert(win.formatBytes(2048) === "2.0 KB", "格式化不对");
  });

  await chk("图集历史压缩：超限按最旧裁剪", () => {
    win.clearGalleryHistory("f");
    for (let i = 0; i < 5; i++) win.saveGalleryHistory("f", "x".repeat(1500) + i);
    const h = win.compactGalleryHistory(3000);
    const size = JSON.stringify(h).length;
    assert(size <= 3000, "压缩后仍超限: " + size);
    assert((h.f || []).length < 5, "未裁剪旧条目: " + (h.f || []).length);
  });

  await chk("配置字段级统计：按体积排序", () => {
    const sz = win.configSizeInfo({ guide: { a: "x".repeat(1000) }, couple: { a: "x" } });
    assert(sz.fields.length === 2, "字段数不对");
    assert(sz.fields[0].key === "guide" && sz.fields[0].bytes > 1000, "未按体积排序");
  });

  await chk("配置硬上限：超过 2MB 阻止保存", () => {
    assert(win.configSizeGate({ a: "x" }).ok, "小配置应放行");
    const big = win.configSizeGate({ a: "x".repeat(2 * 1024 * 1024 + 10) });
    assert(!big.ok && big.bytes > 2 * 1024 * 1024, "超限未拦截");
  });

  await chk("配置子字段明细：展开到二级路径", () => {
    const d = win.configFieldDetail({ guide: { traffic: "x".repeat(1000), title: "a" }, couple: { a: "b" } });
    const gt = d.find(function (x) { return x.path === "guide.traffic"; });
    assert(gt && gt.bytes > 1000, "子字段排序不对");
    assert(d.some(function (x) { return x.path === "couple.a"; }), "缺少二级字段");
  });

  await chk("配置历史云端快照：合并到本机", () => {
    win.localStorage.removeItem(win.INV_CFG_HIST_KEY);
    win.S.data.settings = win.S.data.settings.filter(function (x) { return x["键"] !== "invCfgHistoryLite"; });
    win.S.data.settings.push({ 键: "invCfgHistoryLite", 值: JSON.stringify([{ at: 1, bytes: 10, json: "{\"a\":9}" }]) });
    win.mergeCfgHistoryFromCloud();
    const h = win.loadCfgHistory();
    assert(h.length === 1, "云端快照未合并");
    assert(win.restoreCfgHistory(0).a === 9, "快照内容不对");
  });

  await chk("全程无未捕获 JS 错误", () => {
    assert(errors.length === 0, errors.join(" | "));
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
