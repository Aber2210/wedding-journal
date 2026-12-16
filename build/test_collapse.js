/* 回归测试：请柬设置页折叠分组的展开状态，在 refreshAll（重建 DOM）后必须保持。
   背景：状态只存在 class 上时，点"添加一张"→ refreshAll → 分组弹回折叠 → 文档高度骤减
   → 滚动位置被浏览器钳到页底，表现为"跳到设置页底部"。
   运行（需要 jsdom）：
     NODE_PATH=<node workspace>/node_modules node build/test_collapse.js
   脚本从 public/index.html 里直接切出真实源码来跑，不复制一份，避免测试与实现漂移。 */
const fs = require("fs");
const { JSDOM } = require("jsdom");

const src = fs.readFileSync(require("path").join(__dirname, "..", "public", "index.html"), "utf-8");
function grab(a, b) { const i = src.indexOf(a); const j = src.indexOf(b, i); if (i < 0 || j < 0) throw new Error("截取失败 " + a); return src.slice(i, j); }
/* 直接切页面里的真实源码来跑，避免测的是另写一份 */
const code = grab("function invGroupOpen", "/* 折叠头点击") + grab("function bindCollapse", "\nfunction inv");

const dom = new JSDOM('<div id="view"></div>');
const document = dom.window.document;
const S = { ui: {} };
const esc = (s) => String(s == null ? "" : s);
const icon = () => "<i></i>";
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.prototype.slice.call((r || document).querySelectorAll(s));

const M = new Function("S", "esc", "icon", "$", "$$", "document",
  code + "; return {invGroup, invGroupOpen, setInvGroupOpen, bindCollapse};")(S, esc, icon, $, $$, document);

const v = document.getElementById("view");
function render(inner) {
  v.innerHTML = M.invGroup("invImgs", "相册与故事配图", "i-camera", false, inner || '<div id="gcard_0">第1张</div>');
  M.bindCollapse(v);
}
function state() {
  return {
    open: document.getElementById("invImgs").classList.contains("open"),
    文字: $("[data-coll-txt]", v).textContent,
    invGroups: JSON.stringify(S.ui.invGroups),
  };
}

let fail = 0;
function chk(name, cond, extra) {
  console.log((cond ? "[OK]   " : "[FAIL] ") + name + (extra ? "  -> " + JSON.stringify(extra) : ""));
  if (!cond) fail++;
}

render();
chk("1. 初次渲染按默认折叠", state().open === false, state());

$("[data-col]", v).click();
chk("2. 点分组头展开", state().open === true && state().文字 === "收起", state());

render();  /* 模拟 refreshAll 重建 DOM —— 修复前这里会弹回 false */
chk("3. refreshAll 后仍保持展开（关键修复点）", state().open === true, state());

M.setInvGroupOpen("invImgs", true);
render('<div id="gcard_0">1</div><div id="gcard_1">2</div>');
chk("4. 添加图片后仍展开", state().open === true, state());
chk("5. 新增卡片带可滚动定位的 id", !!document.getElementById("gcard_1"));

$("[data-col]", v).click();
chk("6. 再次点击可收起", state().open === false && state().文字 === "展开", state());

render();
chk("7. 收起状态同样被记住（refreshAll 后不自动弹开）", state().open === false, state());

console.log("\n结果：" + (fail ? fail + " 项失败" : "全部通过"));
process.exit(fail ? 1 : 0);
