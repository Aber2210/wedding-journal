/* 用 jsQR 真解码验证自研 QR 生成器（端到端：生成 -> 光栅化 -> 解码 -> 比对） */
const fs = require("fs");
const path = require("path");
const jsQR = require("jsqr");

const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf-8");
const m = /var QRCODE = \(function \(\) \{[\s\S]*?\n\}\)\(\);/.exec(html);
if (!m) { console.error("FAIL 无法从 index.html 提取 QRCODE"); process.exit(1); }
const QRCODE = new Function("var QRCODE = " + m[0].replace("var QRCODE = ", "") + "; return QRCODE;")();

let pass = 0, fail = 0;
function decode(text) {
  const qr = QRCODE.make(text);
  const scale = 8, quiet = 4;
  const size = (qr.size + quiet * 2) * scale;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (!qr.modules[y][x]) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const px = ((y + quiet) * scale + dy) * size + (x + quiet) * scale + dx;
          data[px * 4] = 0; data[px * 4 + 1] = 0; data[px * 4 + 2] = 0;
        }
      }
    }
  }
  const r = jsQR(data, size, size);
  return { text: r ? r.data : null, version: qr.version, mask: qr.mask };
}

const CASES = [
  "https://wedding.pages.dev/invite/",
  "https://wedding-journal.pages.dev/invite/?code=2026",
  "https://example.com/invite/?code=2026&utm=card&from=share",
  "HELLO",
  "婚礼请柬Krist&Moana2026-10-18",
];
for (const c of CASES) {
  try {
    const r = decode(c);
    if (r.text === c) { console.log("OK   " + c.slice(0, 46) + "  (v" + r.version + " mask" + r.mask + ")"); pass++; }
    else { console.log("FAIL " + c + " -> 解出: " + r.text); fail++; }
  } catch (e) { console.log("FAIL " + c + " -> " + e.message); fail++; }
}

/* 超长应报错而不是生成坏码 */
try {
  decode("x".repeat(200));
  console.log("FAIL 超长内容应抛错"); fail++;
} catch (e) { console.log("OK   超长内容正确抛错: " + e.message.slice(0, 30)); pass++; }

console.log("\n结果：通过 " + pass + " / 失败 " + fail);
process.exit(fail ? 1 : 0);
