/* 统一加载 functions/**\/*.js（ESM 源码）到 CommonJS 测试环境的辅助器。
 *
 * 背景：`functions/` 是 Cloudflare Pages Functions（ESM），而 `package.json` 没有
 * "type":"module"（build/*.js 是 CJS），测试无法直接 require，也不便整体 ESM 化。
 * 旧做法在每个测试文件里各写一遍「读源码 → 正则去 import/export → new Function」，
 * 各文件行为还不一致（有的保留 async、有的丢失），给模块加 import 时要改 N 处。
 *
 * 这里统一：按依赖顺序拼接依赖源码 + 目标源码，去掉 import/export 语法后执行。
 * 依赖必须显式列出（如 ["_edge.js", "_gufeng_css.js"]），且不要与目标文件出现同名顶层声明。
 */
const fs = require("fs");
const path = require("path");

const FN_ROOT = path.join(__dirname, "..", "..", "functions");

function stripModule(src) {
  return String(src)
    /* import 语句可能跨多行（如 import {\n a, b\n } from './x.js';），按到分号为止整体剥离 */
    .replace(/^import\s+[^;]*?from\s*['"][^'"]+['"]\s*;?\s*$/gm, "")
    .replace(/^import\s*['"][^'"]+['"]\s*;?\s*$/gm, "")
    .replace(/^export\s*\{[^}]*\}\s*;?\s*$/gm, "")
    .replace(/export\s+(async\s+)?function\s+(\w+)/g, "$1function $2")
    .replace(/export\s+(const|let|var)\s+(\w+)/g, "$1 $2");
}
function readFn(rel) {
  return stripModule(fs.readFileSync(path.join(FN_ROOT, rel), "utf-8"));
}
/** 递归收集 targetRel 通过相对 import 引用的本地模块（依赖在前、目标在后）。
    拆分文件后测试无需逐个维护依赖清单：如 functions/api/[[path]].js 引入的 _api_*.js 自动带入。 */
function collectDeps(targetRel) {
  const out = [], seen = new Set();
  (function dfs(rel) {
    if (seen.has(rel)) return;
    seen.add(rel);
    const raw = fs.readFileSync(path.join(FN_ROOT, rel), "utf-8");
    const re = /^import\s+[^;]*?from\s*['"](\.[^'"]+)['"]\s*;?\s*$/gm;
    let m;
    while ((m = re.exec(raw))) {
      const dep = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
      if (!dep.startsWith("..")) dfs(dep);
    }
    out.push(rel);
  })(targetRel);
  return out;
}
/**
 * @param {string} targetRel  目标文件相对 functions/ 的路径（如 "api/[[path]].js"）
 * @param {string[]} deps     额外显式依赖（相对 functions/；自动收集已覆盖的可留空或保留，重复会去重）
 * @param {string[]} exports  需要从 module.exports 取出的顶层名字
 * @returns {object} module.exports 形状的对象
 */
function loadFunction(targetRel, deps, exports) {
  const auto = collectDeps(targetRel);
  const target = auto.pop();
  const list = auto.slice();
  for (const d of (deps || [])) if (d !== target && list.indexOf(d) < 0) list.push(d);
  list.push(target);
  const parts = list.map(readFn);
  /* sourceURL 让 V8 覆盖率（c8）能把 new Function 里执行的函数源码归属回 functions/ 文件（T-06） */
  const sourceUrl = "file:///" + path.join(FN_ROOT, targetRel).replace(/\\/g, "/");
  const src = parts.join("\n") + "\nmodule.exports={" + (exports || []).join(",") + "};" +
    "\n//# sourceURL=" + sourceUrl;
  const mod = { exports: {} };
  new Function("module", "exports", src)(mod, mod.exports);
  return mod.exports;
}
module.exports = { loadFunction, readFn, stripModule, collectDeps };
