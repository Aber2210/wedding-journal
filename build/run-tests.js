/* 一键回归：串行跑全部测试脚本，任一失败即退出非 0。
   用法：npm test   （首次需 npm install）
   注意：test_album_fix / test_params_e2e / e2e_* 需要真实 wrangler 或浏览器，不在默认集合内。 */
const { spawnSync } = require("child_process");
const path = require("path");

const SUITES = [
  "test_invite.js",
  "test_invite_media.js",
  "test_admin.js",
  "test_upload.js",
  "test_security.js",
  "test_media.js",
  "test_qr.js",
  "test_share.js",
  "test_guest.js",
  "test_gifts.js",
  "test_day.js",
  "test_print.js",
  "test_comm.js",
  "test_guide.js",
  "test_budget.js",
  "test_queue.js",
  "test_contract.js",
  "test_http.js",
  "test_online.js",
  "test_media_ui.js",
  "test_guest_upload.js",
  "test_cf.js",
  "test_collapse.js",
  "test_hero_shapes.js",
];

let failed = [];
for (const f of SUITES) {
  const p = path.join(__dirname, f);
  process.stdout.write("\n=== " + f + " ===\n");
  const r = spawnSync(process.execPath, [p], {
    stdio: "inherit",
    cwd: path.join(__dirname, ".."),
    /* 单套件 3 分钟上限：避免某个用例等待真实网络/端口时让整套回归永久挂住 */
    timeout: 180000,
  });
  if (r.error || r.status !== 0) {
    if (r.error) console.error("套件异常：" + f + " → " + r.error.message);
    failed.push(f);
  }
}

console.log("\n============================");
if (failed.length) {
  console.log("失败套件：" + failed.join(", "));
  process.exit(1);
}
console.log("全部 " + SUITES.length + " 个测试套件通过");
