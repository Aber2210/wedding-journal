/**
 * 校验首页主视觉新增的 4 个 3D 图案分支（mobius / infinity / tongxin / bingdi）。
 *
 * 为什么需要它：本机没有浏览器二进制（playwright 无 browser），无法真正渲染 WebGL，
 * 所以改为「把 buildHeroObject() 里新增分支的真实源码从 index.html 切出来，
 * 用 stub 的 THREE 跑一遍」——能抓到拼错的方法名、漏定义的变量、API 用错等运行时错误。
 *
 * 用法：node build/test_hero_shapes.js
 */
const fs = require("fs");
const path = require("path");
const { sliceBetween, readHtml } = require("./lib/src-slice");

const src = readHtml("public/invite/index.html");

/* ---- 切出真实分支源码：从 mobius 分支的 "} else if" 起，到原 knot 兜底分支前 ---- */
const START = '} else if(shapeType === "mobius"){';
const END = '} else {  /* knot';
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log("OK   " + name); }
  else { fail++; console.log("FAIL " + name + (extra ? "  -> " + extra : "")); }
}

/* endInclusive：END 标记开头的 "}" 正是最后一个分支（bingdi）的闭合花括号，必须一起切进来 */
let branchSrc = "";
try {
  branchSrc = sliceBetween(src, START, END, "buildHeroObject 新增分支", { endInclusive: true });
  ok("在 index.html 中定位到新增分支区块", branchSrc.length > 0);
} catch (e) {
  ok("在 index.html 中定位到新增分支区块", false, e.message);
  console.log("\n结果：通过 " + pass + " / 失败 " + fail); process.exit(1);
}

/* ---- 最小 THREE stub（只实现新增分支用到的 API） ---- */
function V3(x, y, z) { this.x = x || 0; this.y = y || 0; this.z = z || 0; }
function V2(x, y) { this.x = x || 0; this.y = y || 0; }
const THREE = {
  Vector3: V3,
  Vector2: V2,
  Shape: function () {
    this.holes = [];
    this.moveTo = function () {}; this.lineTo = function () {};
    this.bezierCurveTo = function () {}; this.closePath = function () {};
    this.getPoints = function (n) { const a = []; for (let i = 0; i < n; i++) a.push(new V2(i, i)); return a; };
  },
  Path: function (pts) { this.points = pts; },
  Group: function () {
    this.children = []; this.position = { set: function () {}, x: 0, y: 0, z: 0 };
    this.rotation = { x: 0, y: 0, z: 0 }; this.scale = { setScalar: function () {} };
    this.add = function () { for (let i = 0; i < arguments.length; i++) this.children.push(arguments[i]); };
  },
  Mesh: function (geo, mat) {
    if (!geo) throw new Error("Mesh 收到了空 geometry");
    this.geometry = geo; this.material = mat;
    this.position = { set: function () {}, x: 0, y: 0, z: 0 };
    this.rotation = { x: 0, y: 0, z: 0 }; this.scale = { setScalar: function () {} };
    this.add = function () {};
  },
  BufferGeometry: function () {
    this.setAttribute = function (k, v) { this[k] = v; };
    this.setIndex = function (v) { this.index = v; };
    this.computeVertexNormals = function () { this.normalsDone = true; };
  },
  BufferAttribute: function (arr, item) { this.array = arr; this.itemSize = item; },
  CatmullRomCurve3: function (pts, closed) {
    if (!pts || !pts.length) throw new Error("CatmullRomCurve3 点集为空");
    this.points = pts; this.closed = closed;
  },
  TubeGeometry: function (curve, seg, r, rad, closed) {
    if (!curve) throw new Error("TubeGeometry 缺 curve");
    this.curve = curve; this.parameters = { seg: seg, r: r, rad: rad, closed: closed };
  },
  ExtrudeGeometry: function (shape, opts) {
    if (!shape) throw new Error("ExtrudeGeometry 缺 shape");
    this.shape = shape; this.opts = opts;
    this.center = function () { return this; };
  },
  CylinderGeometry: function (rt, rb, h, s) { this.p = [rt, rb, h, s]; },
};
const heroMat = { name: "heroMat" };

function run(type) {
  const group = new THREE.Group();
  /* 前置一个永假的 if，让切出来的 "} else if..." 链能合法接上 */
  const body = 'if(false){' + branchSrc + '\nreturn group;';
  const fn = new Function("THREE", "shapeCfg", "heroMat", "group", "shapeType", body);
  fn(THREE, {}, heroMat, group, type);
  return group;
}

["mobius", "infinity", "tongxin", "bingdi"].forEach(function (t) {
  let g = null, err = null;
  try { g = run(t); } catch (e) { err = e; }
  ok("分支 " + t + " 执行无异常", !err, err && (err.message || String(err)));
  if (g) ok("分支 " + t + " 向 group 添加了物体", g.children.length > 0,
            "children=" + g.children.length);
});

/* ---- 定点检查：莫比乌斯环的顶点数 / 索引数是否自洽 ---- */
try {
  const g = run("mobius");
  const mesh = g.children[0];
  const pos = mesh.geometry.position.array;
  const idx = mesh.geometry.index;
  ok("莫比乌斯环生成了顶点缓冲", pos && pos.length === (240 + 1) * (26 + 1) * 3,
     "len=" + (pos && pos.length));
  ok("莫比乌斯环索引数为三角形 x3", idx && idx.length === 240 * 26 * 2 * 3,
     "len=" + (idx && idx.length));
  ok("莫比乌斯环已计算法线", mesh.geometry.normalsDone === true);
  /* 半扭转 sanity：u=0 与 u=2π 处同一 v 的 z 应互为反号（莫比乌斯的关键特征） */
  const k0 = (0 * 27 + 26) * 3, k1 = (240 * 27 + 26) * 3;
  ok("莫比乌斯环首尾带宽方向反号（半扭转）",
     Math.abs(pos[k0 + 2] + pos[k1 + 2]) < 1e-6,
     "z0=" + pos[k0 + 2] + " z1=" + pos[k1 + 2]);
} catch (e) {
  ok("莫比乌斯环几何自洽性检查", false, e.message);
}

/* ---- 检查新增类型已登记到后台下拉 INV_SHAPES ---- */
const admin = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf-8");
["mobius", "infinity", "tongxin", "bingdi"].forEach(function (t) {
  ok("后台 INV_SHAPES 已登记 " + t, admin.indexOf('["' + t + '"') > 0);
});

console.log("\n结果：通过 " + pass + " / 失败 " + fail);
process.exit(fail ? 1 : 0);
