/* 固定 mask 与 qrcode-generator 官方实现逐位对照，精确定位矩阵构造差异 */
const fs = require("fs");
const path = require("path");


const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf-8");
const m = /var QRCODE = \(function \(\) \{[\s\S]*?\n\}\)\(\);/.exec(html);
const src = m[0]
  .replace("var QRCODE = ", "")
  .replace("return { make: make };", "return { make: make, build: build, V: V, utf8: utf8, rsEncode: rsEncode };");
const Q = new Function("var QRCODE = " + src + "; return QRCODE;")();

function myCodewords(text) {
  const bytes = Q.utf8(text);
  let ver = 0;
  for (let v = 1; v <= 6; v++) {
    const capV = ((Q.V[v].ec[0] * Q.V[v].ec[1] * 8 - 12) / 8) | 0;
    if (bytes.length <= capV) { ver = v; break; }
  }
  const info = Q.V[ver], cap = info.ec[0] * info.ec[1];
  const bits = [];
  const push = (n, val) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  push(4, 4); push(8, bytes.length);
  bytes.forEach((b) => push(8, b));
  push(Math.min(4, cap * 8 - bits.length), 0);
  while (bits.length % 8) bits.push(0);
  const dw = [];
  for (let i = 0; i < bits.length; i += 8) { let b = 0; for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k]; dw.push(b); }
  const pads = [0xEC, 0x11]; let pi = 0;
  while (dw.length < cap) dw.push(pads[pi++ % 2]);
  // 分块 + ecc + 交织
  const { 0: blocks, 1: per, 2: eccN } = info.ec;
  const db = [], eb = [];
  for (let b = 0; b < blocks; b++) {
    const chunk = dw.slice(b * per, (b + 1) * per);
    db.push(chunk); eb.push(Q.rsEncode(chunk, eccN));
  }
  const out = [];
  for (let i = 0; i < per; i++) for (let b = 0; b < blocks; b++) out.push(db[b][i]);
  for (let i = 0; i < eccN; i++) for (let b = 0; b < blocks; b++) out.push(eb[b][i]);
  return { ver, dcw: out };
}

const text = process.argv[2] || "HELLO";
const mask = Number(process.argv[3] || 5);

/* monkey-patch 官方库：强制使用指定 mask，并 hook 出 codewords */
const qgSrc = fs
  .readFileSync(path.join(path.dirname(require.resolve("qrcode-generator")), "qrcode.js"), "utf-8")
  .replace("makeImpl(false, getBestMaskPattern() )", "makeImpl(false, __FIXED_MASK__)")
  .replace("makeImpl(false, getBestMaskPattern())", "makeImpl(false, __FIXED_MASK__)")
  .replace(
    "return createBytes(buffer, rsBlocks);",
    "var __cw = createBytes(buffer, rsBlocks); if (typeof __HOOK === 'function') __HOOK(__cw, buffer.getBuffer(), rsBlocks); return __cw;"
  );
if (qgSrc.indexOf("__FIXED_MASK__") < 0) throw new Error("patch 失败：未找到 mask 选择点");
const qgMod = { exports: {} };
new Function("module", "exports", "__FIXED_MASK__", "__HOOK", qgSrc)(qgMod, qgMod.exports, mask,
  (cw, buf, rsBlocks) => { global.__REF_CW = cw; global.__REF_BUF = buf; });
const qg = qgMod.exports;

const ref = qg(0, "M"); ref.addData(text); ref.make();
const { ver, dcw } = myCodewords(text);
const mine = Q.build(ver, mask, dcw);

const diffs = [];
for (let y = 0; y < ref.getModuleCount(); y++) {
  for (let x = 0; x < ref.getModuleCount(); x++) {
    if (ref.isDark(y, x) !== !!mine[y][x]) diffs.push(`(${x},${y}) ref=${ref.isDark(y, x) ? 1 : 0} mine=${mine[y][x] ? 1 : 0}`);
  }
}
console.log(`文本=${JSON.stringify(text)} 版本=${ver} mask=${mask} 差异=${diffs.length}`);
console.log(diffs.slice(0, 30).join("\n"));

/* codewords 级对比 */
if (global.__REF_CW) {
  let cwDiff = 0, firstCwDiff = -1;
  for (let i = 0; i < global.__REF_CW.length; i++) {
    if (global.__REF_CW[i] !== dcw[i]) { cwDiff++; if (firstCwDiff < 0) firstCwDiff = i; }
  }
  console.log(`codewords 差异=${cwDiff}/${global.__REF_CW.length} 首个不同索引=${firstCwDiff}`);
  if (cwDiff) {
    console.log("官方前 20:", [...global.__REF_CW.slice(0, 20)].map((x) => x.toString(16)).join(" "));
    console.log("我的  前 20:", dcw.slice(0, 20).map((x) => x.toString(16)).join(" "));
    if (firstCwDiff >= 0) {
      console.log("官方 diff 段:", global.__REF_CW.slice(Math.max(0, firstCwDiff - 2), firstCwDiff + 5).map((x) => x.toString(16)).join(" "));
      console.log("我的  diff 段:", dcw.slice(Math.max(0, firstCwDiff - 2), firstCwDiff + 5).map((x) => x.toString(16)).join(" "));
    }
  }
}
