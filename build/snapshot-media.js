/* 把媒体中心渲染成一张独立快照，用于真实浏览器截图检查版式（不参与测试断言） */
const fs = require("fs");
const path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");

const ROOT = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "public", "index.html"), "utf-8");
const vc = new VirtualConsole();
const dom = new JSDOM(html, {
  runScripts: "dangerously",
  pretendToBeVisual: true,
  url: "file:///C:/x/public/index.html",
  virtualConsole: vc,
  beforeParse(win) {
    require("./_authstub")(win);
    const mk = () => { const m = {}; return {
      getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); },
      removeItem: (k) => { delete m[k]; }, clear: () => {}, key: () => null, get length() { return 0; } }; };
    Object.defineProperty(win, "localStorage", { value: mk(), configurable: true });
    Object.defineProperty(win, "sessionStorage", { value: mk(), configurable: true });
    win.matchMedia = win.matchMedia || function () { return { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }; };
    win.scrollTo = function () {};
    win.HTMLElement.prototype.scrollIntoView = function () {};
    win.alert = () => {}; win.confirm = () => true;
  },
});
const win = dom.window, doc = win.document;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const IMG = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#E8C9C0"/><stop offset="1" stop-color="#A96A70"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><circle cx="200" cy="165" r="52" fill="#FFF6F1" opacity=".75"/><path d="M120 330l70-95 55 70 40-45 45 70z" fill="#FFF6F1" opacity=".6"/></svg>');
const items = Array.from({ length: 9 }).map((_, i) => ({
  id: "m" + i, key: "u/2601/x" + i + ".jpg", name: ["迎宾牌", "请柬主图", "签到台", "第一支舞", "暖场音乐", "捧花", "戒指特写", "誓言环节", "合影区"][i],
  groupId: i < 4 ? "g1" : null, kind: i === 4 ? "audio" : i === 8 ? "video" : "image",
  mime: "image/jpeg", size: 480000 + i * 220000, width: 1200, height: 800,
  sort: i, visibility: i === 5 ? "private" : "public", createdAt: 1760000000000 + i * 86400000,
  url: i === 4 || i === 8 ? "" : IMG,
}));

(async () => {
  await sleep(400);
  doc.querySelector("#lockPwd").value = "8888";
  doc.querySelector("#lockBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  await sleep(600);
  win.S.md = {
    items, groups: [{ id: "g1", name: "迎宾区", count: 4, coverUrl: IMG }, { id: "g2", name: "仪式", count: 0, coverUrl: "" }],
    fav: 2, likes: 3, total: 9, ungrouped: 5, bytes: 6120000, byKind: { image: { count: 7 }, audio: { count: 1 }, video: { count: 1 } },
    loaded: true, loading: false, err: "", group: "all", kind: "all", q: "", sort: "manual", sel: { m1: 1, m2: 1 }, lastIdx: 1,
  };
  win.S.data.moments = [
    { _id: "lg1", 标题: "老相册-初见", 日期: "2024-05-20", 图片: [{ imageUrl: IMG }] },
    { _id: "lg2", 标题: "老相册-旅行", 日期: "2024-08-11", 图片: [{ imageUrl: IMG }] },
  ];
  win.location.hash = "#/moments";
  win.dispatchEvent(new win.Event("hashchange"));
  await sleep(300);

  const styles = [...doc.querySelectorAll("style")].map((s) => s.textContent).join("\n");
  /* 图标 sprite 在 #app 之外，快照里必须一并带上，否则 <use> 指向不存在的 symbol */
  const sprite = doc.querySelector("svg[style*=none]") ? doc.querySelector("svg[style*=none]").outerHTML : "";
  const app = doc.getElementById("app").outerHTML;
  const out = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles}
  body{background:var(--bg);margin:0}
  </style></head><body>${sprite}${app}</body></html>`;
  fs.writeFileSync(process.argv[2] || "D:/Agent/.tmp/media-preview.html", out, "utf-8");
  console.log("written", out.length, "bytes");
  process.exit(0);
})();
