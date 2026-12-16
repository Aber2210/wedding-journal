/* 追踪官方 mapData 的数据放置轨迹，与我的 build 对比 */
const fs = require("fs");
const path = require("path");

const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf-8");
const m = /var QRCODE = \(function \(\) \{[\s\S]*?\n\}\)\(\);/.exec(html);
const src = m[0]
  .replace("var QRCODE = ", "")
  .replace("return { make: make };", "return { make: make, build: build, V: V, utf8: utf8, rsEncode: rsEncode };");
const Q = new Function("var QRCODE = " + src + "; return QRCODE;")();

const qgSrc = fs
  .readFileSync(path.join(path.dirname(require.resolve("qrcode-generator")), "qrcode.js"), "utf-8")
  .replace("makeImpl(false, getBestMaskPattern() )", "makeImpl(false, 5)")
  .replace(
    "if (_modules[row][col - c] == null) {",
    "if (_modules[row][col - c] == null) { if (global.__TRACE) global.__TRACE([row, col - c, ((data[byteIndex] >>> bitIndex) & 1)]);"
  );
const mod = { exports: {} };
new Function("module", "exports", qgSrc)(mod, mod.exports);
const ref = mod.exports(0, "M");
global.__TRACE = () => {};
global.__TRACE.list = [];
const rawTrace = global.__TRACE;
global.__TRACE = (entry) => rawTrace.list.push(entry);
ref.addData("HELLO");
ref.make();
const trace = rawTrace.list;
console.log("官方数据模块数:", trace.length);
console.log("官方前 10 (row,col,bit):", JSON.stringify(trace.slice(0, 10)));
console.log("官方位 55..70:", JSON.stringify(trace.slice(55, 70)));

/* 我这边也重放一遍放置顺序（跳过功能位的方式与 build 相同：未知区域 = 官方 null 集合），
   直接对比官方轨迹与最终矩阵 */
const bytes = Q.utf8("HELLO");
const bits = [];
const push = (n, v) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
push(4, 4); push(8, bytes.length);
bytes.forEach((b) => push(8, b));
push(4, 0);
while (bits.length % 8) bits.push(0);
const dw = [];
for (let i = 0; i < bits.length; i += 8) { let b = 0; for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k]; dw.push(b); }
const pads = [0xEC, 0x11]; let pi = 0;
while (dw.length < 16) dw.push(pads[pi++ % 2]);
const dcw = dw.concat(Q.rsEncode(dw, 10));
const mine = Q.build(1, 5, dcw);

// 用官方轨迹里的 (row,col) 顺序，检查我的矩阵在每个位置上 = codeword位 XOR mask
let bi = 0;
const maskBit = (id, x, y) => {
  switch (id) {
    case 5: return ((x * y) % 2 + (x * y) % 3) === 0;
    default: return false;
  }
};
let firstBad = null;
trace.forEach(([row, col, refBit]) => {
  const myCwBit = bi < dcw.length * 8 ? ((dcw[bi >> 3] >> (7 - (bi & 7))) & 1) : 0;
  const expect = myCwBit ^ (maskBit(5, col, row) ? 1 : 0);
  const got = mine[row][col] ? 1 : 0;
  if (expect !== got && !firstBad) firstBad = { row, col, bi, myCwBit, refBit, expect, got };
  bi++;
});
console.log("按官方轨迹重放后首个不一致:", firstBad);
