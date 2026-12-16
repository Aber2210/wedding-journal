/**
 * sync-i18n.js — 把请柬页的 I18N 字典同步进主应用的「文案中心」
 *
 * 背景：主应用是单文件（public/index.html），不能运行时读取请柬模板；
 * 但文案中心需要展示每条文案的「默认值」。这里在开发期把默认值抽成
 * INV_I18N_DEF 常量写入主应用，保持单文件部署形态。
 *
 * 用法：
 *   node build/sync-i18n.js           # 重写 INV_I18N_DEF
 *   node build/sync-i18n.js --check   # 只检查是否一致（CI 用，不一致退出码 1）
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const INVITE = path.join(ROOT, "public", "invite", "index.html");
const APP = path.join(ROOT, "public", "index.html");

function fail(msg) {
  console.error("✗ " + msg);
  process.exit(1);
}

const invite = fs.readFileSync(INVITE, "utf8");
const m = invite.match(/const I18N = (\{[\s\S]*?\n\});/);
if (!m) fail("请柬页里找不到 `const I18N = {...};`");

let dict;
try {
  dict = Function('"use strict";return (' + m[1] + ")")();
} catch (e) {
  fail("I18N 字典不是合法对象：" + e.message);
}

const app = fs.readFileSync(APP, "utf8");
const start = app.indexOf("var INV_I18N_GROUPS = [");
const end = app.indexOf("var INV_TEXT_TOTAL");
if (start < 0 || end < 0) fail("主应用里找不到 INV_I18N_GROUPS");

const block = app.slice(start, end);
const keys = [];
const re = /\["([a-zA-Z0-9_.]+)",\s*"[^"]*"\]/g;
let km;
while ((km = re.exec(block))) keys.push(km[1]);

const missing = keys.filter((k) => !dict.zh || dict.zh[k] == null || dict.en[k] == null);
if (missing.length) fail("请柬字典缺少以下键：" + missing.join(", "));

const subset = { zh: {}, en: {} };
for (const k of keys) {
  subset.zh[k] = dict.zh[k];
  subset.en[k] = dict.en[k];
}

const marker = /var INV_I18N_DEF = \{[\s\S]*?\};\n/;
if (!marker.test(app)) fail("主应用里找不到 `var INV_I18N_DEF = {...};`");

const next = "var INV_I18N_DEF = " + JSON.stringify(subset) + ";\n";
const expected = app.replace(marker, next);

if (process.argv.includes("--check")) {
  if (expected !== app) {
    console.error("✗ 文案默认值与请柬页不同步，请运行：node build/sync-i18n.js");
    process.exit(1);
  }
  console.log("✓ 文案默认值已同步（" + keys.length + " 条 × 2 语言）");
  process.exit(0);
}

fs.writeFileSync(APP, expected);
console.log("✓ 已同步 " + keys.length + " 条文案 × 2 语言到 public/index.html");
