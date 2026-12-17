/* 源码锚点切片的统一实现（T-07）
   前端测试从 public/index.html 切出真实函数/分支代码来跑；锚点缺失时必须给出
   「哪个文件、哪个标记」的明确错误，而不是 cryptic 的 slice 失败或空代码。 */
const fs = require("fs");

/**
 * 取 src 中 startMarker 起、到其后第一个 endMarker 前（或包含 endMarker 首字符）的片段。
 * @param {string} src 源码全文
 * @param {string} startMarker 起始标记
 * @param {string} endMarker 结束标记（从 startMarker 之后开始找）
 * @param {string} label 报错用标签（通常是函数名/用例名）
 * @param {{endInclusive?: boolean}} [opts] endInclusive=true 时把 endMarker 的第一个字符也切进来
 */
function sliceBetween(src, startMarker, endMarker, label, opts) {
  const i = src.indexOf(startMarker);
  if (i < 0) throw new Error("[src-slice] " + label + "：起始锚点未命中（模板可能已改动）：" + JSON.stringify(startMarker));
  const j = src.indexOf(endMarker, i + startMarker.length);
  if (j < 0) throw new Error("[src-slice] " + label + "：结束锚点未命中（模板可能已改动）：" + JSON.stringify(endMarker));
  const end = (opts && opts.endInclusive) ? j + 1 : j;
  if (end <= i) throw new Error("[src-slice] " + label + "：锚点顺序异常");
  return src.slice(i, end);
}

function readHtml(relPath) {
  const path = require("path");
  const full = path.join(__dirname, "..", "..", relPath);
  try {
    return fs.readFileSync(full, "utf-8");
  } catch (e) {
    throw new Error("[src-slice] 读取源码失败：" + full + " → " + e.message);
  }
}

module.exports = { sliceBetween, readHtml };
